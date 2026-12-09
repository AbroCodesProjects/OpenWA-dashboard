import express from 'express';
import { randomUUID } from 'node:crypto';
import { config } from './config.js';
import { q } from './db.js';

export const contactsRouter = express.Router();
contactsRouter.use(express.json({ limit: '5mb' }));

function normalizePhone(raw) {
  const digits = String(raw || '').replace(/[^\d]/g, '');
  if (digits.length < 7 || digits.length > 16) return '';
  return digits;
}

function parseCsvLine(line, delimiter = ',') {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function parseRawContacts(rawText) {
  const lines = String(rawText || '')
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return [];

  const first = lines[0];
  const delimiter = first.includes('\t') ? '\t' : first.includes(';') ? ';' : ',';
  const firstCols = parseCsvLine(first, delimiter).map(c => c.toLowerCase());

  let phoneIdx = 0;
  let nameIdx = 1;
  let c1Idx = 2;
  let c2Idx = 3;
  let startRow = 0;

  const hasHeader = firstCols.some(c =>
    ['phone', 'number', 'mobile', 'whatsapp', 'tel', 'telephone', 'name', 'fullname', 'full_name'].includes(c),
  );

  if (hasHeader) {
    startRow = 1;
    const pCol = firstCols.findIndex(c => ['phone', 'number', 'mobile', 'whatsapp', 'tel', 'telephone'].includes(c));
    const nCol = firstCols.findIndex(c => ['name', 'fullname', 'full_name', 'first_name', 'contact'].includes(c));
    const c1Col = firstCols.findIndex(c => ['custom1', 'company', 'tag', 'group', 'city', 'var1'].includes(c));
    const c2Col = firstCols.findIndex(c => ['custom2', 'email', 'note', 'notes', 'var2'].includes(c));
    phoneIdx = pCol >= 0 ? pCol : 0;
    nameIdx = nCol >= 0 ? nCol : -1;
    c1Idx = c1Col >= 0 ? c1Col : -1;
    c2Idx = c2Col >= 0 ? c2Col : -1;
  }

  const parsed = [];
  for (let i = startRow; i < lines.length; i++) {
    const cols = parseCsvLine(lines[i], delimiter);
    const phone = normalizePhone(cols[phoneIdx]);
    if (!phone) continue;
    parsed.push({
      phone,
      name: nameIdx >= 0 ? String(cols[nameIdx] || '').slice(0, 120) : '',
      custom1: c1Idx >= 0 ? String(cols[c1Idx] || '').slice(0, 200) : '',
      custom2: c2Idx >= 0 ? String(cols[c2Idx] || '').slice(0, 200) : '',
    });
  }
  return parsed;
}

async function upsertContactBatch(userId, listId, items) {
  const deduped = new Map();
  let skipped = 0;

  for (const item of items) {
    const phone = normalizePhone(item.phone);
    if (!phone) {
      skipped++;
      continue;
    }
    const existing = deduped.get(phone);
    deduped.set(phone, {
      phone,
      name: String(item.name || existing?.name || '').trim().slice(0, 120),
      custom1: String(item.custom1 || existing?.custom1 || '').trim().slice(0, 200),
      custom2: String(item.custom2 || existing?.custom2 || '').trim().slice(0, 200),
    });
  }

  const entries = Array.from(deduped.values());
  if (entries.length === 0) return { saved: 0, skipped };

  for (const c of entries) {
    await q(
      `INSERT INTO wm_contacts (id, user_id, list_id, phone, name, custom1, custom2)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (list_id, phone) DO UPDATE SET
         name = COALESCE(NULLIF(EXCLUDED.name, ''), wm_contacts.name),
         custom1 = COALESCE(NULLIF(EXCLUDED.custom1, ''), wm_contacts.custom1),
         custom2 = COALESCE(NULLIF(EXCLUDED.custom2, ''), wm_contacts.custom2)`,
      [randomUUID(), userId, listId, c.phone, c.name, c.custom1, c.custom2],
    );
  }

  return { saved: entries.length, skipped };
}

// GET /api/contacts/lists
contactsRouter.get('/lists', async (req, res, next) => {
  try {
    const { rows } = await q(
      `SELECT l.id, l.name, l.description, l.created_at,
              COUNT(c.id)::int AS contact_count
       FROM wm_contact_lists l
       LEFT JOIN wm_contacts c ON c.list_id = l.id
       WHERE l.user_id = $1
       GROUP BY l.id
       ORDER BY l.created_at DESC`,
      [req.user.id],
    );
    res.json({ lists: rows });
  } catch (err) {
    next(err);
  }
});

// POST /api/contacts/lists
contactsRouter.post('/lists', async (req, res, next) => {
  try {
    const name = String(req.body?.name || '').trim();
    const description = String(req.body?.description || '').trim();
    if (!name) return res.status(400).json({ message: 'List name is required.' });

    const id = randomUUID();
    await q(
      `INSERT INTO wm_contact_lists (id, user_id, name, description) VALUES ($1, $2, $3, $4)`,
      [id, req.user.id, name.slice(0, 120), description.slice(0, 300)],
    );
    res.status(201).json({ id, name, description, contact_count: 0 });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/contacts/lists/:id
contactsRouter.delete('/lists/:id', async (req, res, next) => {
  try {
    const { rowCount } = await q(`DELETE FROM wm_contact_lists WHERE id = $1 AND user_id = $2`, [
      req.params.id,
      req.user.id,
    ]);
    if (!rowCount) return res.status(404).json({ message: 'Contact list not found.' });
    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
});

// GET /api/contacts/lists/:id
contactsRouter.get('/lists/:id', async (req, res, next) => {
  try {
    const listRes = await q(
      `SELECT id, name, description, created_at FROM wm_contact_lists WHERE id = $1 AND user_id = $2`,
      [req.params.id, req.user.id],
    );
    if (!listRes.rows[0]) return res.status(404).json({ message: 'Contact list not found.' });

    const contactsRes = await q(
      `SELECT id, phone, name, custom1, custom2, created_at
       FROM wm_contacts
       WHERE list_id = $1 AND user_id = $2
       ORDER BY created_at DESC`,
      [req.params.id, req.user.id],
    );

    res.json({ list: listRes.rows[0], contacts: contactsRes.rows });
  } catch (err) {
    next(err);
  }
});

// POST /api/contacts/lists/:id/import
contactsRouter.post('/lists/:id/import', async (req, res, next) => {
  try {
    const listRes = await q(`SELECT id FROM wm_contact_lists WHERE id = $1 AND user_id = $2`, [
      req.params.id,
      req.user.id,
    ]);
    if (!listRes.rows[0]) return res.status(404).json({ message: 'Contact list not found.' });

    const items = Array.isArray(req.body?.rows)
      ? req.body.rows
      : parseRawContacts(req.body?.rawText || '');

    if (items.length === 0) {
      return res.status(400).json({ message: 'No valid phone numbers found to import.' });
    }

    const result = await upsertContactBatch(req.user.id, req.params.id, items);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// POST /api/contacts/lists/:id/sync-chats — pull address book & chats from connected WhatsApp session
contactsRouter.post('/lists/:id/sync-chats', async (req, res, next) => {
  try {
    const listRes = await q(`SELECT id FROM wm_contact_lists WHERE id = $1 AND user_id = $2`, [
      req.params.id,
      req.user.id,
    ]);
    if (!listRes.rows[0]) return res.status(404).json({ message: 'Contact list not found.' });

    const requestedSession = String(req.body?.sessionId || '').trim();
    const sessRes = requestedSession
      ? await q(
          `SELECT openwa_session_id FROM wm_sessions WHERE user_id = $1 AND openwa_session_id = $2`,
          [req.user.id, requestedSession],
        )
      : await q(
          `SELECT openwa_session_id FROM wm_sessions WHERE user_id = $1 ORDER BY created_at DESC`,
          [req.user.id],
        );

    const sessionIds = sessRes.rows.map(r => r.openwa_session_id);
    if (sessionIds.length === 0) {
      return res.status(400).json({ message: 'No matching WhatsApp session found.' });
    }

    const headers = { 'x-api-key': config.openwaKey, accept: 'application/json' };
    const byPhone = new Map();
    let anyReachable = false;

    for (const sessionId of sessionIds) {
      const [sessInfoRes, contactsRes, chatsRes] = await Promise.all([
        fetch(`${config.openwaUrl}/api/sessions/${encodeURIComponent(sessionId)}`, { headers, signal: AbortSignal.timeout(15_000) }).catch(() => null),
        fetch(`${config.openwaUrl}/api/sessions/${encodeURIComponent(sessionId)}/contacts?limit=1000&offset=0`, { headers, signal: AbortSignal.timeout(20_000) }).catch(() => null),
        fetch(`${config.openwaUrl}/api/sessions/${encodeURIComponent(sessionId)}/chats?limit=500&offset=0`, { headers, signal: AbortSignal.timeout(20_000) }).catch(() => null),
      ]);

      if (!contactsRes?.ok && !chatsRes?.ok) continue;
      anyReachable = true;

      const sessInfo = sessInfoRes?.ok ? await sessInfoRes.json().catch(() => ({})) : {};
      const selfPhone = normalizePhone(sessInfo?.phone || '');

      const rawContacts = contactsRes?.ok ? await contactsRes.json().catch(() => []) : [];
      const contactsList = Array.isArray(rawContacts) ? rawContacts : Array.isArray(rawContacts?.data) ? rawContacts.data : [];

      const rawChats = chatsRes?.ok ? await chatsRes.json().catch(() => []) : [];
      const chatsList = Array.isArray(rawChats) ? rawChats : Array.isArray(rawChats?.data) ? rawChats.data : [];

      for (const c of contactsList) {
        if (!c) continue;
        const id = String(c.id || '');
        if (id.endsWith('@g.us') || id.endsWith('@broadcast') || id.endsWith('@newsletter')) continue;

        const rawPhone = c.number || (id.endsWith('@c.us') ? id.split('@')[0] : '');
        const phone = normalizePhone(rawPhone);
        if (!phone || (selfPhone && phone === selfPhone)) continue;

        const name = String(c.name || c.pushName || '').trim();
        byPhone.set(phone, {
          phone,
          name: /^\d{11,}$/.test(name) ? '' : name,
          custom1: c.isMyContact ? 'Saved Contact' : 'WhatsApp Contact',
          custom2: sessionId,
        });
      }

      for (const ch of chatsList) {
        if (!ch || ch.isGroup || ch.kind === 'group' || ch.kind === 'channel' || ch.kind === 'broadcast') continue;
        const id = String(ch.id || '');
        if (id.endsWith('@g.us') || id === 'status@broadcast') continue;

        const rawPhone = ch.phone || (id.endsWith('@c.us') ? id.split('@')[0] : '');
        const phone = normalizePhone(rawPhone);
        if (!phone || (selfPhone && phone === selfPhone)) continue;

        const existing = byPhone.get(phone);
        const name = String(ch.name || '').trim();
        const cleanName = /^\d{11,}$/.test(name) ? '' : name;
        byPhone.set(phone, {
          phone,
          name: existing?.name || cleanName,
          custom1: existing?.custom1 || 'WhatsApp Chat',
          custom2: existing?.custom2 || sessionId,
        });
      }
    }

    if (!anyReachable) {
      return res.status(502).json({ message: 'Could not fetch contacts from connected WhatsApp session(s).' });
    }

    const extracted = Array.from(byPhone.values());
    if (extracted.length === 0) {
      return res.status(400).json({ message: 'No phone-mapped contacts found in this session.' });
    }

    const result = await upsertContactBatch(req.user.id, req.params.id, extracted);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// GET /api/contacts/lists/:id/export.csv
contactsRouter.get('/lists/:id/export.csv', async (req, res, next) => {
  try {
    const listRes = await q(`SELECT name FROM wm_contact_lists WHERE id = $1 AND user_id = $2`, [
      req.params.id,
      req.user.id,
    ]);
    if (!listRes.rows[0]) return res.status(404).json({ message: 'Contact list not found.' });

    const { rows } = await q(
      `SELECT phone, name, custom1, custom2 FROM wm_contacts WHERE list_id = $1 AND user_id = $2 ORDER BY created_at ASC`,
      [req.params.id, req.user.id],
    );

    const esc = v => `"${String(v || '').replaceAll('"', '""')}"`;
    const csv = [
      'phone,name,custom1,custom2',
      ...rows.map(r => [esc(r.phone), esc(r.name), esc(r.custom1), esc(r.custom2)].join(',')),
    ].join('\n');

    const safeName = listRes.rows[0].name.replace(/[^a-zA-Z0-9_-]+/g, '_').toLowerCase() || 'contacts';
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}.csv"`);
    res.send(csv);
  } catch (err) {
    next(err);
  }
});

// DELETE /api/contacts/items/:contactId
contactsRouter.delete('/items/:contactId', async (req, res, next) => {
  try {
    const { rowCount } = await q(`DELETE FROM wm_contacts WHERE id = $1 AND user_id = $2`, [
      req.params.contactId,
      req.user.id,
    ]);
    if (!rowCount) return res.status(404).json({ message: 'Contact not found.' });
    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
});
