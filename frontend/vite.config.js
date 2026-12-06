import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Proxy /api to the FastAPI backend so the frontend code can use relative URLs.
// base './' makes the production build work from any sub-path (GitHub Pages
// project sites serve from /<repo>/, not the domain root). The dev/preview
// server is unaffected, so the local bat flow keeps working as before.
export default defineConfig({
  base: './',
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: { '/api': 'http://127.0.0.1:8000' },
  },
  preview: {
    host: '127.0.0.1',
    port: 5173,
    proxy: { '/api': 'http://127.0.0.1:8000' },
  },
});
