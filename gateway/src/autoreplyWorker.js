import { randomUUID, createHash } from 'node:crypto';
import { config } from './config.js';
import { q } from './db.js';
import { processAutoSaverIncoming } from './autosaverWorker.js';
import { broadcastSessionEvent } from './socketBridge.js';

const WEBHOOK_SECRET = createHash('sha256')
  .update(`${config.openwaKey}:whatsmefy-autoreply`)
  .digest('hex')
  .slice(0, 32);

const TARGET_WEBHOOK_URL = `${(process.env.APP_URL || 'https://whatsmefy.abrocodes.name.ng').replace(/\/$/, '')}/api/webhooks/openwa-incoming`;

function renderSpintax(text) {
  let out = text;
  const re = /\{([^{}]+)\}/g;
  let guard = 0;
  while (re.test(out) && guard < 15) {
    out = out.replace(re, (_, choices) => {
      const parts = choices.split('|');
      return parts[Math.floor(Math.random() * parts.length)];
    });
    guard++;
  }
  return out;
}

function renderReply(template, vars) {
  const text = String(template || '').replace(/\{\{\s*([a-zA-Z0-9_-]+)\s*\}\}/g, (_, key) => {
    const val = vars[key] ?? vars[key.toLowerCase()];
    return val !== undefined && val !== null ? String(val) : '';
  });
  return renderSpintax(text).trim();
}

function matchesRule(rule, incomingText) {
  const text = String(incomingText || '').trim();
  if (!text) return false;
  const lower = text.toLowerCase();

  if (rule.match_type === 'fallback') return true;

  if (rule.match_type === 'regex') {
    try {
      return new RegExp(rule.keywords, 'i').test(text);
    } catch {
      return false;
    }
  }

  const phrases = String(rule.keywords || '')
    .split(/[\r\n,]+/)
    .map(p => p.trim().toLowerCase())
    .filter(Boolean);

  if (phrases.length === 0) return false;

  if (rule.match_type === 'exact') return phrases.includes(lower);
  if (rule.match_type === 'starts_with') return phrases.some(p => lower.startsWith(p));
  return phrases.some(p => lower.includes(p));
}

async function openwaFetch(path, init = {}) {
  return fetch(`${config.openwaUrl}/api${path}`, {
    ...init,
    headers: {
      'x-api-key': config.openwaKey,
      'content-type': 'application/json',
      accept: 'application/json',
      ...(init.headers || {}),
    },
    signal: AbortSignal.timeout(15_000),
  });
}

async function sendAutoReply(sessionId, chatId, rule, vars) {
  const rendered = renderReply(rule.reply_body, vars);
  const type = rule.reply_type || 'text';
  let endpoint = `/sessions/${encodeURIComponent(sessionId)}/messages/send-text`;
  let payload = { chatId, text: rendered, linkPreview: false };

  if (type !== 'text' && rule.media_url) {
    endpoint = `/sessions/${encodeURIComponent(sessionId)}/messages/send-${type}`;
    payload = { chatId, url: rule.media_url };
    if ((type === 'image' || type === 'video') && rendered) payload.caption = rendered;
    if (type === 'document' && rendered) payload.filename = rendered;
  }

  const res = await openwaFetch(endpoint, {
    method: 'POST',
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body?.message || `HTTP ${res.status}`);
  }
  return rendered || `[${type}]`;
}

// Deduplicate webhook deliveries by messageId
const seenMessages = new Map();
function isDuplicateMessage(msgId) {
  if (!msgId) return false;
  const now = Date.now();
  if (seenMessages.has(msgId)) return true;
  seenMessages.set(msgId, now);
  if (seenMessages.size > 2000) {
    for (const [k, ts] of seenMessages.entries()) {
      if (now - ts > 300_000) seenMessages.delete(k);
    }
  }
  return false;
}

// Resolve and cache contact display names for @lid / raw-ID chats
const profileCache = new Map();
async function resolveSenderProfile(sessionId, chatId, fallbackName, fallbackPhone) {
  const cleanFallback = String(fallbackName || '').trim();
  const isRawId = !cleanFallback || cleanFallback === fallbackPhone || /^\d{11,}$/.test(cleanFallback);
  if (!isRawId) return { name: cleanFallback, phone: fallbackPhone };

  const cacheKey = `${sessionId}:${chatId}`;
  const cached = profileCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < 600_000) return cached;

  try {
    const res = await openwaFetch(`/sessions/${encodeURIComponent(sessionId)}/chats?limit=50&offset=0`);
    if (res.ok) {
      const raw = await res.json().catch(() => []);
      const chats = Array.isArray(raw) ? raw : Array.isArray(raw?.data) ? raw.data : [];
      const match = chats.find(c => c?.id === chatId);
      if (match?.name && !/^\d{11,}$/.test(String(match.name).trim())) {
        const profile = {
          name: String(match.name).trim(),
          phone: match.phone || fallbackPhone,
          ts: Date.now(),
        };
        profileCache.set(cacheKey, profile);
        return profile;
      }
    }
  } catch {}

  return { name: cleanFallback || fallbackPhone, phone: fallbackPhone };
}

