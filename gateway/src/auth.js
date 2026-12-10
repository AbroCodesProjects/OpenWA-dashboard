import express from 'express';
import { randomBytes, randomUUID } from 'node:crypto';
import { config } from './config.js';
import { q } from './db.js';
import { burnPasswordCheck, createLimiter, hashPassword, newToken, sha256, verifyPassword } from './security.js';
import { roleCapabilities, resolveWorkspaceContext } from './workspaceContext.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

const loginByIp = createLimiter({ windowMs: 15 * 60_000, max: 25 });
const loginByEmail = createLimiter({ windowMs: 15 * 60_000, max: 8 });
const signupByIp = createLimiter({ windowMs: 60 * 60_000, max: 10 });

// ---------------------------------------------------------------------------------------------
// Engine type (shown in the dashboard). Best effort and cached: never blocks login.
// ---------------------------------------------------------------------------------------------
const engine = { value: undefined, at: 0 };
async function getEngineType() {
  if (!config.openwaUrl) return undefined;
  if (Date.now() - engine.at < 5 * 60_000) return engine.value;
  engine.at = Date.now();
  try {
    const res = await fetch(`${config.openwaUrl}/api/auth/session`, {
      headers: { 'x-api-key': config.openwaKey },
      signal: AbortSignal.timeout(4000),
    });
    if (res.ok) {
      const body = await res.json();
      if (typeof body.engineType === 'string') engine.value = body.engineType;
    }
  } catch {
    // OpenWA unreachable or a different response shape: the dashboard works without it.
  }
  return engine.value;
}

export async function sessionMeta(actorUser, requestedOrgId = null, precomputedCtx = null) {
  const ctx = precomputedCtx ?? (await resolveWorkspaceContext(actorUser, requestedOrgId));
  const caps = roleCapabilities(ctx.org.role);
  return {
    valid: true,
    role: caps.dashboardRole,
    scoped: false,
    apiKeyId: actorUser.id,
    engineType: await getEngineType(),
    deniedPermissions: caps.deniedPermissions,
    user: { id: actorUser.id, email: actorUser.email, name: actorUser.name },
    workspace: {
      orgId: ctx.org.id,
      orgName: ctx.org.name,
      orgRole: ctx.org.role,
      isPersonal: ctx.org.isPersonal,
      memberId: ctx.org.memberId,
      displayName: ctx.org.displayName,
      greetingTemplate: ctx.org.greetingTemplate,
      ownerUserId: ctx.org.ownerUserId,
    },
    organizations: ctx.organizations,
    pendingInvites: ctx.pendingInvites,
    pendingInvitesCount: ctx.pendingInvites.length,
  };
}

// ---------------------------------------------------------------------------------------------
// Cookies and browser sessions
// ---------------------------------------------------------------------------------------------
export function readCookie(req, name) {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    if (part.slice(0, index).trim() === name) return decodeURIComponent(part.slice(index + 1).trim());
  }
  return null;
}

export function readBearerToken(req) {
  const auth = req.headers.authorization;
  if (typeof auth !== 'string') return null;
  const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
  return m ? m[1].trim() : null;
}

function setSessionCookie(req, res, token, maxAgeSeconds) {
  const proto = String(req.get('x-forwarded-proto') || '').split(',')[0].trim().toLowerCase();
  const origin = String(req.get('origin') || req.get('referer') || '');
  const isHttps = req.secure || proto === 'https' || origin.startsWith('https://');
  const sameSite = isHttps ? 'SameSite=None' : 'SameSite=Lax';
  const parts = [`${config.cookieName}=${token}`, 'Path=/', 'HttpOnly', sameSite, `Max-Age=${maxAgeSeconds}`];
  if (isHttps) parts.push('Secure', 'Partitioned');
  res.append('Set-Cookie', parts.join('; '));
}

async function startBrowserSession(req, res, userId) {
  const token = newToken();
  const maxAge = config.sessionTtlDays * 24 * 60 * 60;
  await q(
    `INSERT INTO wm_browser_sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + ($3 || ' seconds')::interval)`,
    [sha256(token), userId, String(maxAge)],
  );
  setSessionCookie(req, res, token, maxAge);
  return token;
}

const toUser = row => ({ id: row.id, email: row.email, name: row.name, prefix: row.name_prefix });

/**
 * Authenticates a request by WhatsMefy API key (X-API-Key: wm_...) or by the browser session
 * cookie/token. Sets req.actor (signed-in human user), req.org (active organization & role), and
 * req.user (workspace owner so sessions/OpenWA stay isolated per organization).
 */
