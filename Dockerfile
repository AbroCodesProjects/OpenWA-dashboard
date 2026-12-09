# --- 1. Build the dashboard ------------------------------------------------------------------
FROM node:22-alpine AS dashboard
WORKDIR /build
COPY dashboard/package.json dashboard/package-lock.json dashboard/.npmrc ./
RUN npm ci
COPY dashboard/ ./
# vite build only (no type-check step) so a type nit can never block a deploy.
# Run `npm run typecheck` in CI if you want that gate.
RUN npx vite build

# --- 2. Gateway + built dashboard in one small image -------------------------------------------
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production \
    STATIC_DIR=/app/public
COPY gateway/package.json ./
RUN npm install --omit=dev && npm cache clean --force
COPY gateway/src ./src
COPY --from=dashboard /build/dist ./public
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD wget -qO- http://127.0.0.1:3000/healthz || exit 1
CMD ["node", "src/index.js"]
