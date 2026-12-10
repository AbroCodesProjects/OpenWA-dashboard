import express from 'express';
import { Readable } from 'node:stream';
import { config } from './config.js';
import { q } from './db.js';

// /api/sessions/* — the only part of OpenWA's API that WhatsMefy customers can reach, and only
// for sessions they own. The OpenWA master key is added here and never leaves the server.
//
// Isolation rules:
//   * A request is allowed only if the session id in the path is owned by the caller (wm_sessions).
//   * Not-owned and non-existent sessions look identical (404).
//   * Everything outside /sessions (infra, plugins, logs, OpenWA's own keys, global search and
//     stats) is simply not routed here, so it cannot be reached.
//   * Customers' session names are namespaced with their private prefix inside OpenWA and the
//     prefix is stripped from every response.

export const sessionsRouter = express.Router();

const ID_RE = /^[A-Za-z0-9_-]{1,100}$/;
const NAME_RE = /^[a-z0-9-]+$/;
const NAME_MIN = 3;
const NAME_MAX = 40; // + 7-char prefix stays inside OpenWA's 50-character limit
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const BLOCKED_SUBPATHS = [/^\/proxy(\/|$)/]; // per-session outbound proxy: operator-only
const CREATE_FIELDS = ['name', 'proxyUrl', 'config'];

const notFound = res => res.status(404).json({ message: 'Session not found.' });

// ---------------------------------------------------------------------------------------------
// Ownership (positive answers cached for a minute so busy pages do not hit Postgres per request)
// ---------------------------------------------------------------------------------------------
const ownedCache = new Map();
const OWNED_TTL_MS = 60_000;

async function owns(userId, sessionId) {
  const key = `${userId}:${sessionId}`;
  const hit = ownedCache.get(key);
  if (hit && hit > Date.now()) return true;
  const { rowCount } = await q(`SELECT 1 FROM wm_sessions WHERE openwa_session_id = $1 AND user_id = $2`, [
    sessionId,
    userId,
  ]);
  if (rowCount) {
    ownedCache.set(key, Date.now() + OWNED_TTL_MS);
    return true;
  }
  return false;
}

const forgetOwned = (userId, sessionId) => ownedCache.delete(`${userId}:${sessionId}`);

// ---------------------------------------------------------------------------------------------
// Path safety. fetch() collapses "/../" before sending, so a path that passes the ownership
// check for one id could otherwise resolve to another session. Reject anything suspicious.
// ---------------------------------------------------------------------------------------------
function safeSubpath(rest) {
  if (rest === '') return true;
  if (rest.includes('%25') || rest.includes('//') || rest.includes('\\')) return false;
  for (const segment of rest.split('/')) {
    let decoded;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return false;
    }
    if (decoded === '.' || decoded === '..') return false;
    if (decoded.includes('/') || decoded.includes('\\') || decoded.includes('\0')) return false;
  }
  return true;
}

/** Removes the user's private name prefix from every string in a JSON value. */
function scrub(node, prefix) {
  if (typeof node === 'string') return node.includes(prefix) ? node.replaceAll(prefix, '') : node;
  if (Array.isArray(node)) return node.map(item => scrub(item, prefix));
  if (node && typeof node === 'object') {
    const out = {};
    for (const [key, value] of Object.entries(node)) out[key] = scrub(value, prefix);
    return out;
  }
  return node;
}

// ---------------------------------------------------------------------------------------------
// Talking to OpenWA
// ---------------------------------------------------------------------------------------------
const PASS_REQUEST_HEADERS = ['content-type', 'content-length', 'accept', 'accept-language', 'range'];
const PASS_RESPONSE_HEADERS = [
  'content-type',
  'content-length',
  'content-disposition',
  'cache-control',
  'etag',
  'last-modified',
  'content-range',
  'accept-ranges',
  'retry-after',
];

