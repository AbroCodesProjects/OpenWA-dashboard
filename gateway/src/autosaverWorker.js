import { randomUUID } from 'node:crypto';
import { config } from './config.js';
import { q } from './db.js';

function normalizePhone(raw) {
  const digits = String(raw || '').replace(/[^\d]/g, '');
  if (digits.length < 7 || digits.length > 16) return '';
  return digits;
}

function renderSpintax(text) {
  let out = String(text || '');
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

function isPhoneLike(val, phone) {
  const s = String(val || "").trim();
  if (!s) return true;
  const digits = s.replace(/[^\d]/g, "");
  if (digits.length >= 7 && digits === String(phone || "").replace(/[^\d]/g, "")) return true;
  return /^[+\d\s()-]{7,}$/.test(s);
}

export function formatSavedContactName(cfg, { waName, phone, counter }) {
  const cleanWaName = String(waName || '').trim();
  const baseName =
    cleanWaName && !isPhoneLike(cleanWaName, phone)
      ? cleanWaName
      : String(cfg.default_name || 'Customer').trim() || 'Customer';

  const pad = Math.max(0, Math.min(6, Number(cfg.counter_pad) || 0));
  const counterStr = pad > 0 ? String(counter).padStart(pad, '0') : String(counter);

  const vars = {
    prefix: String(cfg.prefix || '').trim(),
    suffix: String(cfg.suffix || '').trim(),
    counter: counterStr,
    name: baseName,
    phone: String(phone || ''),
  };

  const rendered = String(cfg.name_template || '{{prefix}}{{counter}} {{name}}').replace(
    /\{\{\s*([a-zA-Z0-9_-]+)\s*\}\}/g,
    (_, k) => vars[k.toLowerCase()] ?? '',
  );

  return rendered.replace(/\s{2,}/g, ' ').trim().slice(0, 80) || `${vars.prefix}${counterStr}`;
}

function renderMessage(template, vars) {
  const text = String(template || '').replace(/\{\{\s*([a-zA-Z0-9_-]+)\s*\}\}/g, (_, key) => {
    const val = vars[key] ?? vars[key.toLowerCase()];
    return val !== undefined && val !== null ? String(val) : '';
  });
  return renderSpintax(text).trim();
}

function matchesTrigger(keywordsStr, matchType, incomingText) {
  const text = String(incomingText || '').trim();
  if (!text) return false;
  const lower = text.toLowerCase();

  if (matchType === 'regex') {
    try {
      return new RegExp(keywordsStr, 'i').test(text);
    } catch {
      return false;
    }
  }

  const phrases = String(keywordsStr || '')
    .split(/[\r\n,]+/)
    .map(p => p.trim().toLowerCase())
    .filter(Boolean);

  if (phrases.length === 0) return false;
  if (matchType === 'exact') return phrases.includes(lower);
  if (matchType === 'starts_with') return phrases.some(p => lower.startsWith(p));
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

// Resolve real dialable phone number and WhatsApp name even when incoming JID is @lid
async function resolveContactIdentity(sessionId, chatId, fallbackName, fallbackPhone) {
  let phone = chatId.endsWith('@c.us') ? normalizePhone(chatId.split('@')[0]) : normalizePhone(fallbackPhone);
  let name = String(fallbackName || '').trim();
  if (isPhoneLike(name, phone)) {
    if (!phone) phone = normalizePhone(name);
    name = '';
  }

  try {
    const [chatsRes, contactsRes] = await Promise.all([
      openwaFetch(`/sessions/${encodeURIComponent(sessionId)}/chats?limit=80&offset=0`).catch(() => null),
      openwaFetch(`/sessions/${encodeURIComponent(sessionId)}/contacts?limit=500&offset=0`).catch(() => null),
    ]);

    if (chatsRes?.ok) {
      const raw = await chatsRes.json().catch(() => []);
      const chats = Array.isArray(raw) ? raw : Array.isArray(raw?.data) ? raw.data : [];
      const match = chats.find(c => c?.id === chatId);
      if (match) {
        if (!phone && match.phone) phone = normalizePhone(match.phone);
        const chatName = String(match.name || '').trim();
        if (!phone && isPhoneLike(chatName, '')) phone = normalizePhone(chatName);
        if (!name && chatName && !isPhoneLike(chatName, phone)) name = chatName;
      }
    }

    if (contactsRes?.ok) {
      const raw = await contactsRes.json().catch(() => []);
      const list = Array.isArray(raw) ? raw : Array.isArray(raw?.data) ? raw.data : [];
      const hit = phone
        ? list.find(c => normalizePhone(c?.number || c?.id?.split('@')[0]) === phone)
        : name
          ? list.find(c => String(c?.name || c?.pushName || c?.pushname || '').trim() === name)
          : null;
      if (hit) {
        if (!phone) phone = normalizePhone(hit.number || hit.id?.split('@')[0]);
        const cand = String(hit.pushName || hit.pushname || hit.name || '').trim();
        if (!name && !isPhoneLike(cand, phone)) name = cand;
      }
    }

    // Direct single-contact lookup on OpenWA if pushName is still empty
    if (phone && !name) {
      const singleRes = await openwaFetch(`/sessions/${encodeURIComponent(sessionId)}/contacts/${encodeURIComponent(phone + '@c.us')}`).catch(() => null);
      if (singleRes?.ok) {
        const info = await singleRes.json().catch(() => ({}));
        const cand = String(info?.pushName || info?.pushname || info?.verifiedName || info?.name || '').trim();
        if (!isPhoneLike(cand, phone)) name = cand;
      }
    }
  } catch {}

  return { phone, name };
}

export async function saveContactToWhatsApp(sessionId, phone, fullName) {
  const cleanPhone = normalizePhone(phone);
  if (!cleanPhone) return { ok: false, error: 'Invalid phone number' };

  const jid = `${cleanPhone}@c.us`;
  const res = await openwaFetch(`/sessions/${encodeURIComponent(sessionId)}/contacts/${encodeURIComponent(jid)}`, {
    method: 'PUT',
    body: JSON.stringify({ firstName: fullName }),
  });

  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    return { ok: false, error: body?.message || `HTTP ${res.status}` };
  }
  return { ok: true, error: '' };
}

async function sendBusinessVCard(sessionId, chatId, vcardName, vcardPhone) {
  const cleanPhone = normalizePhone(vcardPhone);
  if (!cleanPhone || !vcardName) return;

  // Try OpenWA contact card endpoint first, fallback to formatted text card
  const res = await openwaFetch(`/sessions/${encodeURIComponent(sessionId)}/messages/send-contact`, {
    method: 'POST',
    body: JSON.stringify({
      chatId,
      contactId: `${cleanPhone}@c.us`,
      name: vcardName,
    }),
  }).catch(() => null);

  if (!res || !res.ok) {
    await openwaFetch(`/sessions/${encodeURIComponent(sessionId)}/messages/send-text`, {
      method: 'POST',
      body: JSON.stringify({
        chatId,
        text: `📇 *${vcardName}*\n📞 +${cleanPhone}`,
        linkPreview: false,
      }),
    }).catch(() => {});
  }
}

export async function processAutoSaverIncoming({ sessionId, chatId, incoming, senderName, phone }) {
  if (!sessionId || !chatId || !incoming) return false;
  if (chatId.endsWith('@g.us') || chatId === 'status@broadcast' || chatId.endsWith('@newsletter') || chatId.endsWith('@broadcast')) {
    return false;
  }

  const sessRes = await q(`SELECT user_id FROM wm_sessions WHERE openwa_session_id = $1 LIMIT 1`, [sessionId]);
  const userId = sessRes.rows[0]?.user_id;
  if (!userId) return false;

  const cfgRes = await q(`SELECT * FROM wm_autosaver_configs WHERE user_id = $1 AND is_active = true LIMIT 1`, [userId]);
  const cfg = cfgRes.rows[0];
  if (!cfg) return false;

  const allowedSessions = Array.isArray(cfg.session_ids) ? cfg.session_ids : [];
  if (allowedSessions.length > 0 && !allowedSessions.includes(sessionId)) return false;

  const resolved = await resolveContactIdentity(sessionId, chatId, senderName, phone);
  if (!resolved.phone) return false;

  // Check if this contact was already captured previously
  const existingLeadRes = await q(
    `SELECT * FROM wm_autosaver_leads WHERE user_id = $1 AND phone = $2 LIMIT 1`,
    [userId, resolved.phone],
  );
  const existingLead = existingLeadRes.rows[0];

  // 1. Existing lead -> check follow-up trigger responses
  if (existingLead) {
    const rules = Array.isArray(cfg.follow_up_rules) ? cfg.follow_up_rules : [];
    const hit = rules.find(r => r && r.keywords && matchesTrigger(r.keywords, r.match_type || 'contains', incoming));
    if (!hit) return false;

    const replyText = renderMessage(hit.reply_body, {
      name: existingLead.wa_name || cfg.default_name || 'Friend',
      saved_name: existingLead.saved_name,
      prefix: cfg.prefix,
      suffix: cfg.suffix,
      counter: existingLead.counter_num,
      phone: resolved.phone,
    });

    if (replyText) {
      await openwaFetch(`/sessions/${encodeURIComponent(sessionId)}/messages/send-text`, {
        method: 'POST',
        body: JSON.stringify({ chatId, text: replyText, linkPreview: false }),
      }).catch(err => console.error('[autosaver] follow-up send error:', err.message));
    }

    if (hit.tag_custom1) {
      await q(`UPDATE wm_autosaver_leads SET tag = $1 WHERE id = $2`, [String(hit.tag_custom1).slice(0, 120), existingLead.id]);
      if (cfg.target_list_id) {
        await q(
          `UPDATE wm_contacts SET custom1 = $1 WHERE user_id = $2 AND list_id = $3 AND phone = $4`,
          [String(hit.tag_custom1).slice(0, 200), userId, cfg.target_list_id, resolved.phone],
        );
      }
    }
    return true;
  }

  // 2. New lead -> check if trigger_mode requires specific start keywords
  if (cfg.trigger_mode === 'keyword') {
    if (!matchesTrigger(cfg.start_keywords, 'contains', incoming)) return false;
  }

  // Atomically claim next counter number
  const counterRes = await q(
    `UPDATE wm_autosaver_configs
     SET counter_next = counter_next + 1, saved_count = saved_count + 1, updated_at = now()
     WHERE user_id = $1
     RETURNING counter_next - 1 AS allocated_counter`,
    [userId],
  );
  const counterNum = counterRes.rows[0]?.allocated_counter || cfg.counter_next || 1;
  const savedName = formatSavedContactName(cfg, {
    waName: resolved.name,
    phone: resolved.phone,
    counter: counterNum,
  });

  // Push straight to WhatsApp phonebook via PUT /contacts/{phone}@c.us
  const waResult = await saveContactToWhatsApp(sessionId, resolved.phone, savedName);

  // Record in wm_autosaver_leads
  await q(
    `INSERT INTO wm_autosaver_leads (id, user_id, session_id, chat_id, phone, wa_name, saved_name, counter_num, wa_synced, sync_error)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     ON CONFLICT (user_id, phone) DO NOTHING`,
    [
      randomUUID(),
      userId,
      sessionId,
      chatId,
      resolved.phone,
      resolved.name.slice(0, 120),
      savedName,
      counterNum,
      waResult.ok,
      waResult.error.slice(0, 240),
    ],
  );

  // Also upsert into target WhatsMefy Contact List if configured
  if (cfg.target_list_id) {
    await q(
      `INSERT INTO wm_contacts (id, user_id, list_id, phone, name, custom1, custom2)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (list_id, phone) DO UPDATE SET
         name = EXCLUDED.name,
         custom1 = COALESCE(NULLIF(EXCLUDED.custom1, ''), wm_contacts.custom1)`,
      [
        randomUUID(),
        userId,
        cfg.target_list_id,
        resolved.phone,
        savedName,
        'Auto-Saved',
        resolved.name.slice(0, 200),
      ],
    ).catch(() => {});
  }

  // Send Start Message if configured
  const startMsg = renderMessage(cfg.start_message, {
    name: resolved.name || cfg.default_name || 'Friend',
    saved_name: savedName,
    prefix: cfg.prefix,
    suffix: cfg.suffix,
    counter: counterNum,
    phone: resolved.phone,
  });

  if (startMsg) {
    await openwaFetch(`/sessions/${encodeURIComponent(sessionId)}/messages/send-text`, {
      method: 'POST',
      body: JSON.stringify({ chatId, text: startMsg, linkPreview: false }),
    }).catch(err => console.error('[autosaver] start message error:', err.message));
  }

  // Send Business vCard if enabled
  if (cfg.send_vcard && cfg.vcard_phone) {
    await sendBusinessVCard(sessionId, chatId, cfg.vcard_name || cfg.prefix || 'Business Contact', cfg.vcard_phone);
  }

  return true;
}
