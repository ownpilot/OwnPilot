import { defineConfig } from '@playwright/test';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const authFile = path.join(__dirname, 'playwright/.auth/user.json');
const baseURL = process.env.OWNPILOT_E2E_BASE_URL || 'http://localhost:8199';

export default defineConfig({
  testDir: './e2e',
  timeout: 30000,
  retries: 0,
  use: {
    baseURL,
    // Headed locally for debugging, but headless in CI — CI runners have no
    // X server, so a headed launch crashes with "platform failed to initialize".
    headless: !!process.env.CI,
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  projects: [
    {
      name: 'setup',
      testMatch: /auth\.setup\.ts/,
    },
    {
      name: 'chromium',
      testIgnore: /(dashboard|provider-settings|model-routing|provider-auth)\.spec\.ts/,
      use: {
        browserName: 'chromium',
        storageState: authFile,
      },
      dependencies: ['setup'],
    },
    {
      name: 'panel-smoke',
      testMatch: /(dashboard|provider-settings|model-routing|provider-auth)\.spec\.ts/,
      use: {
        browserName: 'chromium',
        ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}),
        storageState: authFile,
      },
      dependencies: ['setup'],
    },
  ],
  webServer: {
    command: `pnpm exec vite --host 127.0.0.1 --port ${new URL(baseURL).port || '8199'}`,
    url: baseURL,
    reuseExistingServer: true,
    timeout: 15000,
  },
});
