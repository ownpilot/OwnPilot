import { test, expect, type Page, type Request } from '@playwright/test';

const providers = ['fixture-a', 'fixture-b'].map((provider) => ({
  provider,
  oauthCapable: true,
  oauthReady: true,
}));
const configuration = (provider: string) => ({
  clientId: `stored-${provider}`,
  deviceCodeUrl: 'https://auth.example/device',
  tokenUrl: 'https://auth.example/token',
  scopes: ['models'],
});
function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}
const row = (page: Page, provider: string) =>
  page.locator('main li').filter({ has: page.getByText(provider, { exact: true }) });
const code = (provider: string) => `CODE-${provider}`;
const started = (provider: string) => ({
  provider,
  userCode: code(provider),
  verificationUri: 'https://auth.example/verify',
  expiresIn: 300,
  interval: 1,
});
const bodyProvider = (request: Request) => request.postDataJSON()?.provider as string;
async function installPopupBoundary(page: Page) {
  await page.addInitScript(() => {
    localStorage.removeItem('ownpilot:apikeys:skipHome');
    const opened: string[] = [];
    Object.defineProperty(window, '__authReviewOpened', { value: opened });
    window.open = (url) => {
      opened.push(String(url));
      return null;
    };
  });
}
const opened = (page: Page) =>
  page.evaluate(
    () => (window as typeof window & { __authReviewOpened: string[] }).__authReviewOpened
  );

