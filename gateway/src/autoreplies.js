import express from 'express';
import { randomUUID } from 'node:crypto';
import { q } from './db.js';

export const autorepliesRouter = express.Router();
autorepliesRouter.use(express.json({ limit: '1mb' }));

// GET /api/autoreplies — list user's rules + recent logs
autorepliesRouter.get('/', async (req, res, next) => {
  try {
    const [rulesRes, logsRes] = await Promise.all([
      q(
        `SELECT * FROM wm_autoreplies WHERE user_id = $1 ORDER BY priority ASC, created_at DESC`,
        [req.user.id],
      ),
      q(
        `SELECT id, rule_name, session_id, chat_id, sender_name, incoming_text, reply_sent, created_at
         FROM wm_autoreply_logs
         WHERE user_id = $1
         ORDER BY created_at DESC
         LIMIT 50`,
        [req.user.id],
      ),
    ]);
    res.json({ rules: rulesRes.rows, logs: logsRes.rows });
  } catch (err) {
    next(err);
  }
});

// POST /api/autoreplies — create a new auto-reply rule
autorepliesRouter.post('/', async (req, res, next) => {
  try {
    const {
      name,
      sessionIds = [],
      matchType = 'contains',
      keywords = '',
      replyType = 'text',
      replyBody = '',
      mediaUrl = null,
      targetScope = 'private',
      cooldownMin = 0,
      priority = 10,
    } = req.body || {};

    if (!String(name || '').trim()) {
      return res.status(400).json({ message: 'Rule name is required.' });
    }
    if (!['contains', 'exact', 'starts_with', 'regex', 'fallback'].includes(matchType)) {
      return res.status(400).json({ message: 'Invalid match type.' });
    }
    if (matchType !== 'fallback' && !String(keywords || '').trim()) {
      return res.status(400).json({ message: 'Enter at least one trigger keyword.' });
    }
    if (!['text', 'image', 'video', 'document'].includes(replyType)) {
      return res.status(400).json({ message: 'Invalid reply type.' });
    }
    if (replyType === 'text' && !String(replyBody || '').trim()) {
      return res.status(400).json({ message: 'Reply message text is required.' });
    }
    if (replyType !== 'text' && !String(mediaUrl || '').trim()) {
      return res.status(400).json({ message: 'Media URL is required for media replies.' });
    }
    if (!['private', 'group', 'all'].includes(targetScope)) {
      return res.status(400).json({ message: 'Invalid target scope.' });
    }

    const cleanSessionIds = Array.isArray(sessionIds)
      ? sessionIds.map(s => String(s || '').trim()).filter(Boolean)
      : [];

    const id = randomUUID();
    await q(
      `INSERT INTO wm_autoreplies (
        id, user_id, name, session_ids, match_type, keywords, reply_type, reply_body, media_url, target_scope, cooldown_min, priority
      ) VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [
        id,
        req.user.id,
        String(name).trim(),
        JSON.stringify(cleanSessionIds),
        matchType,
        String(keywords || '').trim(),
        replyType,
        String(replyBody || ''),
        mediaUrl ? String(mediaUrl).trim() : null,
        targetScope,
        Math.max(0, Number(cooldownMin) || 0),
        Number(priority) || 10,
      ],
    );

    res.status(201).json({ id });
  } catch (err) {
    next(err);
  }
});

// PATCH /api/autoreplies/:id/toggle — enable/disable rule
autorepliesRouter.patch('/:id/toggle', async (req, res, next) => {
  try {
    const { rows } = await q(
      `UPDATE wm_autoreplies SET is_active = NOT is_active WHERE id = $1 AND user_id = $2 RETURNING id, is_active`,
      [req.params.id, req.user.id],
    );
    if (!rows[0]) return res.status(404).json({ message: 'Rule not found.' });
    res.json(rows[0]);
  } catch (err) {
    next(err);
  }
});

// DELETE /api/autoreplies/:id
autorepliesRouter.delete('/:id', async (req, res, next) => {
  try {
    const { rowCount } = await q(`DELETE FROM wm_autoreplies WHERE id = $1 AND user_id = $2`, [
      req.params.id,
      req.user.id,
    ]);
    if (!rowCount) return res.status(404).json({ message: 'Rule not found.' });
    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
});
