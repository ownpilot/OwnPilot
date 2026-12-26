import { defineConfig } from 'vitest/config';
import { availableParallelism } from 'node:os';
import { resolve } from 'node:path';

export default defineConfig({
  // Note: Previously, an alias collapsed @ownpilot/core/* sub-path imports
  // onto the barrel so that vi.mock('@ownpilot/core') would intercept all
  // sub-path imports. This is no longer needed — all test files now use
  // sub-path-specific vi.mock() calls (e.g. vi.mock('@ownpilot/core/services')).
  // Keeping the alias would cause multiple sub-path mocks to collide on the
  // same resolved module. See docs/ADR/vi-mock-sub-path-alignment.md.
  test: {
    fsModuleCachePath: resolve(import.meta.dirname, 'node_modules/.vitest-cache'),
    maxWorkers: Math.min(4, availableParallelism()),
    globals: true,
    environment: 'node',
    include: ['src/**/*.test.ts'],
    setupFiles: ['src/test-setup.ts'],
    // A test that forgets to mock a repository must fail here as it does in CI,
    // and must never reach the development database on this computer.
    env: { DATABASE_URL: 'postgresql://test@127.0.0.1:1/unreachable' },
    // 30s, not 15s. Several suites here are import-bound rather than slow:
    // they pull in real module graphs (e.g. shutdown-cleanup dynamically
    // imports every service resetter; health.test.ts imports the app). Run
    // alone they finish in ~5s, but under full-suite parallelism across 470
    // files the aggregate import cost (~590s) means a single test's *import*
    // can exhaust a 15s budget. At 15s the suite flaked ~2 files per full run,
    // which blocks releases (release.yml runs the suite fresh, uncached) for
    // no real defect. The timeout is a load assumption, not a quality signal.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      exclude: [
        '**/*.test.ts',
        '**/test-setup.ts',
        '**/test-helpers.ts',
        'dist/**',
        '**/types.ts',
        '**/index.ts',
        '**/*.d.ts',
        '**/vitest.config.ts',
        'scripts/**',
        '**/seed-database.ts',
        '**/plans-seed.ts',
        'src/db/seeds/**',
        'src/services/log.ts',
        'src/app.ts',
        'src/server.ts',
        'src/boot.ts',
        'src/channels/plugins/telegram/telegram-api.ts',
        'src/middleware/audit.ts',
        // Pure re-export barrel files — no logic to cover
        'src/routes/extensions.ts',
        'src/routes/custom-tools.ts',
        'src/routes/database.ts',
        'src/routes/model-configs.ts',
        'src/routes/workspaces.ts',
      ],
      // Ratchet, not aspiration. Measured 2026-08-12 on 471 files / 17922
      // tests: statements 85.55, branches 77.04, functions 86.37, lines 86.40.
      // The gate sits ~2 points below each so ordinary churn does not trip it,
      // while a real regression does. Raise these as coverage rises — never
      // lower them to make a build pass.
      //
      // Until now coverage was measured here and gated nowhere, so 173k LOC of
      // routes, services and repositories could regress silently. `core` has
      // had thresholds since it was written; this brings gateway in line.
      thresholds: {
        statements: 83,
        branches: 75,
        functions: 84,
        lines: 84,
      },
    },
    typecheck: {
      enabled: true,
    },
  },
});