function upstreamInit(req, { body } = {}) {
  const headers = new Headers();
  for (const name of PASS_REQUEST_HEADERS) {
    const value = req.headers[name];
    if (typeof value === 'string') headers.set(name, value);
  }
  headers.set('x-api-key', config.openwaKey);

  const init = { method: req.method, headers, redirect: 'manual', signal: AbortSignal.timeout(120_000) };
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    if (body !== undefined) {
      headers.delete('content-length');
      headers.set('content-type', 'application/json');
      init.body = body;
    } else {
      init.body = Readable.toWeb(req);
      init.duplex = 'half';
    }
  }
  return init;
}

const upstreamUrl = (path, search = '') => `${config.openwaUrl}/api${path}${search}`;

function sendUnavailable(res) {
  if (!res.headersSent) {
    res.status(502).json({ message: 'The WhatsApp service is temporarily unavailable. Please try again shortly.' });
  }
}

const isJsonResponse = upstream => (upstream.headers.get('content-type') ?? '').includes('application/json');

/**
 * Sends OpenWA's answer to the browser. Error bodies, and success bodies when `scrubSuccess` is
 * set (session objects carry the namespaced name), are buffered and stripped of the user's name
 * prefix. Everything else (messages, media, chats...) is streamed straight through.
 */
async function relay(upstream, res, { prefix, scrubSuccess = false }) {
  if (isJsonResponse(upstream) && (scrubSuccess || upstream.status >= 400)) {
    const text = await upstream.text();
    let out = text;
    try {
      out = JSON.stringify(scrub(JSON.parse(text), prefix));
    } catch {
      // Not parseable JSON: send it unchanged.
    }
    res.status(upstream.status).type('application/json').send(out);
    return;
  }

  res.status(upstream.status);
  for (const name of PASS_RESPONSE_HEADERS) {
    const value = upstream.headers.get(name);
    if (value) res.setHeader(name, value);
  }
  if (!upstream.body) {
    res.end();
    return;
  }
  const stream = Readable.fromWeb(upstream.body);
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

// ---------------------------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------------------------
const json = express.json({ limit: '1mb' });

// Standalone in-memory session store used when OPENWA_URL is not configured
const standaloneSessions = new Map();

// List: built from the user's own sessions, one by one, so no other customer's session can slip in.
sessionsRouter.get('/', async (req, res, next) => {
  try {
    const { rows } = await q(
      `SELECT openwa_session_id FROM wm_sessions WHERE user_id = $1 ORDER BY created_at ASC`,
      [req.user.id],
    );
    if (!config.openwaUrl) {
      const list = rows
        .map(({ openwa_session_id: id }) => standaloneSessions.get(id))
        .filter(Boolean);
      return res.json(scrub(list, req.user.prefix));
    }
    const results = await Promise.all(
      rows.map(async ({ openwa_session_id: id }) => {
        const upstream = await fetch(upstreamUrl(`/sessions/${encodeURIComponent(id)}`), {
          headers: { 'x-api-key': config.openwaKey, accept: 'application/json' },
          signal: AbortSignal.timeout(30_000),
        });
        if (upstream.status === 404) {
          // Deleted directly in OpenWA: drop the stale ownership row.
          await q(`DELETE FROM wm_sessions WHERE openwa_session_id = $1`, [id]);
          forgetOwned(req.user.id, id);
          return null;
        }
        if (!upstream.ok) throw new Error(`OpenWA answered ${upstream.status}`);
        return upstream.json();
      }),
    );
    res.json(scrub(results.filter(Boolean), req.user.prefix));
  } catch (err) {
    if (err?.name === 'TimeoutError' || err?.cause?.code || /OpenWA answered|fetch failed/.test(err?.message ?? '')) {
      return sendUnavailable(res);
    }
    next(err);
  }
});

// Create: enforce the plan limit, namespace the name, record ownership.
sessionsRouter.post('/', json, async (req, res, next) => {
  try {
    if (req.org?.role === 'viewer' || req.org?.role === 'agent') {
      return res.status(403).json({ message: 'Only organization owners, admins, or supervisors can create WhatsApp sessions.' });
    }
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!NAME_RE.test(name) || name.length < NAME_MIN || name.length > NAME_MAX) {
      return res.status(400).json({
        message: `Session names use lowercase letters, numbers and dashes, ${NAME_MIN}-${NAME_MAX} characters.`,
      });
    }

    const { rows } = await q(`SELECT count(*)::int AS count FROM wm_sessions WHERE user_id = $1`, [req.user.id]);
    if (rows[0].count >= config.maxSessionsPerUser) {
      return res.status(403).json({
        code: 'SESSION_LIMIT',
        message: `Your plan includes ${config.maxSessionsPerUser} WhatsApp session${config.maxSessionsPerUser === 1 ? '' : 's'}.`,
      });
    }

    const payload = {};
    for (const field of CREATE_FIELDS) if (body[field] !== undefined) payload[field] = body[field];
    payload.name = `${req.user.prefix}${name}`;

    if (!config.openwaUrl) {
      const now = new Date().toISOString();
      const created = {
        id: payload.name,
        name: payload.name,
        status: 'created',
        engineLoaded: false,
        createdAt: now,
        updatedAt: now,
      };
      standaloneSessions.set(created.id, created);
      await q(`INSERT INTO wm_sessions (openwa_session_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [
        created.id,
        req.user.id,
      ]);
      return res.status(201).json(scrub(created, req.user.prefix));
    }

    const upstream = await fetch(upstreamUrl('/sessions'), upstreamInit(req, { body: JSON.stringify(payload) }));
    if (!upstream.ok || !isJsonResponse(upstream)) {
      return relay(upstream, res, { prefix: req.user.prefix });
    }

    const text = await upstream.text();
    let created = null;
    try {
      created = JSON.parse(text);
    } catch {
      // Handled below: nothing to record.
    }
    const id = created?.id ?? created?.data?.id;
    if (typeof id !== 'string') {
      return res.status(502).json({ message: 'Unexpected answer from the WhatsApp service.' });
    }

    // Record ownership BEFORE answering, so the very next list call already includes the session.
    try {
      await q(`INSERT INTO wm_sessions (openwa_session_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [
        id,
        req.user.id,
      ]);
    } catch (err) {
      // Never leave an owner-less session running inside OpenWA.
      console.error('[proxy] could not record ownership, removing session:', err.message);
      await fetch(upstreamUrl(`/sessions/${encodeURIComponent(id)}`), {
        method: 'DELETE',
        headers: { 'x-api-key': config.openwaKey },
      }).catch(() => {});
      return res.status(500).json({ message: 'Could not create the session. Please try again.' });
    }
    res.status(upstream.status).json(scrub(created, req.user.prefix));
  } catch (err) {
    if (err?.name === 'TimeoutError' || err?.cause?.code || /fetch failed/.test(err?.message ?? '')) {
      return sendUnavailable(res);
    }
    next(err);
  }
});

// Everything under /sessions/:id/**
sessionsRouter.use(async (req, res, next) => {
  try {
    if (!METHODS.has(req.method)) return res.status(405).json({ message: 'Method not allowed.' });

    // req.url is relative to the /sessions mount: "/<id>/<rest>?<query>". Parse it by hand: URL()
    // would normalise "/../" away and defeat the checks below.
    const queryAt = req.url.indexOf('?');
    const pathname = queryAt === -1 ? req.url : req.url.slice(0, queryAt);
    const search = queryAt === -1 ? '' : req.url.slice(queryAt);

    const match = /^\/([^/]+)(\/.*)?$/.exec(pathname);
    if (!match) return notFound(res);
    const sessionId = match[1];
    const rest = (match[2] ?? '').replace(/\/$/, '');

    if (!ID_RE.test(sessionId) || !safeSubpath(rest)) return notFound(res);
    if (BLOCKED_SUBPATHS.some(re => re.test(rest))) {
      return res.status(403).json({ message: 'This action is not available on your plan.' });
    }
    if (!(await owns(req.user.id, sessionId))) return notFound(res);

    if (req.org?.role === 'viewer' && req.method !== 'GET' && req.method !== 'HEAD') {
      return res.status(403).json({ message: 'Viewers have read-only access in this organization.' });
    }

    const path = `/sessions/${sessionId}${rest}`;
    const isSessionRoot = rest === '';

    if (isSessionRoot && (req.method === 'DELETE' || req.method === 'PATCH' || req.method === 'PUT')) {
      if (req.org?.role === 'agent') {
        return res.status(403).json({ message: 'Agents cannot modify or delete WhatsApp sessions.' });
      }
      if (req.method === 'DELETE' && req.org?.role === 'supervisor') {
        return res.status(403).json({ message: 'Only organization owners or admins can delete WhatsApp sessions.' });
      }
    }

    // Renaming (PATCH/PUT on the session itself) keeps the name inside the user's namespace.
    let body;
    if (isSessionRoot && (req.method === 'PATCH' || req.method === 'PUT')) {
      await new Promise((resolve, reject) => json(req, res, err => (err ? reject(err) : resolve())));
      const parsed = req.body && typeof req.body === 'object' ? { ...req.body } : {};
      if (parsed.name !== undefined) {
        const name = typeof parsed.name === 'string' ? parsed.name.trim() : '';
        if (!NAME_RE.test(name) || name.length < NAME_MIN || name.length > NAME_MAX) {
          return res.status(400).json({
            message: `Session names use lowercase letters, numbers and dashes, ${NAME_MIN}-${NAME_MAX} characters.`,
          });
        }
        parsed.name = `${req.user.prefix}${name}`;
      }
      body = JSON.stringify(parsed);
    }

    if (!config.openwaUrl) {
      const existing = standaloneSessions.get(sessionId);
      if (isSessionRoot && req.method === 'GET') {
        if (!existing) return notFound(res);
        return res.json(scrub(existing, req.user.prefix));
      }
      if (isSessionRoot && req.method === 'DELETE') {
        standaloneSessions.delete(sessionId);
        await q(`DELETE FROM wm_sessions WHERE openwa_session_id = $1 AND user_id = $2`, [sessionId, req.user.id]);
        forgetOwned(req.user.id, sessionId);
        return res.status(204).end();
      }
      if (rest === '/chats' && req.method === 'GET') return res.json([]);
      if (rest === '/contacts' && req.method === 'GET') return res.json([]);
      if (rest === '/webhooks' && req.method === 'GET') return res.json([]);
      if (rest === '/templates' && req.method === 'GET') return res.json([]);
      if (rest === '/groups' && req.method === 'GET') return res.json([]);
      return res.status(503).json({
        message: 'WhatsApp engine is not connected. Set OPENWA_URL and OPENWA_MASTER_KEY to connect an OpenWA instance.',
      });
    }

    const upstream = await fetch(upstreamUrl(path, search), upstreamInit(req, { body }));
    // The session object itself carries the namespaced name, so scrub it. Other routes stream
    // straight through (their error bodies are still scrubbed).
    await relay(upstream, res, { prefix: req.user.prefix, scrubSuccess: isSessionRoot });

    if (isSessionRoot && req.method === 'DELETE' && upstream.ok) {
      await q(`DELETE FROM wm_sessions WHERE openwa_session_id = $1 AND user_id = $2`, [sessionId, req.user.id]);
      forgetOwned(req.user.id, sessionId);
    }
  } catch (err) {
    if (err?.name === 'TimeoutError' || err?.cause?.code || /fetch failed/.test(err?.message ?? '')) {
      return sendUnavailable(res);
    }
    next(err);
  }
});