export async function authenticate(req, res, next) {
  try {
    const requestedOrgHeader = req.get('x-workspace-org-id');
    const apiKey = req.get('x-api-key');
    if (apiKey) {
      if (!apiKey.startsWith('wm_')) return unauthorized(res);
      const { rows } = await q(
        `SELECT u.id, u.email, u.name, u.name_prefix, k.id AS key_id
           FROM wm_api_keys k JOIN wm_users u ON u.id = k.user_id
          WHERE k.key_hash = $1 AND k.revoked_at IS NULL`,
        [sha256(apiKey)],
      );
      if (!rows[0]) return unauthorized(res);
      const actor = toUser(rows[0]);
      const ctx = await resolveWorkspaceContext(actor, requestedOrgHeader || null);
      req.actor = actor;
      req.user = ctx.workspaceOwner;
      req.org = ctx.org;
      req.workspaceCtx = ctx;
      req.auth = { via: 'key', keyId: rows[0].key_id };
      q(`UPDATE wm_api_keys SET last_used_at = now() WHERE id = $1`, [rows[0].key_id]).catch(() => {});
      return next();
    }

    const token = readCookie(req, config.cookieName) || readBearerToken(req);
    if (!token) return unauthorized(res);
    const { rows } = await q(
      `SELECT u.id, u.email, u.name, u.name_prefix, s.active_org_id
         FROM wm_browser_sessions s JOIN wm_users u ON u.id = s.user_id
        WHERE s.token_hash = $1 AND s.expires_at > now()`,
      [sha256(token)],
    );
    if (!rows[0]) return unauthorized(res);
    if (!SAFE_METHODS.has(req.method) && !req.get('x-requested-with')) {
      return res.status(403).json({ message: 'Missing required header.' });
    }
    const actor = toUser(rows[0]);
    const ctx = await resolveWorkspaceContext(actor, requestedOrgHeader || rows[0].active_org_id || null);
    req.actor = actor;
    req.user = ctx.workspaceOwner;
    req.org = ctx.org;
    req.workspaceCtx = ctx;
    req.auth = { via: 'cookie', tokenHash: sha256(token) };
    next();
  } catch (err) {
    next(err);
  }
}

function unauthorized(res) {
  return res.status(401).json({ message: 'Please sign in to continue.' });
}

const tooMany = res => res.status(429).json({ message: 'Too many attempts. Please wait a few minutes and try again.' });

// ---------------------------------------------------------------------------------------------
// Routes: /api/auth/*
// ---------------------------------------------------------------------------------------------
export const authRouter = express.Router();
const json = express.json({ limit: '10kb' });

function requireXhrHeader(req, res, next) {
  if (!req.get('x-requested-with')) return res.status(403).json({ message: 'Missing required header.' });
  next();
}

authRouter.post('/signup', requireXhrHeader, json, async (req, res, next) => {
  try {
    if (!config.allowSignup) return res.status(403).json({ message: 'Sign-ups are currently closed.' });
    if (!signupByIp.hit(req.ip)) return tooMany(res);

    const body = req.body ?? {};
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';

    if (name.length < 1 || name.length > 80) return res.status(400).json({ message: 'Please enter your name.' });
    if (!EMAIL_RE.test(email) || email.length > 254) {
      return res.status(400).json({ message: 'Please enter a valid email address.' });
    }
    if (password.length < 8) return res.status(400).json({ message: 'Password must be at least 8 characters.' });
    if (password.length > 200) return res.status(400).json({ message: 'Password is too long.' });

    const id = randomUUID();
    const passwordHash = await hashPassword(password);

    // Each user gets a short unique prefix that namespaces their WhatsApp session names inside
    // OpenWA, so two customers can both call a session "main" without colliding.
    let created = false;
    let assignedPrefix = '';
    for (let attempt = 0; attempt < 5 && !created; attempt += 1) {
      const prefix = `u${randomBytes(3).toString('hex')}-`;
      try {
        await q(`INSERT INTO wm_users (id, email, name, password_hash, name_prefix) VALUES ($1, $2, $3, $4, $5)`, [
          id,
          email,
          name,
          passwordHash,
          prefix,
        ]);
        assignedPrefix = prefix;
        created = true;
      } catch (err) {
        if (err.code !== '23505') throw err;
        if (err.constraint === 'wm_users_email_idx') {
          return res.status(409).json({ message: 'An account with this email already exists. Try signing in.' });
        }
        // Prefix collision: loop and try another.
      }
    }
    if (!created) return res.status(500).json({ message: 'Could not create the account. Please try again.' });

    const sessionToken = await startBrowserSession(req, res, id);
    const meta = await sessionMeta({ id, email, name, prefix: assignedPrefix });
    res.status(201).json({ ...meta, sessionToken });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/login', requireXhrHeader, json, async (req, res, next) => {
  try {
    const body = req.body ?? {};
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!email || !password || password.length > 200) {
      return res.status(400).json({ message: 'Enter your email and password.' });
    }
    if (!loginByIp.hit(req.ip) || !loginByEmail.hit(email)) return tooMany(res);

    const { rows } = await q(
      `SELECT id, email, name, name_prefix, password_hash FROM wm_users WHERE lower(email) = $1`,
      [email],
    );
    const user = rows[0];
    const ok = user ? await verifyPassword(password, user.password_hash) : (await burnPasswordCheck(password), false);
    if (!ok) return res.status(401).json({ message: 'Incorrect email or password.' });

    loginByEmail.reset(email);
    const sessionToken = await startBrowserSession(req, res, user.id);
    res.json({ ...(await sessionMeta(toUser(user))), sessionToken });
  } catch (err) {
    next(err);
  }
});

// The dashboard's original "exchange an API key for a cookie" call. WhatsMefy users sign in with
// email and password instead.
authRouter.post('/session', (req, res) => {
  res.status(400).json({ message: 'Sign in with your email and password.' });
});

authRouter.get('/session', authenticate, async (req, res, next) => {
  try {
    res.json(await sessionMeta(req.actor, req.org?.id, req.workspaceCtx));
  } catch (err) {
    next(err);
  }
});

authRouter.delete('/session', async (req, res, next) => {
  try {
    const token = readCookie(req, config.cookieName) || readBearerToken(req);
    if (token) {
      if (!req.get('x-requested-with')) return res.status(403).json({ message: 'Missing required header.' });
      await q(`DELETE FROM wm_browser_sessions WHERE token_hash = $1`, [sha256(token)]);
    }
    setSessionCookie(req, res, '', 0);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});
