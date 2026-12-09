// All configuration comes from environment variables. Secrets (the OpenWA master key and the
// database URL) are never written to disk by this app and never sent to the browser.

function required(name) {
  const value = process.env[name];
  if (!value) {
    console.error(`[config] Missing required environment variable ${name}`);
    process.exit(1);
  }
  return value;
}

const bool = (name, fallback) => {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return !['false', '0', 'no', 'off'].includes(raw.toLowerCase());
};

const int = (name, fallback) => {
  const parsed = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
};

export const config = {
  port: int('PORT', 3000),

  // Postgres connection string, e.g. postgresql://user:pass@host:5432/dbname
  databaseUrl: required('DATABASE_URL'),
  // Set DATABASE_SSL=true if your Postgres requires TLS (certificate is not verified unless
  // DATABASE_SSL_VERIFY=true, because many self-hosted servers use self-signed certificates).
  databaseSsl: bool('DATABASE_SSL', false),
  databaseSslVerify: bool('DATABASE_SSL_VERIFY', false),

  // Where your OpenWA API lives, and the master API key the gateway uses on behalf of every user.
  openwaUrl: required('OPENWA_URL').replace(/\/+$/, ''),
  openwaKey: required('OPENWA_MASTER_KEY'),

  // SaaS limits and switches.
  maxSessionsPerUser: int('MAX_SESSIONS_PER_USER', 1),
  maxKeysPerUser: int('MAX_API_KEYS_PER_USER', 10),
  allowSignup: bool('ALLOW_SIGNUP', true),

  // Browser session cookie. Keep COOKIE_SECURE=true in production (HTTPS). Set it to false only
  // for plain-http local testing.
  cookieName: 'wm_session',
  cookieSecure: bool('COOKIE_SECURE', true),
  sessionTtlDays: int('SESSION_TTL_DAYS', 30),

  // Number of reverse proxies in front of this app (nginx, Caddy, Cloudflare...). Used so the
  // rate limiter sees real client IPs. 0 when the app is exposed directly.
  trustProxy: int('TRUST_PROXY', 1),

  // Built dashboard files served by this same process (same origin => cookies just work).
  staticDir: process.env.STATIC_DIR ?? new URL('../public', import.meta.url).pathname,

  version: '1.0.0',
};
