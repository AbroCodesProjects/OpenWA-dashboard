import pg from 'pg';
import { config } from './config.js';

let pool = null;
let useMock = !config.databaseUrl;

if (!useMock) {
  try {
    pool = new pg.Pool({
      connectionString: config.databaseUrl,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
      ssl: config.databaseSsl ? { rejectUnauthorized: config.databaseSslVerify } : undefined,
    });
    pool.on('error', err => {
      // An idle client dropping (server restart, network blip) must not crash the process.
      console.error('[db] idle client error:', err.message);
    });
  } catch (err) {
    console.warn('[AI Studio] Database pool init failed — using in-memory mock:', err.message);
    pool = null;
    useMock = true;
  }
}

export { pool };

// ---------------------------------------------------------------------------------------------
// In-memory mock fallback (used when DATABASE_URL is absent or PostgreSQL is unreachable)
// ---------------------------------------------------------------------------------------------
const mem = {
  users: new Map(),
  browserSessions: new Map(),
  apiKeys: new Map(),
  sessions: new Map(),
  autoreplies: new Map(),
  autoreplyLogs: [],
  contactLists: new Map(),
  contacts: new Map(),
  autosaverConfigs: new Map(),
  autosaverLeads: new Map(),
  organizations: new Map(),
  orgMembers: new Map(),
  chatAssignments: new Map(),
  chatNotes: new Map(),
};

export const isMockDb = () => useMock || !pool;
export const getMemStore = () => mem;

function defaultAutosaverConfig(userId) {
  return {
    user_id: userId,
    is_active: false,
    session_ids: [],
    target_list_id: null,
    name_template: '{{prefix}}{{counter}} {{name}}',
    prefix: 'AB',
    suffix: '',
    default_name: 'Customer',
    counter_next: 1,
    counter_pad: 0,
    trigger_mode: 'all',
    start_keywords: 'hi, hello, save, menu',
    start_message:
      '{Hi|Hello} {{name}}! Your number has been saved as *{{saved_name}}*. Please save our contact back so you never miss our updates!',
    send_vcard: false,
    vcard_name: '',
    vcard_phone: '',
    follow_up_rules: [],
    saved_count: 0,
    updated_at: new Date().toISOString(),
  };
}

function pgUniqueError(constraint) {
  const err = new Error('duplicate key value violates unique constraint');
  err.code = '23505';
  err.constraint = constraint;
  return err;
}

