import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { backendOrigin } from '../../scripts/backend-origin.mjs';

export default defineConfig({
  plugins: [react()],
  define: { 'import.meta.env.BACKEND_ORIGIN': JSON.stringify(backendOrigin()) },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:4000',
      '/sync': { target: 'ws://localhost:4001', ws: true },
    },
  },
  build: { sourcemap: true, chunkSizeWarningLimit: 1500 },
});
