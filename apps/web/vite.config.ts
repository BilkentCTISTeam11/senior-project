import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // VITE_* variables live in the shared repo-root .env.
  envDir: '../..',
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      // Same-origin API in dev so auth cookies work without CORS friction.
      '/api': { target: 'http://localhost:3000', changeOrigin: true },
      '/docs': { target: 'http://localhost:3000', changeOrigin: true },
    },
  },
  test: {
    // Playwright specs live in e2e/ and run with `playwright test`, not vitest.
    exclude: ['e2e/**', 'node_modules/**', 'dist/**'],
  },
  build: {
    sourcemap: true,
    chunkSizeWarningLimit: 1500,
  },
});
