import express from 'express';
import { randomUUID } from 'node:crypto';
import { config } from './config.js';
import { q } from './db.js';
import { newToken, sha256 } from './security.js';

// /api/account/* — profile, plan usage and WhatsMefy API keys. Everything here requires the
// browser session: an API key cannot mint or revoke keys, so a leaked key cannot spread.
export const accountRouter = express.Router();
const json = express.json({ limit: '10kb' });

accountRouter.use((req, res, next) => {
  if (req.auth?.via !== 'cookie') {
    return res.status(403).json({ message: 'Sign in to the dashboard to manage your account.' });
  }
  next();
});

accountRouter.get('/me', async (req, res, next) => {
  try {
    const actor = req.actor ?? req.user;
    const { rows } = await q(`SELECT count(*)::int AS count FROM wm_sessions WHERE user_id = $1`, [req.user.id]);
    res.json({
      id: actor.id,
      email: actor.email,
      name: actor.name,
      sessionLimit: config.maxSessionsPerUser,
      sessionCount: rows[0].count,
      workspace: req.org || null,
    });
  } catch (err) {
    next(err);
  }
});

const keyView = row => ({
  id: row.id,
  name: row.name,
  prefix: row.key_prefix,
  createdAt: row.created_at,
  lastUsedAt: row.last_used_at,
  revokedAt: row.revoked_at,
});

accountRouter.get('/keys', async (req, res, next) => {
  try {
    const actor = req.actor ?? req.user;
    const { rows } = await q(
      `SELECT id, name, key_prefix, created_at, last_used_at, revoked_at
         FROM wm_api_keys WHERE user_id = $1 ORDER BY created_at DESC`,
      [actor.id],
    );
    res.json(rows.map(keyView));
  } catch (err) {
    next(err);
  }
});

accountRouter.post('/keys', json, async (req, res, next) => {
  try {
    const actor = req.actor ?? req.user;
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (name.length < 1 || name.length > 60) {
      return res.status(400).json({ message: 'Give the key a name (up to 60 characters).' });
    }
    const { rows: active } = await q(
      `SELECT count(*)::int AS count FROM wm_api_keys WHERE user_id = $1 AND revoked_at IS NULL`,
      [actor.id],
    );
    if (active[0].count >= config.maxKeysPerUser) {
      return res.status(403).json({ message: `You can have up to ${config.maxKeysPerUser} active API keys.` });
    }

    const key = `wm_live_${newToken(32)}`;
    const id = randomUUID();
    const prefix = key.slice(0, 12);
    const { rows } = await q(
      `INSERT INTO wm_api_keys (id, user_id, name, key_prefix, key_hash) VALUES ($1, $2, $3, $4, $5)
       RETURNING id, name, key_prefix, created_at, last_used_at, revoked_at`,
      [id, actor.id, name, prefix, sha256(key)],
    );
    // The full key is returned exactly once. Only its hash is stored.
    res.status(201).json({ ...keyView(rows[0]), key });
  } catch (err) {
    next(err);
  }
});

accountRouter.delete('/keys/:id', async (req, res, next) => {
  try {
    const actor = req.actor ?? req.user;
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return res.status(404).json({ message: 'Key not found.' });
    const { rowCount } = await q(
      `UPDATE wm_api_keys SET revoked_at = now() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL`,
      [req.params.id, actor.id],
    );
    if (!rowCount) return res.status(404).json({ message: 'Key not found.' });
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});
