import { resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const root = resolve(import.meta.dirname);
const contracts = resolve(root, '..', '..', 'packages', 'contracts');

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': resolve(root, 'src'),
    },
  },
  optimizeDeps: {
    // The contracts package is a linked workspace dependency, so Vite would otherwise leave it out of
    // dependency pre-bundling and serve raw CommonJS to the browser in dev.
    include: ['@vibe-kanban-cloud/contracts'],
  },
  build: {
    outDir: resolve(root, 'dist'),
    emptyOutDir: true,
    commonjsOptions: {
      // Same reason on the build side: linked packages live outside node_modules, so the CommonJS plugin has
      // to be told to convert this one before Rollup can resolve its named exports.
      include: [/node_modules/, new RegExp(contracts.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))],
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5174,
  },
});
