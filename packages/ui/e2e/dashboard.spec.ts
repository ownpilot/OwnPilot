import { test, expect } from '@playwright/test';
import { STORAGE_KEYS } from '../src/constants/storage-keys';

test('dashboard keyboard navigation and refresh work with the real gateway', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/dashboard');
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
  const overview = page.getByRole('tab', { name: 'Overview', exact: true });
  await expect(overview).toHaveAttribute('aria-selected', 'true');
  await overview.focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Agents', exact: true })).toHaveAttribute(
    'aria-selected',
    'true'
  );
  await page.keyboard.press('End');
  await expect(page.getByRole('tab', { name: 'Extensions', exact: true })).toBeFocused();
  await page.keyboard.press('Home');
  await expect(overview).toBeFocused();
  const refreshed = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === '/api/v1/summary' && response.status() === 200
  );
  await page.getByRole('button', { name: 'Refresh dashboard' }).click();
  await refreshed;
  await expect(page.getByRole('button', { name: 'Refresh dashboard' })).toBeEnabled();
  // The sidebar starts as a compact rail; the recent list is in the expanded one.
  await page.getByRole('button', { name: 'Expand quick access' }).click();
  await expect(page.getByTestId('sidebar-recents-search')).toHaveAttribute(
    'placeholder',
    'Search…'
  );
});

test('mobile dashboard tabs and chat actions remain reachable', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/dashboard');
  await page.getByRole('tab', { name: 'Extensions', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Extensions', exact: true })).toHaveAttribute(
    'aria-selected',
    'true'
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('link', { name: 'Open chat' }).click();
  await expect(page.locator('main textarea')).toBeVisible();
  const action = page.getByTitle('Start a new chat', { exact: true });
  await expect(action).toBeVisible();
  const bounds = await action.boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(375);
  await page.getByRole('button', { name: 'Choose provider and model' }).click();
  await expect(page.getByRole('button', { name: 'Choose provider and model' })).toHaveAttribute(
    'aria-expanded',
    'true'
  );
  expect(errors).toEqual([]);
});

for (const width of [1440, 375]) {
  test(`briefing model selection owns one stream at ${width}px`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setViewportSize({ width, height: 900 });
    await page.addInitScript(
      ({ key }) => {
        localStorage.setItem(
          key,
          JSON.stringify({
            provider: 'openai',
            providerName: 'OpenAI',
            model: 'model-a',
            modelName: 'Model A',
          })
        );
      },
      { key: STORAGE_KEYS.BRIEFING_MODEL }
    );
    const makeBriefing = (summary: string) => ({
      id: summary,
      summary,
      priorities: [],
      insights: [],
      suggestedFocusAreas: [],
      generatedAt: '2026-10-23T08:00:00Z',
      expiresAt: '2026-10-23T09:00:00Z',
      modelUsed: 'model-b',
      cached: false,
    });
    // Keep real panel/auth/summary wiring; only provider I/O is a bounded fixture.
    await page.route('**/api/v1/providers', (route) =>
      route.fulfill({
        json: {
          success: true,
          data: {
            providers: [{ id: 'openai', name: 'OpenAI', isConfigured: true, isEnabled: true }],
          },
        },
      })
    );
    await page.route('**/api/v1/models', (route) =>
      route.fulfill({
        json: {
          success: true,
          data: {
            models: [
              { id: 'model-a', name: 'Model A', provider: 'openai' },
              { id: 'model-b', name: 'Model B', provider: 'openai' },
            ],
            configuredProviders: ['openai'],
          },
        },
      })
    );
    let cachedReads = 0;
    await page.route(/\/api\/v1\/dashboard\/briefing(?:\?.*)?$/, (route) => {
      cachedReads++;
      return route.fulfill({
        json: { success: true, data: { aiBriefing: makeBriefing('Cached briefing fixture') } },
      });
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const selections: unknown[] = [];
    await page.route(/\/api\/v1\/dashboard\/briefing\/stream(?:\?.*)?$/, async (route) => {
      selections.push(route.request().postDataJSON());
      await gate;
      await route.fulfill({
        contentType: 'text/event-stream',
        body: `data: ${JSON.stringify({ type: 'complete', briefing: makeBriefing('Selected Model B result') })}\n\n`,
      });
    });
    try {
      await page.goto('/dashboard');
      await expect(page.getByText('Cached briefing fixture', { exact: true })).toBeVisible();
      // React's development double mount reads the cache twice, so compare with the
      // count before the change: choosing a model must not read it again.
      const initialReads = cachedReads;
      await page.getByTitle('Change AI model', { exact: true }).click();
      await page.getByRole('button', { name: 'Model B model-b', exact: true }).click();
      await expect(page.getByText('generating...', { exact: true })).toBeVisible();
      await expect.poll(() => selections.length).toBe(1);
      expect(selections).toEqual([{ provider: 'openai', model: 'model-b' }]);
      release();
      await expect(page.getByText('Selected Model B result', { exact: true })).toBeVisible();
      expect(cachedReads).toBe(initialReads);
      expect(selections).toHaveLength(1);
      expect(errors).toEqual([]);
    } finally {
      release();
    }
  });
}
