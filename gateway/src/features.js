import express from 'express';
import { config } from './config.js';
import { q } from './db.js';

export const statsRouter = express.Router();
export const webhooksRouter = express.Router();
export const searchRouter = express.Router();

function scrub(node, prefix) {
  if (typeof node === 'string') return node.includes(prefix) ? node.replaceAll(prefix, '') : node;
  if (Array.isArray(node)) return node.map(item => scrub(item, prefix));
  if (node && typeof node === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(node)) out[k] = scrub(v, prefix);
    return out;
  }
  return node;
}

async function getUserSessionIds(userId) {
  const { rows } = await q(
    `SELECT openwa_session_id FROM wm_sessions WHERE user_id = $1 ORDER BY created_at ASC`,
    [userId],
  );
  return rows.map(r => r.openwa_session_id);
}

async function openwaGet(path) {
  if (!config.openwaUrl) return null;
  const res = await fetch(`${config.openwaUrl}/api${path}`, {
    headers: { 'x-api-key': config.openwaKey, accept: 'application/json' },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) return null;
  return res.json();
}

// 1. Per-user Overview Stats: GET /api/stats/overview
statsRouter.get('/overview', async (req, res, next) => {
  try {
    const ids = await getUserSessionIds(req.user.id);
    const sessions = (await Promise.all(ids.map(id => openwaGet(`/sessions/${encodeURIComponent(id)}`)))).filter(Boolean);

    const byStatus = {};
    let active = 0;
    for (const s of sessions) {
      const st = String(s.status ?? s.state ?? 'UNKNOWN').toUpperCase();
      byStatus[st] = (byStatus[st] ?? 0) + 1;
      if (['CONNECTED', 'WORKING', 'READY', 'AUTHENTICATED'].includes(st)) active++;
    }

    res.json({
      sessions: { active, total: sessions.length, byStatus },
      messages: { sent: 0, received: 0, failed: 0, today: { sent: 0, received: 0 } },
    });
  } catch (err) {
    next(err);
  }
});

// 2. Per-user Message Stats: GET /api/stats/messages
statsRouter.get('/messages', async (req, res, next) => {
  try {
    const ids = await getUserSessionIds(req.user.id);
    const sessions = (await Promise.all(ids.map(id => openwaGet(`/sessions/${encodeURIComponent(id)}`)))).filter(Boolean);

    res.json({
      timeSeries: [],
      byType: {},
      bySession: sessions.map(s => ({
        sessionId: scrub(s.id ?? s.name ?? '', req.user.prefix),
        name: scrub(s.name ?? s.id ?? '', req.user.prefix),
        sent: 0,
        received: 0,
      })),
      topChats: [],
    });
  } catch (err) {
    next(err);
  }
});

// 3. Per-user Global Webhooks List: GET /api/webhooks
webhooksRouter.get('/', async (req, res, next) => {
  try {
    const ids = await getUserSessionIds(req.user.id);
    const lists = await Promise.all(
      ids.map(async id => {
        const data = await openwaGet(`/sessions/${encodeURIComponent(id)}/webhooks`);
        return Array.isArray(data) ? data : Array.isArray(data?.data) ? data.data : [];
      }),
    );
    const all = scrub(lists.flat(), req.user.prefix);
    const offset = Math.max(0, Number.parseInt(String(req.query.offset ?? '0'), 10) || 0);
    const limit = Math.max(1, Number.parseInt(String(req.query.limit ?? '100'), 10) || 100);
    res.json(all.slice(offset, offset + limit));
  } catch (err) {
    next(err);
  }
});

// 4. Per-user Message Search: GET /api/search
searchRouter.get('/', async (req, res, next) => {
  try {
    const started = Date.now();
    const ids = await getUserSessionIds(req.user.id);
    if (ids.length === 0) {
      return res.json({ hits: [], total: 0, tookMs: 0, provider: 'whatsmefy' });
    }

    const ownedSet = new Set(ids);
    const requestedSession = typeof req.query.sessionId === 'string' ? req.query.sessionId : '';
    const targetIds = requestedSession
      ? ids.filter(id => id === requestedSession || id === `${req.user.prefix}${requestedSession}`)
      : ids;

    const hits = [];
    let provider = 'whatsmefy';
    for (const id of targetIds) {
      const params = new URLSearchParams();
      for (const [k, v] of Object.entries(req.query)) {
        if (k !== 'sessionId' && typeof v === 'string') params.set(k, v);
      }
      params.set('sessionId', id);
      const data = await openwaGet(`/search?${params.toString()}`);
      if (data?.provider) provider = data.provider;
      if (Array.isArray(data?.hits)) {
        for (const hit of data.hits) {
          if (!hit.sessionId || ownedSet.has(hit.sessionId)) hits.push(hit);
        }
      }
    }

    const cleanHits = scrub(hits, req.user.prefix);
    res.json({
      hits: cleanHits,
      total: cleanHits.length,
      tookMs: Date.now() - started,
      provider,
    });
  } catch (err) {
    next(err);
  }
});
