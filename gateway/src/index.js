import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { config } from './config.js';
import { migrate, pool } from './db.js';
import { securityHeaders } from './security.js';
import { authRouter, authenticate } from './auth.js';
import { accountRouter } from './account.js';
import { sessionsRouter } from './proxy.js';
import { autorepliesRouter } from './autoreplies.js';
import { contactsRouter } from './contacts.js';
import { autosaverRouter } from './autosaver.js';
import { attachSocketBridge } from './socketBridge.js';
import { startAutoReplyWorker, handleIncomingWebhook } from './autoreplyWorker.js';
import { statsRouter, webhooksRouter, searchRouter } from './features.js';
import { handlePublicInviteLookup, orgsRouter } from './orgs.js';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', config.trustProxy);
app.use(securityHeaders(config));

// Plain liveness probe for Docker / uptime monitors.
app.get('/healthz', (req, res) => res.json({ ok: true }));

// ---- API -------------------------------------------------------------------------------------
const api = express.Router();
api.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});

const health = (req, res) => res.json({ status: 'ok', version: config.version });
api.get('/health', health);
api.get('/health/ready', health);

api.get('/auth/invite', handlePublicInviteLookup);
api.use('/auth', authRouter);
api.use('/account', authenticate, accountRouter);
api.use('/orgs', authenticate, orgsRouter);
api.use('/sessions', authenticate, sessionsRouter);
api.use('/autoreplies', authenticate, autorepliesRouter);
api.use('/contacts', authenticate, contactsRouter);
api.use('/autosaver', authenticate, autosaverRouter);
api.use('/stats', authenticate, statsRouter);
api.post('/webhooks/openwa-incoming', express.json({ limit: '2mb' }), handleIncomingWebhook);
api.use('/webhooks', authenticate, webhooksRouter);
api.use('/search', authenticate, searchRouter);

// Anything else under /api (infra, plugins, logs, OpenWA's own key manager, global search...)
// is intentionally not reachable by customers.
api.use((req, res) => res.status(404).json({ message: 'Not found.' }));
app.use('/api', api);

// Live events are not bridged in this version: refuse the socket cleanly instead of falling
// through to the single-page app.
// /socket.io handled by Socket.IO server attached to HTTP server below

// ---- Dashboard (static files, same origin as the API so session cookies just work) ------------
const indexFile = path.join(config.staticDir, 'index.html');
if (fs.existsSync(indexFile)) {
  app.use(
    express.static(config.staticDir, {
      index: false,
      maxAge: '1y',
      immutable: true,
      setHeaders(res, filePath) {
        // Hashed build assets are immutable; everything else (favicon, logo...) revalidates.
        if (!filePath.includes(`${path.sep}assets${path.sep}`)) res.setHeader('Cache-Control', 'no-cache');
      },
    }),
  );
  app.get('*', (req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(indexFile);
  });
} else {
  console.warn(`[static] ${indexFile} not found: serving the API only.`);
}

// ---- Errors ----------------------------------------------------------------------------------
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err?.type === 'entity.too.large') return res.status(413).json({ message: 'Request body too large.' });
  if (err?.type === 'entity.parse.failed') return res.status(400).json({ message: 'Invalid JSON.' });
  console.error('[error]', req.method, req.originalUrl.split('?')[0], err?.stack ?? err);
  if (!res.headersSent) res.status(500).json({ message: 'Something went wrong. Please try again.' });
});

// ---- Boot ------------------------------------------------------------------------------------
try {
  await migrate();
startAutoReplyWorker();
} catch (err) {
  console.error('[db] Could not connect or migrate:', err.message);
  process.exit(1);
}

const server = app.listen(config.port, '0.0.0.0', () => {
  console.log(`[whatsmefy] gateway v${config.version} listening on 0.0.0.0:${config.port}`);
  console.log(`[whatsmefy] OpenWA upstream: ${config.openwaUrl || '(not configured — standalone mode)'}`);
  console.log(`[whatsmefy] sessions per user: ${config.maxSessionsPerUser}, sign-ups ${config.allowSignup ? 'open' : 'closed'}`);
});
attachSocketBridge(server);

// Warn early (not fatal) if the OpenWA URL or master key is wrong.
if (config.openwaUrl) {
  fetch(`${config.openwaUrl}/api/health`, { signal: AbortSignal.timeout(5000) })
    .then(res => {
      if (!res.ok) console.warn(`[whatsmefy] OpenWA health check answered ${res.status}`);
    })
    .catch(err => console.warn(`[whatsmefy] Could not reach OpenWA at startup: ${err.message}`));
}

const shutdown = signal => {
  console.log(`[whatsmefy] ${signal} received, shutting down`);
  server.close(() => (pool ? pool.end().finally(() => process.exit(0)) : process.exit(0)));
  setTimeout(() => process.exit(1), 10_000).unref();
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
