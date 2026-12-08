import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8767',
        ws: true,
      },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    maxWorkers: 2,
    testTimeout: 30000,
    setupFiles: ['./src/testSetup.ts'],
    deps: {
      optimizer: {
        web: {
          enabled: true,
          include: ['lucide-react', '@xterm/xterm', '@xterm/addon-fit', '@xterm/addon-search', '@xterm/addon-web-links'],
        },
      },
    },
  },
});
