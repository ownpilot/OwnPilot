import { defineConfig } from 'vitest/config';
import { availableParallelism } from 'node:os';
import { resolve } from 'node:path';

export default defineConfig({
  test: {
    // Separate Vitest CLI processes must not clean each other's module cache.
    fsModuleCachePath: resolve(import.meta.dirname, 'node_modules/.vitest-cache'),
    // Turbo runs package suites together; unbounded CPU-based pools can exhaust
    // Windows commit memory before a worker even starts evaluating a test.
    maxWorkers: Math.min(4, availableParallelism()),
    // Credential and memory encryption derive keys with 600k PBKDF2 rounds, up to
    // a second each on a shared CI runner. Same limit as the gateway package.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    globals: true,
    environment: 'node',
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    setupFiles: ['src/test-setup.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov', 'html'],
      include: ['src/**/*.ts'],
      exclude: [
        'src/**/*.test.ts',
        'src/**/test-setup.ts',
        'src/**/index.ts',
        'src/**/types.ts',
        'src/**/*-types.ts',
        'src/**/test-helpers.ts',
        'src/services/audit-service.ts',
        'src/services/config-center.ts',
        'src/services/database-service.ts',
        'src/services/embedding-service.ts',
        'src/services/extension-service.ts',
        'src/services/goal-service.ts',
        'src/services/heartbeat-service.ts',
        'src/services/log-service.ts',
        'src/services/management-service.ts',
        'src/services/mcp-client-interface.ts',
        'src/services/message-bus.ts',
        'src/services/message-types.ts',
        'src/services/plan-service.ts',
        'src/services/plugin-service.ts',
        'src/services/provider-service.ts',
        'src/services/pulse-service.ts',
        'src/services/resource-service.ts',
        'src/services/session-service.ts',
        'src/services/tool-service.ts',
        'src/services/trigger-service.ts',
        'src/services/workflow-service.ts',
        'src/services/workspace-service.ts',
        'src/events/event-map.ts',
        'src/events/hook-map.ts',
        'src/channels/events.ts',
      ],
      thresholds: {
        statements: 80,
        branches: 80,
        functions: 80,
        lines: 80,
      },
    },
    typecheck: {
      enabled: true,
    },
  },
});
