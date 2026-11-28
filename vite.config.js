import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// /api is proxied to the local Express server so `npm run dev` + `npm run api`
// behaves like production (checkout, AI copy, and the extension all share it).
export default defineConfig({
  plugins: [react()],
  server: {
    host: true,
    proxy: {
      '/api': {
        target: process.env.API_PROXY_TARGET || 'http://localhost:8000',
        changeOrigin: true,
      },
    },
  },
});