for (const width of [1440, 375]) {
  test(`cancelled OAuth poll cannot replace the next flow at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await page.clock.install();
    await installPopupBoundary(page);
    const pending = gate();
    const counts: Record<string, number> = {};
    let aborted = false;
    let handled = false;
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('requestfailed', (request) => {
      if (request.url().endsWith('/oauth/device/poll') && bodyProvider(request) === 'fixture-a')
        aborted = true;
    });
    await page.route('**/api/v1/provider-auth/providers', (route) =>
      route.fulfill({ json: { success: true, data: { providers } } })
    );
    await page.route('**/api/v1/provider-auth/oauth/device/start', (route) =>
      route.fulfill({ json: { success: true, data: started(bodyProvider(route.request())) } })
    );
    await page.route('**/api/v1/provider-auth/oauth/device/poll', async (route) => {
      const provider = bodyProvider(route.request());
      counts[provider] = (counts[provider] ?? 0) + 1;
      if (provider === 'fixture-a') {
        await pending.promise;
        if (!aborted)
          await route.fulfill({
            json: {
              success: true,
              data: { provider, status: 'success', method: 'oauth2_device_code' },
            },
          });
        handled = true;
      } else
        await route.fulfill({
          json: { success: true, data: { provider, status: 'pending', intervalSec: 1 } },
        });
    });
    try {
      await page.goto('/settings/api-keys?tab=oauth');
      await row(page, 'fixture-a').getByRole('button', { name: 'Sign in', exact: true }).click();
      await expect(page.getByText(code('fixture-a'), { exact: true })).toBeVisible();
      await page.clock.runFor(1000);
      await expect.poll(() => counts['fixture-a']).toBe(1);
      await page.locator('main').getByRole('button', { name: 'Cancel', exact: true }).click();
      await row(page, 'fixture-b').getByRole('button', { name: 'Sign in', exact: true }).click();
      await expect(page.getByText(code('fixture-b'), { exact: true })).toBeVisible();
      pending.release();
      await expect.poll(() => handled).toBe(true);
      await page.clock.runFor(100);
      await expect(page.getByText(code('fixture-b'), { exact: true })).toBeVisible();
      await page.clock.runFor(2000);
      await expect.poll(() => counts['fixture-b'] ?? 0).toBeGreaterThan(0);
      expect(counts['fixture-a']).toBe(1);
      expect(await opened(page)).toHaveLength(2);
      await page.locator('main').getByRole('button', { name: 'Cancel', exact: true }).click();
      expect(errors).toEqual([]);
    } finally {
      pending.release();
    }
  });

  test(`retired OAuth start cannot open a verification tab at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await page.clock.install();
    await installPopupBoundary(page);
    const pending = gate();
    let aborted = false;
    let handled = false;
    const polls: string[] = [];
    page.on('requestfailed', (request) => {
      if (request.url().endsWith('/oauth/device/start') && bodyProvider(request) === 'fixture-a')
        aborted = true;
    });
    await page.route('**/api/v1/provider-auth/providers', (route) =>
      route.fulfill({ json: { success: true, data: { providers } } })
    );
    await page.route('**/api/v1/provider-auth/oauth/device/start', async (route) => {
      const provider = bodyProvider(route.request());
      if (provider === 'fixture-a') {
        await pending.promise;
        if (!aborted) await route.fulfill({ json: { success: true, data: started(provider) } });
        handled = true;
      } else await route.fulfill({ json: { success: true, data: started(provider) } });
    });
    await page.route('**/api/v1/provider-auth/oauth/device/poll', (route) => {
      const provider = bodyProvider(route.request());
      polls.push(provider);
      return route.fulfill({
        json: { success: true, data: { provider, status: 'pending', intervalSec: 1 } },
      });
    });
    try {
      await page.goto('/settings/api-keys?tab=oauth');
      await row(page, 'fixture-a').getByRole('button', { name: 'Sign in', exact: true }).click();
      await page.locator('main').getByRole('button', { name: 'API Keys', exact: true }).click();
      await expect(
        page.locator('main').getByRole('button', { name: 'Sign in', exact: true })
      ).toHaveCount(0);
      pending.release();
      await expect.poll(() => handled).toBe(true);
      await page.clock.runFor(100);
      expect(await opened(page)).toHaveLength(0);
      await page
        .locator('main')
        .getByRole('button', { name: 'OAuth Sign-in', exact: true })
        .click();
      await row(page, 'fixture-b').getByRole('button', { name: 'Sign in', exact: true }).click();
      await expect(page.getByText(code('fixture-b'), { exact: true })).toBeVisible();
      await page.clock.runFor(1000);
      await expect.poll(() => polls.includes('fixture-b')).toBe(true);
      expect(polls).not.toContain('fixture-a');
      expect(await opened(page)).toHaveLength(1);
      await page.locator('main').getByRole('button', { name: 'Cancel', exact: true }).click();
    } finally {
      pending.release();
    }
  });

  test(`OAuth config load and clear keep newer drafts at ${width}px`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 });
    await installPopupBoundary(page);
    const firstRead = gate();
    const clear = gate();
    const refresh = gate();
    const save = gate();
    let reads = 0;
    let clears = 0;
    let refreshing = false;
    let refreshStarted = false;
    const writes: string[] = [];
    await page.route('**/api/v1/provider-auth/providers', async (route) => {
      if (refreshing) {
        refreshStarted = true;
        await refresh.promise;
      }
      await route.fulfill({ json: { success: true, data: { providers } } });
    });
    await page.route('**/api/v1/provider-auth/config/*', async (route) => {
      const provider = decodeURIComponent(
        new URL(route.request().url()).pathname.split('/').at(-1)!
      );
      if (route.request().method() === 'GET') {
        if (provider === 'fixture-a' && ++reads === 1) await firstRead.promise;
        await route.fulfill({
          json: { success: true, data: { provider, override: configuration(provider) } },
        });
      } else if (route.request().method() === 'DELETE') {
        clears++;
        await clear.promise;
        await route.fulfill({ json: { success: true, data: { provider, cleared: true } } });
      } else {
        writes.push(route.request().postDataJSON().clientId);
        if (writes.length === 1) await save.promise;
        await route.fulfill({
          json: { success: true, data: { provider, override: route.request().postDataJSON() } },
        });
      }
    });
    try {
      await page.goto('/settings/api-keys?tab=oauth');
      await row(page, 'fixture-a').getByRole('button', { name: 'Configure', exact: true }).click();
      await page.getByLabel('Client ID', { exact: true }).fill('typed-before-read');
      await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
      await expect(
        page.getByRole('button', { name: 'Clear override', exact: true })
      ).toBeDisabled();
      firstRead.release();
      await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
      await expect(page.getByLabel('Client ID', { exact: true })).toHaveValue('typed-before-read');
      await expect(page.getByLabel('Token URL', { exact: true })).toHaveValue(
        configuration('fixture-a').tokenUrl
      );
      await page.getByRole('button', { name: 'Clear override', exact: true }).click();
      await expect.poll(() => clears).toBe(1);
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();
      await row(page, 'fixture-b').getByRole('button', { name: 'Configure', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
      await page.getByLabel('Client ID', { exact: true }).fill('draft-b');
      refreshing = true;
      clear.release();
      await expect.poll(() => refreshStarted).toBe(true);
      await expect(
        page.getByRole('heading', { name: 'OAuth app config — fixture-b', exact: true })
      ).toBeVisible();
      await expect(page.getByLabel('Client ID', { exact: true })).toHaveValue('draft-b');
      refreshing = false;
      refresh.release();
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect.poll(() => writes.length).toBe(1);
      await page.getByLabel('Client ID', { exact: true }).fill('newer-draft-b');
      save.release();
      await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
      await expect(page.getByLabel('Client ID', { exact: true })).toHaveValue('newer-draft-b');
      const capture = testInfo.outputPath('preserved-oauth-config.png');
      await page.screenshot({ path: capture });
      await testInfo.attach('preserved-oauth-config', { path: capture, contentType: 'image/png' });
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(
        page.getByRole('heading', { name: 'OAuth app config — fixture-b', exact: true })
      ).toHaveCount(0);
      expect(writes).toEqual(['draft-b', 'newer-draft-b']);
    } finally {
      firstRead.release();
      clear.release();
      refresh.release();
      save.release();
    }
  });
}
