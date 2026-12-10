import { Server } from 'socket.io';
import { io as ioClient } from 'socket.io-client';
import { config } from './config.js';
import { q } from './db.js';
import { sha256 } from './security.js';
import { readBearerToken, readCookie } from './auth.js';
import { resolveWorkspaceContext } from './workspaceContext.js';

let eventsNs = null;
const trackedSessions = new Set();
let upstreamSocket = null;

async function resolveSocketUser(req, auth) {
  const requestedOrgId =
    (typeof req.headers['x-workspace-org-id'] === 'string' ? req.headers['x-workspace-org-id'] : null) ||
    (typeof auth?.orgId === 'string' ? auth.orgId : null);

  const apiKey = req.headers['x-api-key'];
  if (typeof apiKey === 'string' && apiKey.startsWith('wm_')) {
    const { rows } = await q(
      `SELECT u.id, u.email, u.name, u.name_prefix FROM wm_api_keys k JOIN wm_users u ON u.id = k.user_id
       WHERE k.key_hash = $1 AND k.revoked_at IS NULL LIMIT 1`,
      [sha256(apiKey)],
    );
    if (!rows[0]) return null;
    const actor = { id: rows[0].id, email: rows[0].email, name: rows[0].name, prefix: rows[0].name_prefix };
    const ctx = await resolveWorkspaceContext(actor, requestedOrgId);
    return { actorId: actor.id, workspaceUserId: ctx.workspaceOwner.id, orgId: ctx.org.id };
  }

  const token =
    readCookie(req, config.cookieName) ||
    readBearerToken(req) ||
    (typeof auth?.sessionToken === 'string' ? auth.sessionToken : null);
  if (!token) return null;
  const { rows } = await q(
    `SELECT u.id, u.email, u.name, u.name_prefix, s.active_org_id
       FROM wm_browser_sessions s JOIN wm_users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now() LIMIT 1`,
    [sha256(token)],
  );
  if (!rows[0]) return null;
  const actor = { id: rows[0].id, email: rows[0].email, name: rows[0].name, prefix: rows[0].name_prefix };
  const ctx = await resolveWorkspaceContext(actor, requestedOrgId || rows[0].active_org_id || null);
  return { actorId: actor.id, workspaceUserId: ctx.workspaceOwner.id, orgId: ctx.org.id };
}

function subscribeUpstreamSession(sessionId) {
  if (!sessionId || sessionId === '*') return;
  trackedSessions.add(sessionId);
  if (upstreamSocket?.connected) {
    upstreamSocket.emit('message', {
      type: 'subscribe',
      sessionId,
      events: [
        'session.status',
        'session.qr',
        'session.restriction',
        'message.received',
        'message.sent',
        'message.ack',
        'message.reaction',
        'message.revoked',
        'message.edited',
        'status.received',
      ],
      requestId: `gw-${sessionId}`,
    });
  }
}

export function broadcastSessionEvent(sessionId, event, data, timestamp = new Date().toISOString()) {
  if (!eventsNs || !sessionId || !event) return;
  eventsNs.to(`session:${sessionId}`).emit('message', {
    type: 'event',
    timestamp,
    payload: {
      event,
      sessionId,
      data: data || {},
    },
  });
}

export function broadcastOrgEvent(orgId, event, data, timestamp = new Date().toISOString()) {
  if (!eventsNs || !orgId || !event) return;
  eventsNs.to(`org:${orgId}`).emit('message', {
    type: 'event',
    timestamp,
    payload: {
      event,
      sessionId: data?.sessionId || data?.assignment?.sessionId || data?.note?.sessionId || '',
      orgId,
      data: data || {},
    },
  });
}

function connectUpstreamOpenWA() {
  if (!config.openwaUrl) return;
  upstreamSocket = ioClient(`${config.openwaUrl}/events`, {
    autoConnect: true,
    reconnection: true,
    reconnectionDelay: 1500,
    extraHeaders: {
      'x-api-key': config.openwaKey,
    },
    auth: {
      apiKey: config.openwaKey,
    },
  });

  upstreamSocket.on('connect', () => {
    console.log('[socket-bridge] Connected to upstream OpenWA /events');
    for (const sessionId of trackedSessions) {
      subscribeUpstreamSession(sessionId);
    }
  });

  upstreamSocket.on('message', frame => {
    if (!frame || frame.type !== 'event' || !frame.payload) return;
    const { sessionId, event, data } = frame.payload;
    if (!sessionId || !event) return;
    broadcastSessionEvent(sessionId, event, data, frame.timestamp || new Date().toISOString());
  });

  upstreamSocket.on('connect_error', err => {
    console.warn('[socket-bridge] Upstream OpenWA /events error:', err.message);
  });
}

export function attachSocketBridge(httpServer) {
  const io = new Server(httpServer, {
    path: '/socket.io',
    cors: {
      origin: true,
      credentials: true,
    },
  });

  eventsNs = io.of('/events');

  eventsNs.use(async (socket, next) => {
    try {
      const resolved = await resolveSocketUser(socket.request, socket.handshake?.auth);
      if (!resolved) return next(new Error('Unauthorized'));
      socket.data.actorId = resolved.actorId;
      socket.data.workspaceUserId = resolved.workspaceUserId;
      socket.data.orgId = resolved.orgId;
      next();
    } catch (err) {
      next(err);
    }
  });

  eventsNs.on('connection', socket => {
    const workspaceUserId = socket.data.workspaceUserId;
    if (socket.data.orgId) {
      socket.join(`org:${socket.data.orgId}`);
    }

    socket.on('message', async msg => {
      if (!msg || typeof msg.type !== 'string') return;

      if (msg.type === 'ping') {
        socket.emit('message', { type: 'pong' });
        return;
      }

      if (msg.type === 'unsubscribe' && typeof msg.sessionId === 'string') {
        socket.leave(`session:${msg.sessionId}`);
        socket.emit('message', {
          type: 'unsubscribed',
          sessionId: msg.sessionId,
          requestId: msg.requestId,
        });
        return;
      }

      if (msg.type === 'subscribe' && typeof msg.sessionId === 'string') {
        const sessionId = msg.sessionId;
        const eventsList = Array.isArray(msg.events) ? msg.events : [];

        // Wildcard '*' triggers client fallback to per-session subscriptions
        if (sessionId === '*') {
          socket.emit('message', {
            type: 'error',
            code: 'FORBIDDEN_SESSION',
            message: 'Subscribe per session.',
            requestId: msg.requestId,
          });
          return;
        }

        // Enforce workspace session ownership
        const { rowCount } = await q(
          `SELECT 1 FROM wm_sessions WHERE user_id = $1 AND openwa_session_id = $2 LIMIT 1`,
          [workspaceUserId, sessionId],
        ).catch(() => ({ rowCount: 0 }));

        if (!rowCount) {
          socket.emit('message', {
            type: 'error',
            code: 'FORBIDDEN_SESSION',
            message: 'Session not found.',
            requestId: msg.requestId,
          });
          return;
        }

        socket.join(`session:${sessionId}`);
        subscribeUpstreamSession(sessionId);

        socket.emit('message', {
          type: 'subscribed',
          sessionId,
          events: eventsList,
          requestId: msg.requestId,
        });
      }
    });
  });

  // Pre-load all active user sessions into upstream subscription set
  if (config.openwaUrl) {
    q(`SELECT DISTINCT openwa_session_id FROM wm_sessions`)
      .then(({ rows }) => {
        for (const r of rows) trackedSessions.add(r.openwa_session_id);
        connectUpstreamOpenWA();
      })
      .catch(() => connectUpstreamOpenWA());
  }
}
