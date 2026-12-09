import express from 'express';
import { randomUUID } from 'node:crypto';
import { q } from './db.js';
import { formatSavedContactName, saveContactToWhatsApp } from './autosaverWorker.js';

export const autosaverRouter = express.Router();
autosaverRouter.use(express.json({ limit: '1mb' }));

async function ensureConfig(userId) {
  const existing = await q(`SELECT * FROM wm_autosaver_configs WHERE user_id = $1`, [userId]);
  if (existing.rows[0]) return existing.rows[0];

  await q(`INSERT INTO wm_autosaver_configs (user_id) VALUES ($1) ON CONFLICT DO NOTHING`, [userId]);
  const created = await q(`SELECT * FROM wm_autosaver_configs WHERE user_id = $1`, [userId]);
  return created.rows[0];
}

// GET /api/autosaver
autosaverRouter.get('/', async (req, res, next) => {
  try {
    const [configRow, leadsRes, listsRes] = await Promise.all([
      ensureConfig(req.user.id),
      q(
        `SELECT id, phone, wa_name, saved_name, counter_num, wa_synced, sync_error, tag, created_at
         FROM wm_autosaver_leads
         WHERE user_id = $1
         ORDER BY created_at DESC
         LIMIT 100`,
        [req.user.id],
      ),
      q(`SELECT id, name FROM wm_contact_lists WHERE user_id = $1 ORDER BY created_at DESC`, [req.user.id]),
    ]);

    res.json({
      config: configRow,
      leads: leadsRes.rows,
      lists: listsRes.rows,
    });
  } catch (err) {
    next(err);
  }
});

// PUT /api/autosaver
autosaverRouter.put('/', async (req, res, next) => {
  try {
    await ensureConfig(req.user.id);
    const b = req.body || {};

    const nameTemplate = String(b.name_template ?? '{{prefix}}{{counter}} {{name}}').trim() || '{{prefix}}{{counter}} {{name}}';
    const prefix = String(b.prefix ?? 'AB').trim().slice(0, 30);
    const suffix = String(b.suffix ?? '').trim().slice(0, 30);
    const defaultName = String(b.default_name ?? 'Customer').trim().slice(0, 40) || 'Customer';
    const counterNext = Math.max(1, Number(b.counter_next) || 1);
    const counterPad = Math.max(0, Math.min(6, Number(b.counter_pad) || 0));
    const triggerMode = b.trigger_mode === 'keyword' ? 'keyword' : 'all';
    const startKeywords = String(b.start_keywords ?? '').trim();
    const startMessage = String(b.start_message ?? '');
    const sendVcard = Boolean(b.send_vcard);
    const vcardName = String(b.vcard_name ?? '').trim().slice(0, 80);
    const vcardPhone = String(b.vcard_phone ?? '').replace(/[^\d]/g, '').slice(0, 16);
    const targetListId = b.target_list_id ? String(b.target_list_id) : null;
    const isActive = Boolean(b.is_active);
    const sessionIds = Array.isArray(b.session_ids)
      ? b.session_ids.map(s => String(s || '').trim()).filter(Boolean)
      : [];
    const followUpRules = Array.isArray(b.follow_up_rules) ? b.follow_up_rules.slice(0, 25) : [];

    const { rows } = await q(
      `UPDATE wm_autosaver_configs
       SET is_active = $2,
           session_ids = $17::jsonb,
           target_list_id = $3,
           name_template = $4,
           prefix = $5,
           suffix = $6,
           default_name = $7,
           counter_next = $8,
           counter_pad = $9,
           trigger_mode = $10,
           start_keywords = $11,
           start_message = $12,
           send_vcard = $13,
           vcard_name = $14,
           vcard_phone = $15,
           follow_up_rules = $16::jsonb,
           updated_at = now()
       WHERE user_id = $1
       RETURNING *`,
      [
        req.user.id,
        isActive,
        targetListId,
        nameTemplate.slice(0, 100),
        prefix,
        suffix,
        defaultName,
        counterNext,
        counterPad,
        triggerMode,
        startKeywords.slice(0, 500),
        startMessage.slice(0, 2000),
        sendVcard,
        vcardName,
        vcardPhone,
        JSON.stringify(followUpRules),
        JSON.stringify(sessionIds),
      ],
    );

    res.json({ config: rows[0] });
  } catch (err) {
    next(err);
  }
});

// POST /api/autosaver/test-save — immediately save a test contact to WhatsApp phonebook
autosaverRouter.post('/test-save', async (req, res, next) => {
  try {
    const phone = String(req.body?.phone || '').replace(/[^\d]/g, '');
    const waName = String(req.body?.name || '').trim();
    if (phone.length < 7) return res.status(400).json({ message: 'Enter a valid phone number with country code.' });

    const requestedSession = String(req.body?.sessionId || '').trim();
    const sessRes = requestedSession
      ? await q(
          `SELECT openwa_session_id FROM wm_sessions WHERE user_id = $1 AND openwa_session_id = $2 LIMIT 1`,
          [req.user.id, requestedSession],
        )
      : await q(
          `SELECT openwa_session_id FROM wm_sessions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`,
          [req.user.id],
        );
    const sessionId = sessRes.rows[0]?.openwa_session_id;
    if (!sessionId) return res.status(400).json({ message: 'No active WhatsApp session found.' });

    const cfg = await ensureConfig(req.user.id);
    const savedName = formatSavedContactName(cfg, {
      waName,
      phone,
      counter: cfg.counter_next,
    });

    const result = await saveContactToWhatsApp(sessionId, phone, savedName);
    if (!result.ok) {
      return res.status(502).json({ message: `WhatsApp save failed: ${result.error}` });
    }

    await q(
      `UPDATE wm_autosaver_configs SET counter_next = counter_next + 1, saved_count = saved_count + 1, updated_at = now() WHERE user_id = $1`,
      [req.user.id],
    );
    await q(
      `INSERT INTO wm_autosaver_leads (id, user_id, session_id, chat_id, phone, wa_name, saved_name, counter_num, wa_synced)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,true)
       ON CONFLICT (user_id, phone) DO UPDATE SET saved_name = EXCLUDED.saved_name, wa_synced = true`,
      [randomUUID(), req.user.id, sessionId, `${phone}@c.us`, phone, waName, savedName, cfg.counter_next],
    );

    res.json({ ok: true, savedName });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/autosaver/leads/:id
autosaverRouter.delete('/leads/:id', async (req, res, next) => {
  try {
    await q(`DELETE FROM wm_autosaver_leads WHERE id = $1 AND user_id = $2`, [req.params.id, req.user.id]);
    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
});
