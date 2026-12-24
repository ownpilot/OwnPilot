import { defineConfig } from 'vitest/config';
import { availableParallelism } from 'node:os';
import { resolve } from 'node:path';

export default defineConfig({
  test: {
    fsModuleCachePath: resolve(import.meta.dirname, 'node_modules/.vitest-cache'),
    maxWorkers: Math.min(4, availableParallelism()),
    globals: true,
    environment: 'node',
    include: ['src/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      exclude: [
        '**/*.test.ts',
        '**/index.ts',
        '**/types.ts',
        '**/*.d.ts',
        'dist/**',
        'vitest.config.ts',
        'src/index.ts',
      ],
    },
  },
});
