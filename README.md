# WhatsMefy Dashboard

Multi-tenant SaaS layer on top of the OpenWA dashboard.

**Product name:** WhatsMefy  
**Original base:** OpenWA Dashboard

## Features

- Email + Password Signup / Signin
- Organizations (multi-user, invite-ready)
- WhatsApp Sessions scoped under an Organization
- Full original OpenWA dashboard (Chats, Campaigns, Templates, Webhooks, etc.)

## Project Structure

```
.
├── src/                    # Frontend (Vite + React)
│   ├── pages/
│   │   ├── SignIn.tsx
│   │   ├── SignUp.tsx
│   │   ├── CreateOrganization.tsx
│   │   ├── OrgSessions.tsx   # Create & list sessions under current org
│   │   └── ...               # Original OpenWA pages
│   ├── contexts/
│   │   └── AuthContext.tsx
│   └── App.saas.tsx          # SaaS entry (use this or switch in main.tsx)
├── whatsmefy-auth/           # Auth + Organizations backend
│   └── src/
└── package.json
```

## Quick Start

### 1. Auth service

```bash
cd whatsmefy-auth
cp .env.example .env
# Edit .env with your DATABASE_URL and JWT_SECRET
npm install
npm run dev          # → http://localhost:4100
```

### 2. Frontend

```bash
# from repo root
cp .env.example .env   # if present, or create:
# VITE_AUTH_URL=http://localhost:4100
# VITE_API_URL=https://openwa.abrocodes.name.ng

npm install
npm run dev            # → http://localhost:5173
```

### Flow

1. Sign up with email + password
2. Create an Organization
3. Create WhatsApp sessions under that organization
4. Use the full dashboard features

## Environment

| Variable | Description |
|----------|-------------|
| `VITE_AUTH_URL` | WhatsMefy auth service (default `http://localhost:4100`) |
| `VITE_API_URL` | OpenWA API (e.g. `https://openwa.abrocodes.name.ng`) |
| `DATABASE_URL` | Postgres connection (auth service only) |
| `JWT_SECRET` | Secret for signing JWTs |

## Notes

- The auth service uses the existing multi-tenant tables in your Postgres (`user`, `organizations`, `organization_memberships`, `whatsapp_sessions`, etc.).
- Never commit real `.env` files or database credentials.
- Rotate any credentials that were previously shared.

## License

Same as the original OpenWA dashboard project.