async function mockQuery(text, params = []) {
  const sql = text.replace(/\s+/g, ' ').trim();

  // ---- wm_users ----
  if (sql.startsWith('INSERT INTO wm_users')) {
    const [id, email, name, password_hash, name_prefix] = params;
    const lowerEmail = String(email).toLowerCase();
    for (const u of mem.users.values()) {
      if (u.email.toLowerCase() === lowerEmail) throw pgUniqueError('wm_users_email_idx');
      if (u.name_prefix === name_prefix) throw pgUniqueError('wm_users_prefix_idx');
    }
    const row = { id, email, name, password_hash, name_prefix, created_at: new Date().toISOString() };
    mem.users.set(id, row);
    return { rows: [row], rowCount: 1 };
  }

  if (sql.includes('FROM wm_users WHERE lower(email) = $1')) {
    const target = String(params[0] ?? '').toLowerCase();
    const hit = [...mem.users.values()].find(u => u.email.toLowerCase() === target);
    return { rows: hit ? [{ ...hit }] : [], rowCount: hit ? 1 : 0 };
  }

  // ---- wm_browser_sessions ----
  if (sql.startsWith('INSERT INTO wm_browser_sessions')) {
    const [token_hash, user_id, seconds] = params;
    const ttlMs = (Number(seconds) || 86400) * 1000;
    const row = {
      token_hash,
      user_id,
      active_org_id: null,
      created_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + ttlMs).toISOString(),
    };
    mem.browserSessions.set(token_hash, row);
    return { rows: [row], rowCount: 1 };
  }

  if (sql.startsWith('UPDATE wm_browser_sessions SET active_org_id = $1 WHERE token_hash = $2')) {
    const sess = mem.browserSessions.get(params[1]);
    if (!sess) return { rows: [], rowCount: 0 };
    sess.active_org_id = params[0] ?? null;
    return { rows: [], rowCount: 1 };
  }

  if (sql.includes('FROM wm_browser_sessions s JOIN wm_users u')) {
    const [token_hash] = params;
    const sess = mem.browserSessions.get(token_hash);
    if (!sess || new Date(sess.expires_at).getTime() <= Date.now()) {
      return { rows: [], rowCount: 0 };
    }
    const u = mem.users.get(sess.user_id);
    if (!u) return { rows: [], rowCount: 0 };
    return {
      rows: [
        {
          id: u.id,
          email: u.email,
          name: u.name,
          name_prefix: u.name_prefix,
          active_org_id: sess.active_org_id ?? null,
        },
      ],
      rowCount: 1,
    };
  }

  if (sql.startsWith('DELETE FROM wm_browser_sessions WHERE token_hash = $1')) {
    const existed = mem.browserSessions.delete(params[0]);
    return { rows: [], rowCount: existed ? 1 : 0 };
  }

  // ---- wm_api_keys ----
  if (sql.includes('FROM wm_api_keys k JOIN wm_users u')) {
    const [key_hash] = params;
    const key = [...mem.apiKeys.values()].find(k => k.key_hash === key_hash && k.revoked_at === null);
    if (!key) return { rows: [], rowCount: 0 };
    const u = mem.users.get(key.user_id);
    if (!u) return { rows: [], rowCount: 0 };
    return {
      rows: [{ id: u.id, email: u.email, name: u.name, name_prefix: u.name_prefix, key_id: key.id }],
      rowCount: 1,
    };
  }

  if (sql.startsWith('UPDATE wm_api_keys SET last_used_at = now()')) {
    const k = mem.apiKeys.get(params[0]);
    if (k) k.last_used_at = new Date().toISOString();
    return { rows: [], rowCount: k ? 1 : 0 };
  }

  if (sql.includes('FROM wm_api_keys WHERE user_id = $1 ORDER BY created_at DESC')) {
    const rows = [...mem.apiKeys.values()]
      .filter(k => k.user_id === params[0])
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .map(k => ({
        id: k.id,
        name: k.name,
        key_prefix: k.key_prefix,
        created_at: k.created_at,
        last_used_at: k.last_used_at,
        revoked_at: k.revoked_at,
      }));
    return { rows, rowCount: rows.length };
  }

  if (sql.includes('FROM wm_api_keys WHERE user_id = $1 AND revoked_at IS NULL')) {
    const count = [...mem.apiKeys.values()].filter(k => k.user_id === params[0] && k.revoked_at === null).length;
    return { rows: [{ count }], rowCount: 1 };
  }

  if (sql.startsWith('INSERT INTO wm_api_keys')) {
    const [id, user_id, name, key_prefix, key_hash] = params;
    const row = {
      id,
      user_id,
      name,
      key_prefix,
      key_hash,
      created_at: new Date().toISOString(),
      last_used_at: null,
      revoked_at: null,
    };
    mem.apiKeys.set(id, row);
    return { rows: [{ ...row }], rowCount: 1 };
  }

  if (sql.startsWith('UPDATE wm_api_keys SET revoked_at = now()')) {
    const [id, userId] = params;
    const k = mem.apiKeys.get(id);
    if (!k || k.user_id !== userId || k.revoked_at !== null) return { rows: [], rowCount: 0 };
    k.revoked_at = new Date().toISOString();
    return { rows: [], rowCount: 1 };
  }

  // ---- wm_sessions ----
  if (sql.includes('SELECT count(*)::int AS count FROM wm_sessions WHERE user_id = $1')) {
    const count = [...mem.sessions.values()].filter(s => s.user_id === params[0]).length;
    return { rows: [{ count }], rowCount: 1 };
  }

  if (sql.includes('SELECT 1 FROM wm_sessions WHERE openwa_session_id = $1 AND user_id = $2')) {
    const s = mem.sessions.get(params[0]);
    const ok = s && s.user_id === params[1];
    return { rows: ok ? [{ '?column?': 1 }] : [], rowCount: ok ? 1 : 0 };
  }

  if (sql.includes('SELECT 1 FROM wm_sessions WHERE user_id = $1 AND openwa_session_id = $2')) {
    const s = mem.sessions.get(params[1]);
    const ok = s && s.user_id === params[0];
    return { rows: ok ? [{ '?column?': 1 }] : [], rowCount: ok ? 1 : 0 };
  }

  if (sql.includes('SELECT DISTINCT openwa_session_id FROM wm_sessions')) {
    const rows = [...mem.sessions.values()].map(s => ({ openwa_session_id: s.openwa_session_id }));
    return { rows, rowCount: rows.length };
  }

  if (sql.includes('SELECT openwa_session_id FROM wm_sessions WHERE user_id = $1 AND openwa_session_id = $2')) {
    const s = mem.sessions.get(params[1]);
    const rows = s && s.user_id === params[0] ? [{ openwa_session_id: s.openwa_session_id }] : [];
    return { rows, rowCount: rows.length };
  }

  if (sql.includes('SELECT openwa_session_id FROM wm_sessions WHERE user_id = $1')) {
    const desc = sql.includes('ORDER BY created_at DESC');
    const rows = [...mem.sessions.values()]
      .filter(s => s.user_id === params[0])
      .sort((a, b) => (desc ? b.created_at.localeCompare(a.created_at) : a.created_at.localeCompare(b.created_at)))
      .map(s => ({ openwa_session_id: s.openwa_session_id }));
    return { rows, rowCount: rows.length };
  }

  if (sql.includes('SELECT user_id FROM wm_sessions WHERE openwa_session_id = $1')) {
    const s = mem.sessions.get(params[0]);
    return { rows: s ? [{ user_id: s.user_id }] : [], rowCount: s ? 1 : 0 };
  }

  if (sql.startsWith('INSERT INTO wm_sessions')) {
    const [openwa_session_id, user_id] = params;
    if (!mem.sessions.has(openwa_session_id)) {
      mem.sessions.set(openwa_session_id, {
        openwa_session_id,
        user_id,
        created_at: new Date().toISOString(),
      });
    }
    return { rows: [], rowCount: 1 };
  }

  if (sql.startsWith('DELETE FROM wm_sessions WHERE openwa_session_id = $1 AND user_id = $2')) {
    const s = mem.sessions.get(params[0]);
    if (s && s.user_id === params[1]) {
      mem.sessions.delete(params[0]);
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  }

  if (sql.startsWith('DELETE FROM wm_sessions WHERE openwa_session_id = $1')) {
    const existed = mem.sessions.delete(params[0]);
    return { rows: [], rowCount: existed ? 1 : 0 };
  }

  // ---- wm_autoreplies & wm_autoreply_logs ----
  if (sql.includes('FROM wm_autoreplies WHERE user_id = $1 AND is_active = true')) {
    const rows = [...mem.autoreplies.values()]
      .filter(r => r.user_id === params[0] && r.is_active)
      .sort((a, b) => a.priority - b.priority || a.created_at.localeCompare(b.created_at));
    return { rows, rowCount: rows.length };
  }

  if (sql.includes('FROM wm_autoreplies WHERE user_id = $1')) {
    const rows = [...mem.autoreplies.values()]
      .filter(r => r.user_id === params[0])
      .sort((a, b) => a.priority - b.priority || b.created_at.localeCompare(a.created_at));
    return { rows, rowCount: rows.length };
  }

  if (sql.startsWith('INSERT INTO wm_autoreplies')) {
    const [id, user_id, name, sessionIdsJson, match_type, keywords, reply_type, reply_body, media_url, target_scope, cooldown_min, priority] = params;
    const row = {
      id,
      user_id,
      name,
      session_ids: typeof sessionIdsJson === 'string' ? JSON.parse(sessionIdsJson) : sessionIdsJson ?? [],
      match_type,
      keywords,
      reply_type,
      reply_body,
      media_url,
      target_scope,
      cooldown_min,
      priority,
      is_active: true,
      hit_count: 0,
      created_at: new Date().toISOString(),
    };
    mem.autoreplies.set(id, row);
    return { rows: [row], rowCount: 1 };
  }

  if (sql.startsWith('UPDATE wm_autoreplies SET is_active = NOT is_active')) {
    const r = mem.autoreplies.get(params[0]);
    if (!r || r.user_id !== params[1]) return { rows: [], rowCount: 0 };
    r.is_active = !r.is_active;
    return { rows: [{ id: r.id, is_active: r.is_active }], rowCount: 1 };
  }

  if (sql.startsWith('UPDATE wm_autoreplies SET hit_count = hit_count + 1')) {
    const r = mem.autoreplies.get(params[0]);
    if (r) r.hit_count += 1;
    return { rows: [], rowCount: r ? 1 : 0 };
  }

  if (sql.startsWith('DELETE FROM wm_autoreplies WHERE id = $1 AND user_id = $2')) {
    const r = mem.autoreplies.get(params[0]);
    if (r && r.user_id === params[1]) {
      mem.autoreplies.delete(params[0]);
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  }

  if (sql.includes('FROM wm_autoreply_logs WHERE user_id = $1')) {
    const rows = mem.autoreplyLogs
      .filter(l => l.user_id === params[0])
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .slice(0, 50);
    return { rows, rowCount: rows.length };
  }

  if (sql.includes('FROM wm_autoreply_logs WHERE rule_id = $1 AND chat_id = $2')) {
    const [ruleId, chatId, cooldownMin] = params;
    const cutoff = Date.now() - (Number(cooldownMin) || 0) * 60_000;
    const hit = mem.autoreplyLogs.some(
      l => l.rule_id === ruleId && l.chat_id === chatId && new Date(l.created_at).getTime() > cutoff,
    );
    return { rows: hit ? [{ '?column?': 1 }] : [], rowCount: hit ? 1 : 0 };
  }

  if (sql.startsWith('INSERT INTO wm_autoreply_logs')) {
    const [id, user_id, rule_id, rule_name, session_id, chat_id, sender_name, incoming_text, reply_sent] = params;
    mem.autoreplyLogs.push({
      id,
      user_id,
      rule_id,
      rule_name,
      session_id,
      chat_id,
      sender_name,
      incoming_text,
      reply_sent,
      created_at: new Date().toISOString(),
    });
    return { rows: [], rowCount: 1 };
  }

  // ---- wm_contact_lists & wm_contacts ----
  if (sql.includes('FROM wm_contact_lists l LEFT JOIN wm_contacts c')) {
    const userId = params[0];
    const rows = [...mem.contactLists.values()]
      .filter(l => l.user_id === userId)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .map(l => ({
        id: l.id,
        name: l.name,
        description: l.description,
        created_at: l.created_at,
        contact_count: [...mem.contacts.values()].filter(c => c.list_id === l.id).length,
      }));
    return { rows, rowCount: rows.length };
  }

  if (sql.includes('FROM wm_contact_lists WHERE user_id = $1 ORDER BY created_at DESC')) {
    const rows = [...mem.contactLists.values()]
      .filter(l => l.user_id === params[0])
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .map(l => ({ id: l.id, name: l.name }));
    return { rows, rowCount: rows.length };
  }

  if (sql.includes('FROM wm_contact_lists WHERE id = $1 AND user_id = $2')) {
    const l = mem.contactLists.get(params[0]);
    const rows = l && l.user_id === params[1] ? [{ ...l }] : [];
    return { rows, rowCount: rows.length };
  }

  if (sql.startsWith('INSERT INTO wm_contact_lists')) {
    const [id, user_id, name, description] = params;
    const row = { id, user_id, name, description, created_at: new Date().toISOString() };
    mem.contactLists.set(id, row);
    return { rows: [row], rowCount: 1 };
  }

  if (sql.startsWith('DELETE FROM wm_contact_lists WHERE id = $1 AND user_id = $2')) {
    const l = mem.contactLists.get(params[0]);
    if (l && l.user_id === params[1]) {
      mem.contactLists.delete(params[0]);
      for (const [cid, c] of mem.contacts) {
        if (c.list_id === params[0]) mem.contacts.delete(cid);
      }
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  }

  if (sql.includes('FROM wm_contacts WHERE list_id = $1 AND user_id = $2')) {
    const asc = sql.includes('ORDER BY created_at ASC');
    const rows = [...mem.contacts.values()]
      .filter(c => c.list_id === params[0] && c.user_id === params[1])
      .sort((a, b) => (asc ? a.created_at.localeCompare(b.created_at) : b.created_at.localeCompare(a.created_at)));
    return { rows, rowCount: rows.length };
  }

  if (sql.startsWith('INSERT INTO wm_contacts')) {
    const [id, user_id, list_id, phone, name, custom1, custom2] = params;
    const existing = [...mem.contacts.values()].find(c => c.list_id === list_id && c.phone === phone);
    if (existing) {
      if (name) existing.name = name;
      if (custom1) existing.custom1 = custom1;
      if (custom2) existing.custom2 = custom2;
    } else {
      mem.contacts.set(id, {
        id,
        user_id,
        list_id,
        phone,
        name,
        custom1,
        custom2,
        created_at: new Date().toISOString(),
      });
    }
    return { rows: [], rowCount: 1 };
  }

  if (sql.startsWith('UPDATE wm_contacts SET custom1 = $1')) {
    const [custom1, userId, listId, phone] = params;
    for (const c of mem.contacts.values()) {
      if (c.user_id === userId && c.list_id === listId && c.phone === phone) {
        c.custom1 = custom1;
      }
    }
    return { rows: [], rowCount: 1 };
  }

  if (sql.startsWith('DELETE FROM wm_contacts WHERE id = $1 AND user_id = $2')) {
    const c = mem.contacts.get(params[0]);
    if (c && c.user_id === params[1]) {
      mem.contacts.delete(params[0]);
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  }

  // ---- wm_autosaver_configs & wm_autosaver_leads ----
  if (sql.includes('FROM wm_autosaver_configs WHERE user_id = $1')) {
    const cfg = mem.autosaverConfigs.get(params[0]);
    if (sql.includes('is_active = true')) {
      return { rows: cfg && cfg.is_active ? [{ ...cfg }] : [], rowCount: cfg && cfg.is_active ? 1 : 0 };
    }
    return { rows: cfg ? [{ ...cfg }] : [], rowCount: cfg ? 1 : 0 };
  }

  if (sql.startsWith('INSERT INTO wm_autosaver_configs')) {
    const [userId] = params;
    if (!mem.autosaverConfigs.has(userId)) {
      mem.autosaverConfigs.set(userId, defaultAutosaverConfig(userId));
    }
    return { rows: [], rowCount: 1 };
  }

  if (sql.startsWith('UPDATE wm_autosaver_configs SET counter_next = counter_next + 1')) {
    const [userId] = params;
    const cfg = mem.autosaverConfigs.get(userId) ?? defaultAutosaverConfig(userId);
    const allocated = cfg.counter_next;
    cfg.counter_next += 1;
    cfg.saved_count += 1;
    cfg.updated_at = new Date().toISOString();
    mem.autosaverConfigs.set(userId, cfg);
    return { rows: [{ allocated_counter: allocated }], rowCount: 1 };
  }

  if (sql.startsWith('UPDATE wm_autosaver_configs SET')) {
    const [
      userId,
      is_active,
      target_list_id,
      name_template,
      prefix,
      suffix,
      default_name,
      counter_next,
      counter_pad,
      trigger_mode,
      start_keywords,
      start_message,
      send_vcard,
      vcard_name,
      vcard_phone,
      followUpJson,
      sessionIdsJson,
    ] = params;
    const cfg = mem.autosaverConfigs.get(userId) ?? defaultAutosaverConfig(userId);
    Object.assign(cfg, {
      is_active,
      target_list_id,
      name_template,
      prefix,
      suffix,
      default_name,
      counter_next,
      counter_pad,
      trigger_mode,
      start_keywords,
      start_message,
      send_vcard,
      vcard_name,
      vcard_phone,
      follow_up_rules: typeof followUpJson === 'string' ? JSON.parse(followUpJson) : followUpJson ?? [],
      session_ids: typeof sessionIdsJson === 'string' ? JSON.parse(sessionIdsJson) : sessionIdsJson ?? [],
      updated_at: new Date().toISOString(),
    });
    mem.autosaverConfigs.set(userId, cfg);
    return { rows: [{ ...cfg }], rowCount: 1 };
  }

  if (sql.includes('FROM wm_autosaver_leads WHERE user_id = $1 AND phone = $2')) {
    const lead = [...mem.autosaverLeads.values()].find(l => l.user_id === params[0] && l.phone === params[1]);
    return { rows: lead ? [{ ...lead }] : [], rowCount: lead ? 1 : 0 };
  }

  if (sql.includes('FROM wm_autosaver_leads WHERE user_id = $1')) {
    const rows = [...mem.autosaverLeads.values()]
      .filter(l => l.user_id === params[0])
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .slice(0, 100);
    return { rows, rowCount: rows.length };
  }

  if (sql.startsWith('INSERT INTO wm_autosaver_leads')) {
    const [id, user_id, session_id, chat_id, phone, wa_name, saved_name, counter_num, wa_synced, sync_error = ''] = params;
    const existing = [...mem.autosaverLeads.values()].find(l => l.user_id === user_id && l.phone === phone);
    if (existing) {
      if (sql.includes('DO UPDATE')) {
        existing.saved_name = saved_name;
        existing.wa_synced = Boolean(wa_synced);
      }
    } else {
      mem.autosaverLeads.set(id, {
        id,
        user_id,
        session_id,
        chat_id,
        phone,
        wa_name,
        saved_name,
        counter_num,
        wa_synced: Boolean(wa_synced),
        sync_error,
        tag: '',
        created_at: new Date().toISOString(),
      });
    }
    return { rows: [], rowCount: 1 };
  }

  if (sql.startsWith('UPDATE wm_autosaver_leads SET tag = $1')) {
    const lead = mem.autosaverLeads.get(params[1]);
    if (lead) lead.tag = params[0];
    return { rows: [], rowCount: lead ? 1 : 0 };
  }

  if (sql.startsWith('DELETE FROM wm_autosaver_leads WHERE id = $1 AND user_id = $2')) {
    const lead = mem.autosaverLeads.get(params[0]);
    if (lead && lead.user_id === params[1]) {
      mem.autosaverLeads.delete(params[0]);
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  }

  return { rows: [], rowCount: 0 };
}

export const q = (text, params) => {
  if (useMock || !pool) return mockQuery(text, params);
  return pool.query(text, params);
};

/**
 * Tables are prefixed `wm_` so they do not collide with anything else already living in the
 * same database. Safe to run on every start. Falls back to in-memory storage if Postgres is
 * unconfigured or unreachable.
 */
export async function migrate() {
  if (useMock || !pool) {
    console.warn('[AI Studio] DATABASE_URL not set — using in-memory mock database (data lost on restart)');
    useMock = true;
    return;
  }

  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS wm_users (
        id            uuid PRIMARY KEY,
        email         text NOT NULL,
        name          text NOT NULL,
        password_hash text NOT NULL,
        name_prefix   text NOT NULL,
        created_at    timestamptz NOT NULL DEFAULT now()
      )`);
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS wm_users_email_idx ON wm_users (lower(email))`);
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS wm_users_prefix_idx ON wm_users (name_prefix)`);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS wm_browser_sessions (
        token_hash text PRIMARY KEY,
        user_id    uuid NOT NULL REFERENCES wm_users(id) ON DELETE CASCADE,
        created_at timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz NOT NULL
      )`);
    await pool.query(`CREATE INDEX IF NOT EXISTS wm_browser_sessions_user_idx ON wm_browser_sessions (user_id)`);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS wm_api_keys (
        id           uuid PRIMARY KEY,
        user_id      uuid NOT NULL REFERENCES wm_users(id) ON DELETE CASCADE,
        name         text NOT NULL,
        key_prefix   text NOT NULL,
        key_hash     text NOT NULL UNIQUE,
        created_at   timestamptz NOT NULL DEFAULT now(),
        last_used_at timestamptz,
        revoked_at   timestamptz
      )`);
    await pool.query(`CREATE INDEX IF NOT EXISTS wm_api_keys_user_idx ON wm_api_keys (user_id)`);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS wm_sessions (
        openwa_session_id text PRIMARY KEY,
        user_id           uuid NOT NULL REFERENCES wm_users(id) ON DELETE CASCADE,
        created_at        timestamptz NOT NULL DEFAULT now()
      )`);
    await pool.query(`CREATE INDEX IF NOT EXISTS wm_sessions_user_idx ON wm_sessions (user_id)`);

    await pool.query(`DROP TABLE IF EXISTS wm_campaign_recipients CASCADE`);
    await pool.query(`DROP TABLE IF EXISTS wm_campaigns CASCADE`);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS wm_autoreplies (
        id              uuid PRIMARY KEY,
        user_id         uuid NOT NULL REFERENCES wm_users(id) ON DELETE CASCADE,
        name            text NOT NULL,
        match_type      text NOT NULL DEFAULT 'contains',
        keywords        text NOT NULL DEFAULT '',
        reply_type      text NOT NULL DEFAULT 'text',
        reply_body      text NOT NULL DEFAULT '',
        media_url       text,
        target_scope    text NOT NULL DEFAULT 'private',
        cooldown_min    int NOT NULL DEFAULT 0,
        priority        int NOT NULL DEFAULT 10,
        session_ids     jsonb NOT NULL DEFAULT '[]'::jsonb,
        is_active       boolean NOT NULL DEFAULT true,
        hit_count       int NOT NULL DEFAULT 0,
        created_at      timestamptz NOT NULL DEFAULT now()
      )`);
    await pool.query(`CREATE INDEX IF NOT EXISTS wm_autoreplies_user_idx ON wm_autoreplies (user_id, priority ASC, created_at DESC)`);
    await pool.query(`ALTER TABLE wm_autoreplies ADD COLUMN IF NOT EXISTS session_ids jsonb NOT NULL DEFAULT '[]'::jsonb`);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS wm_autoreply_logs (
        id              uuid PRIMARY KEY,
        user_id         uuid NOT NULL REFERENCES wm_users(id) ON DELETE CASCADE,
        rule_id         uuid REFERENCES wm_autoreplies(id) ON DELETE SET NULL,
        rule_name       text NOT NULL,
        session_id      text NOT NULL,
        chat_id         text NOT NULL,
        sender_name     text NOT NULL DEFAULT '',
        incoming_text   text NOT NULL DEFAULT '',
        reply_sent      text NOT NULL DEFAULT '',
        created_at      timestamptz NOT NULL DEFAULT now()
      )`);
    await pool.query(`CREATE INDEX IF NOT EXISTS wm_autoreply_logs_cooldown_idx ON wm_autoreply_logs (rule_id, chat_id, created_at DESC)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS wm_autoreply_logs_user_idx ON wm_autoreply_logs (user_id, created_at DESC)`);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS wm_contact_lists (
        id              uuid PRIMARY KEY,
        user_id         uuid NOT NULL REFERENCES wm_users(id) ON DELETE CASCADE,
        name            text NOT NULL,
        description     text NOT NULL DEFAULT '',
        created_at      timestamptz NOT NULL DEFAULT now()
      )`);
    await pool.query(`CREATE INDEX IF NOT EXISTS wm_contact_lists_user_idx ON wm_contact_lists (user_id, created_at DESC)`);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS wm_contacts (
        id              uuid PRIMARY KEY,
        user_id         uuid NOT NULL REFERENCES wm_users(id) ON DELETE CASCADE,
        list_id         uuid NOT NULL REFERENCES wm_contact_lists(id) ON DELETE CASCADE,
        phone           text NOT NULL,
        name            text NOT NULL DEFAULT '',
        custom1         text NOT NULL DEFAULT '',
        custom2         text NOT NULL DEFAULT '',
        created_at      timestamptz NOT NULL DEFAULT now(),
        UNIQUE (list_id, phone)
      )`);
    await pool.query(`CREATE INDEX IF NOT EXISTS wm_contacts_list_idx ON wm_contacts (list_id, created_at DESC)`);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS wm_autosaver_configs (
        user_id         uuid PRIMARY KEY REFERENCES wm_users(id) ON DELETE CASCADE,
        is_active       boolean NOT NULL DEFAULT false,
        session_ids     jsonb NOT NULL DEFAULT '[]'::jsonb,
        target_list_id  uuid REFERENCES wm_contact_lists(id) ON DELETE SET NULL,
        name_template   text NOT NULL DEFAULT '{{prefix}}{{counter}} {{name}}',
        prefix          text NOT NULL DEFAULT 'AB',
        suffix          text NOT NULL DEFAULT '',
        default_name    text NOT NULL DEFAULT 'Customer',
        counter_next    integer NOT NULL DEFAULT 1,
        counter_pad     integer NOT NULL DEFAULT 0,
        trigger_mode    text NOT NULL DEFAULT 'all',
        start_keywords  text NOT NULL DEFAULT 'hi, hello, save, menu',
        start_message   text NOT NULL DEFAULT '{Hi|Hello} {{name}}! Your number has been saved as *{{saved_name}}*. Please save our contact back so you never miss our updates!',
        send_vcard      boolean NOT NULL DEFAULT false,
        vcard_name      text NOT NULL DEFAULT '',
        vcard_phone     text NOT NULL DEFAULT '',
        follow_up_rules jsonb NOT NULL DEFAULT '[]'::jsonb,
        saved_count     integer NOT NULL DEFAULT 0,
        updated_at      timestamptz NOT NULL DEFAULT now()
      )`);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS wm_autosaver_leads (
        id              uuid PRIMARY KEY,
        user_id         uuid NOT NULL REFERENCES wm_users(id) ON DELETE CASCADE,
        session_id      text NOT NULL,
        chat_id         text NOT NULL,
        phone           text NOT NULL,
        wa_name         text NOT NULL DEFAULT '',
        saved_name      text NOT NULL,
        counter_num     integer NOT NULL,
        wa_synced       boolean NOT NULL DEFAULT false,
        sync_error      text NOT NULL DEFAULT '',
        tag             text NOT NULL DEFAULT '',
        created_at      timestamptz NOT NULL DEFAULT now(),
        UNIQUE (user_id, phone)
      )`);
    await pool.query(`CREATE INDEX IF NOT EXISTS wm_autosaver_leads_user_idx ON wm_autosaver_leads (user_id, created_at DESC)`);
    await pool.query(`ALTER TABLE wm_autosaver_configs ADD COLUMN IF NOT EXISTS session_ids jsonb NOT NULL DEFAULT '[]'::jsonb`);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS wm_organizations (
        id            uuid PRIMARY KEY,
        owner_user_id uuid NOT NULL UNIQUE REFERENCES wm_users(id) ON DELETE CASCADE,
        name          text NOT NULL,
        created_at    timestamptz NOT NULL DEFAULT now()
      )`);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS wm_org_members (
        id                uuid PRIMARY KEY,
        org_id            uuid NOT NULL REFERENCES wm_organizations(id) ON DELETE CASCADE,
        user_id           uuid REFERENCES wm_users(id) ON DELETE SET NULL,
        email             text NOT NULL,
        display_name      text NOT NULL DEFAULT '',
        role              text NOT NULL DEFAULT 'agent' CHECK (role IN ('owner', 'admin', 'supervisor', 'agent', 'viewer')),
        greeting_template text NOT NULL DEFAULT '',
        status            text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'suspended', 'declined')),
        invite_token_hash text,
        invited_by        uuid REFERENCES wm_users(id) ON DELETE SET NULL,
        invited_at        timestamptz NOT NULL DEFAULT now(),
        joined_at         timestamptz,
        updated_at        timestamptz NOT NULL DEFAULT now()
      )`);
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS wm_org_members_org_email_idx ON wm_org_members (org_id, lower(email))`);
    await pool.query(`CREATE INDEX IF NOT EXISTS wm_org_members_user_idx ON wm_org_members (user_id)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS wm_org_members_email_idx ON wm_org_members (lower(email))`);
    await pool.query(`CREATE INDEX IF NOT EXISTS wm_org_members_token_idx ON wm_org_members (invite_token_hash)`);

    await pool.query(`ALTER TABLE wm_browser_sessions ADD COLUMN IF NOT EXISTS active_org_id uuid REFERENCES wm_organizations(id) ON DELETE SET NULL`);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS wm_chat_assignments (
        org_id             uuid NOT NULL REFERENCES wm_organizations(id) ON DELETE CASCADE,
        session_id         text NOT NULL,
        chat_id            text NOT NULL,
        assigned_member_id uuid REFERENCES wm_org_members(id) ON DELETE SET NULL,
        assigned_by        uuid REFERENCES wm_users(id) ON DELETE SET NULL,
        status             text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'pending', 'resolved')),
        greeting_sent_at   timestamptz,
        updated_at         timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (org_id, session_id, chat_id)
      )`);
    await pool.query(`CREATE INDEX IF NOT EXISTS wm_chat_assignments_session_idx ON wm_chat_assignments (org_id, session_id)`);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS wm_chat_notes (
        id             uuid PRIMARY KEY,
        org_id         uuid NOT NULL REFERENCES wm_organizations(id) ON DELETE CASCADE,
        session_id     text NOT NULL,
        chat_id        text NOT NULL,
        author_user_id uuid REFERENCES wm_users(id) ON DELETE SET NULL,
        author_name    text NOT NULL,
        body           text NOT NULL,
        created_at     timestamptz NOT NULL DEFAULT now()
      )`);
    await pool.query(`CREATE INDEX IF NOT EXISTS wm_chat_notes_chat_idx ON wm_chat_notes (org_id, session_id, chat_id, created_at DESC)`);

    await pool.query(`DELETE FROM wm_browser_sessions WHERE expires_at < now()`);
  } catch (err) {
    console.warn(`[AI Studio] Database unreachable (${err.message}) — switching to in-memory mock`);
    useMock = true;
    await pool.end().catch(() => {});
    pool = null;
  }
}
