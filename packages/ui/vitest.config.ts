import { defineConfig } from 'vitest/config';
import { availableParallelism } from 'node:os';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const corePkg = JSON.parse(
  readFileSync(resolve(import.meta.dirname, '../core/package.json'), 'utf-8')
);

export default defineConfig({
  plugins: [react()],
  define: {
    __APP_VERSION__: JSON.stringify(corePkg.version),
  },
  test: {
    // As in the gateway: under load, the imports of a test alone can take longer than 5 s.
    testTimeout: 30_000,
    fsModuleCachePath: resolve(import.meta.dirname, 'node_modules/.vitest-cache'),
    maxWorkers: Math.min(4, availableParallelism()),
    globals: true,
    environment: 'node',
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
    setupFiles: ['./src/test-setup.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      exclude: [
        '**/*.test.ts',
        '**/*.test.tsx',
        '**/index.ts',
        '**/types.ts',
        '**/types/**',
        'src/main.tsx',
      ],
    },
  },
  resolve: {
    alias: {
      '@': resolve(import.meta.dirname, './src'),
    },
  },
});
