import pg from 'pg';
import { config } from './config.js';

export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  max: 10,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
  ssl: config.databaseSsl ? { rejectUnauthorized: config.databaseSslVerify } : undefined,
});

pool.on('error', err => {
  // An idle client dropping (server restart, network blip) must not crash the process.
  console.error('[db] idle client error:', err.message);
});

export const q = (text, params) => pool.query(text, params);

/**
 * Tables are prefixed `wm_` so they do not collide with anything else already living in the
 * same database. Safe to run on every start.
 */
export async function migrate() {
  await q(`
    CREATE TABLE IF NOT EXISTS wm_users (
      id            uuid PRIMARY KEY,
      email         text NOT NULL,
      name          text NOT NULL,
      password_hash text NOT NULL,
      name_prefix   text NOT NULL,
      created_at    timestamptz NOT NULL DEFAULT now()
    )`);
  await q(`CREATE UNIQUE INDEX IF NOT EXISTS wm_users_email_idx ON wm_users (lower(email))`);
  await q(`CREATE UNIQUE INDEX IF NOT EXISTS wm_users_prefix_idx ON wm_users (name_prefix)`);

  await q(`
    CREATE TABLE IF NOT EXISTS wm_browser_sessions (
      token_hash text PRIMARY KEY,
      user_id    uuid NOT NULL REFERENCES wm_users(id) ON DELETE CASCADE,
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL
    )`);
  await q(`CREATE INDEX IF NOT EXISTS wm_browser_sessions_user_idx ON wm_browser_sessions (user_id)`);

  await q(`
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
  await q(`CREATE INDEX IF NOT EXISTS wm_api_keys_user_idx ON wm_api_keys (user_id)`);

  // Which OpenWA session belongs to which WhatsMefy user. This table is the isolation boundary.
  await q(`
    CREATE TABLE IF NOT EXISTS wm_sessions (
      openwa_session_id text PRIMARY KEY,
      user_id           uuid NOT NULL REFERENCES wm_users(id) ON DELETE CASCADE,
      created_at        timestamptz NOT NULL DEFAULT now()
    )`);
  await q(`CREATE INDEX IF NOT EXISTS wm_sessions_user_idx ON wm_sessions (user_id)`);

  
  await q(`DROP TABLE IF EXISTS wm_campaign_recipients CASCADE`);
  await q(`DROP TABLE IF EXISTS wm_campaigns CASCADE`);

  
  await q(`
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
  await q(`CREATE INDEX IF NOT EXISTS wm_autoreplies_user_idx ON wm_autoreplies (user_id, priority ASC, created_at DESC)`);
  await q(`ALTER TABLE wm_autoreplies ADD COLUMN IF NOT EXISTS session_ids jsonb NOT NULL DEFAULT '[]'::jsonb`);

  await q(`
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
  await q(`CREATE INDEX IF NOT EXISTS wm_autoreply_logs_cooldown_idx ON wm_autoreply_logs (rule_id, chat_id, created_at DESC)`);
  await q(`CREATE INDEX IF NOT EXISTS wm_autoreply_logs_user_idx ON wm_autoreply_logs (user_id, created_at DESC)`);

  
  await q(`
    CREATE TABLE IF NOT EXISTS wm_contact_lists (
      id              uuid PRIMARY KEY,
      user_id         uuid NOT NULL REFERENCES wm_users(id) ON DELETE CASCADE,
      name            text NOT NULL,
      description     text NOT NULL DEFAULT '',
      created_at      timestamptz NOT NULL DEFAULT now()
    )`);
  await q(`CREATE INDEX IF NOT EXISTS wm_contact_lists_user_idx ON wm_contact_lists (user_id, created_at DESC)`);

  await q(`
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
  await q(`CREATE INDEX IF NOT EXISTS wm_contacts_list_idx ON wm_contacts (list_id, created_at DESC)`);

  
  await q(`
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

  await q(`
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
  await q(`CREATE INDEX IF NOT EXISTS wm_autosaver_leads_user_idx ON wm_autosaver_leads (user_id, created_at DESC)`);
  await q(`ALTER TABLE wm_autosaver_configs ADD COLUMN IF NOT EXISTS session_ids jsonb NOT NULL DEFAULT '[]'::jsonb`);

  // Opportunistic cleanup of expired browser sessions.
  await q(`DELETE FROM wm_browser_sessions WHERE expires_at < now()`);
}
