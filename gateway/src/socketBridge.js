import { Server } from 'socket.io';
import { io as ioClient } from 'socket.io-client';
import { config } from './config.js';
import { q } from './db.js';
import { sha256 } from './security.js';
import { readCookie } from './auth.js';

let eventsNs = null;
const trackedSessions = new Set();
let upstreamSocket = null;

async function resolveSocketUser(req) {
  const apiKey = req.headers['x-api-key'];
  if (typeof apiKey === 'string' && apiKey.startsWith('wm_')) {
    const { rows } = await q(
      `SELECT u.id FROM wm_api_keys k JOIN wm_users u ON u.id = k.user_id
       WHERE k.key_hash = $1 AND k.revoked_at IS NULL LIMIT 1`,
      [sha256(apiKey)],
    );
    return rows[0]?.id || null;
  }

  const token = readCookie(req, config.cookieName);
  if (!token) return null;
  const { rows } = await q(
    `SELECT u.id FROM wm_browser_sessions s JOIN wm_users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now() LIMIT 1`,
    [sha256(token)],
  );
  return rows[0]?.id || null;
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

function connectUpstreamOpenWA() {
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
      const userId = await resolveSocketUser(socket.request);
      if (!userId) return next(new Error('Unauthorized'));
      socket.data.userId = userId;
      next();
    } catch (err) {
      next(err);
    }
  });

  eventsNs.on('connection', socket => {
    const userId = socket.data.userId;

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

        // Enforce per-user session ownership
        const { rowCount } = await q(
          `SELECT 1 FROM wm_sessions WHERE user_id = $1 AND openwa_session_id = $2 LIMIT 1`,
          [userId, sessionId],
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
  q(`SELECT DISTINCT openwa_session_id FROM wm_sessions`)
    .then(({ rows }) => {
      for (const r of rows) trackedSessions.add(r.openwa_session_id);
      connectUpstreamOpenWA();
    })
    .catch(() => connectUpstreamOpenWA());
}
