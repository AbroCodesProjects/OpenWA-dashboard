import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The version shown in the app comes from this package's own package.json (APP_VERSION env overrides it).
const { version: pkgVersion } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf-8')) as {
  version: string;
};

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  appType: 'spa', // Enable SPA fallback for client-side routing
  // Fonts stay files so a strict font-src 'self' policy keeps working.
  build: { assetsInlineLimit: file => (file.endsWith('.woff2') ? false : undefined) },
  define: {
    __APP_VERSION__: JSON.stringify(process.env.APP_VERSION || pkgVersion),
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
  },
  server: {
    port: 2886,
    proxy: {
      // With the trailing slash: Vite matches a plain key as a string prefix, so '/api' also
      // captured the SPA route /api-keys and a reload of that page went to the backend.
      '/api/': {
        target: 'http://localhost:3000', // the WhatsMefy gateway (npm start in ../gateway)
        changeOrigin: false,
        secure: false,
      },
      // Proxy the WebSocket (socket.io) transport so the dashboard's real-time
      // chats/sessions streams work against the dev backend.
      '/socket.io': {
        target: 'http://localhost:2785',
        ws: true,
        changeOrigin: false,
      },
    },
  },
});