async function evaluateAndReply({ sessionId, chatId, incoming, senderName, phone }) {
  if (!sessionId || !chatId || !incoming) return;
  if (chatId === 'status@broadcast' || chatId.endsWith('@newsletter') || chatId.endsWith('@broadcast')) return;

  const sessRes = await q(`SELECT user_id FROM wm_sessions WHERE openwa_session_id = $1 LIMIT 1`, [sessionId]);
  const userId = sessRes.rows[0]?.user_id;
  if (!userId) return;

  const { rows: rules } = await q(
    `SELECT * FROM wm_autoreplies WHERE user_id = $1 AND is_active = true ORDER BY priority ASC, created_at ASC`,
    [userId],
  );
  if (rules.length === 0) return;

  const isGroup = chatId.endsWith('@g.us');
  const keywordRules = rules.filter(r => r.match_type !== 'fallback');
  const fallbackRules = rules.filter(r => r.match_type === 'fallback');

  const matched = [...keywordRules, ...fallbackRules].find(r => {
    const allowedSessions = Array.isArray(r.session_ids) ? r.session_ids : [];
    if (allowedSessions.length > 0 && !allowedSessions.includes(sessionId)) return false;
    if (r.target_scope === 'private' && isGroup) return false;
    if (r.target_scope === 'group' && !isGroup) return false;
    return matchesRule(r, incoming);
  });
  if (!matched) return;

  if (matched.cooldown_min > 0) {
    const cdRes = await q(
      `SELECT 1 FROM wm_autoreply_logs
       WHERE rule_id = $1 AND chat_id = $2 AND created_at > now() - ($3 * interval '1 minute')
       LIMIT 1`,
      [matched.id, chatId, matched.cooldown_min],
    );
    if (cdRes.rowCount) return;
  }

  try {
    const resolved = await resolveSenderProfile(sessionId, chatId, senderName, phone);
    const sentText = await sendAutoReply(sessionId, chatId, matched, {
      name: resolved.name,
      phone: resolved.phone,
    });
    await q(`UPDATE wm_autoreplies SET hit_count = hit_count + 1 WHERE id = $1`, [matched.id]);
    await q(
      `INSERT INTO wm_autoreply_logs (id, user_id, rule_id, rule_name, session_id, chat_id, sender_name, incoming_text, reply_sent)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        randomUUID(),
        userId,
        matched.id,
        matched.name,
        sessionId,
        chatId,
        String(resolved.name || phone).slice(0, 120),
        incoming.slice(0, 500),
        sentText.slice(0, 500),
      ],
    );
  } catch (err) {
    console.error('[autoreply] reply failed:', err.message);
  }
}

// Express handler for POST /api/webhooks/openwa-incoming
export async function handleIncomingWebhook(req, res) {
  if (req.headers['x-whatsmefy-hook'] !== WEBHOOK_SECRET) {
    return res.status(401).json({ ok: false });
  }
  res.status(200).json({ ok: true });

  const body = req.body || {};
  const event = String(body.event || body.type || '');
  if (event && event !== 'message.received') return;

  const data = body.data || body.payload || body.message || body;
  if (data.fromMe === true || data.isFromMe === true) return;

  const sessionId = String(body.sessionId || body.session || data.sessionId || '');
  const chatId = String(data.chatId || data.from || data.remoteJid || '');
  const msgId = String(data.id || data.messageId || data.key?.id || '');
  const incoming = String(
    data.body ?? data.text ?? data.caption ?? data.conversation ?? data.message?.conversation ?? '',
  ).trim();

  if (!sessionId || !chatId || !incoming) return;
  if (isDuplicateMessage(msgId)) return;
  broadcastSessionEvent(sessionId, 'message.received', { ...data, id: msgId, chatId, body: incoming, fromMe: false });

  const altJid = String(data.remoteJidAlt || data.key?.remoteJidAlt || data.sender?.id || '');
  const phone = String(data.senderPhone || data.phone || (altJid.endsWith('@c.us') || altJid.endsWith('@s.whatsapp.net') ? altJid.split('@')[0] : '') || (chatId.endsWith('@c.us') ? chatId.split('@')[0] : ''));
  const senderName = String(data.pushName || data.pushname || data.notifyName || data.senderName || data.sender?.pushName || data.sender?.name || data._data?.notifyName || "");

  void (async () => {
    const handledBySaver = await processAutoSaverIncoming({ sessionId, chatId, incoming, senderName, phone }).catch(() => false);
    if (!handledBySaver) {
      await evaluateAndReply({ sessionId, chatId, incoming, senderName, phone });
    }
  })();
}

// Ensure every WhatsMefy session has the instant message.received webhook registered
async function syncSessionWebhooks() {
  const { rows } = await q(`SELECT DISTINCT openwa_session_id FROM wm_sessions`);
  for (const { openwa_session_id: sessionId } of rows) {
    try {
      const listRes = await openwaFetch(`/sessions/${encodeURIComponent(sessionId)}/webhooks`);
      if (!listRes.ok) continue;
      const raw = await listRes.json().catch(() => []);
      const list = Array.isArray(raw) ? raw : Array.isArray(raw?.data) ? raw.data : [];
      const exists = list.some(w => w?.url === TARGET_WEBHOOK_URL);
      if (exists) continue;

      const createRes = await openwaFetch(`/sessions/${encodeURIComponent(sessionId)}/webhooks`, {
        method: 'POST',
        body: JSON.stringify({
          url: TARGET_WEBHOOK_URL,
          events: ['message.received'],
          headers: { 'X-Whatsmefy-Hook': WEBHOOK_SECRET },
          retryCount: 1,
        }),
      });
      if (createRes.ok) {
        console.log(`[autoreply] registered instant webhook for session ${sessionId}`);
      } else {
        console.error(`[autoreply] webhook register failed (${createRes.status}):`, await createRes.text());
      }
    } catch (err) {
      console.error('[autoreply] syncSessionWebhooks error:', err.message);
    }
  }
}

export function startAutoReplyWorker() {
  if (!config.openwaUrl) return;
  void syncSessionWebhooks();
  setInterval(() => void syncSessionWebhooks(), 30_000);
}
