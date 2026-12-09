# WhatsMefy

WhatsMefy is a WhatsApp messaging SaaS built on top of [OpenWA](https://github.com/rmyndharis/OpenWA).
Customers sign up with an email and password, connect their own WhatsApp number, and never see your OpenWA key.

```
Browser ──▶ WhatsMefy gateway (this repo) ──▶ your OpenWA  (openwa.abrocodes.name.ng)
              │   • serves the dashboard
              │   • email/password accounts + WhatsMefy API keys (Postgres)
              └─▶  • adds the OpenWA master key, only for sessions the user owns
```

- `dashboard/` is the OpenWA dashboard, rebranded, with Sign in / Create account and an **API access** page.
- `gateway/` is a small Node (Express) service: accounts, sessions, `wm_...` API keys, and the isolating proxy.

## Deploy (Docker)

1. `cp .env.example .env` and fill in `DATABASE_URL` and `OPENWA_MASTER_KEY`.
2. `docker compose up -d --build`
3. Put HTTPS in front of port 3000 (Caddy, nginx, Cloudflare) on your WhatsMefy domain.
   Sign-in cookies are `Secure`, so the site must be served over HTTPS.

On first start the gateway creates its own tables (`wm_users`, `wm_browser_sessions`, `wm_api_keys`,
`wm_sessions`) in the database you point it at. Nothing else in that database is touched.

Dashboard and API share one origin, so there is no CORS setup and nothing to change on OpenWA.

## How isolation works

- Every WhatsApp session is recorded against its owner in `wm_sessions`. A request for a session the caller
  does not own gets a 404, same as one that does not exist.
- Only `/api/sessions/**` is routed to OpenWA. Its infrastructure, plugins, logs, own API keys, global search and
  stats routes are not reachable by customers.
- Session names are stored in OpenWA with a private per-user prefix, so two customers can both create `main`.
  The prefix is stripped from every response.
- Customers can have `MAX_SESSIONS_PER_USER` sessions (default 1), and `MAX_API_KEYS_PER_USER` keys.
- WhatsMefy API keys (`wm_live_...`) work in the `X-API-Key` header and can only be created or revoked from the
  signed-in dashboard.
- Passwords use scrypt. Browser sessions are random tokens stored as hashes in an HttpOnly cookie.

## Known limits of this first version

- **No live push events.** The dashboard polls and has a Refresh button instead. Bridging OpenWA's socket
  per user safely needs its own pass.
- Dashboard statistics, global search and the admin pages (Infrastructure, Plugins, Logs) are hidden from customers.
- No email verification, password reset or billing yet. Set `ALLOW_SIGNUP=false` to close registration.
- Rate limiting is in memory (fine for one instance).
- The dashboard UI is translated, but the new sign-in and API access screens are English only.
- Session names are limited to 40 characters (OpenWA allows 50; the gateway adds a 7-character prefix).

## Development

```bash
cd gateway   && npm install && DATABASE_URL=... OPENWA_URL=... OPENWA_MASTER_KEY=... COOKIE_SECURE=false npm start
cd dashboard && npm install && npm run dev      # http://localhost:2886, proxies /api to the gateway on :3000
```

## License

WhatsMefy's dashboard is derived from OpenWA (MIT). See `THIRD_PARTY_NOTICES.md`.
