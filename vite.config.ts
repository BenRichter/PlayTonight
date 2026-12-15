import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The Node server (server/index.ts) embeds Vite as middleware in development,
// so there is no separate dev server or proxy to configure.
export default defineConfig({
  root: 'web',
  plugins: [react()],
  build: { outDir: '../dist', emptyOutDir: true },
});
