import { test, expect, type Page } from '@playwright/test';

const providers = [
  { id: 'openai', name: 'OpenAI', type: 'openai', baseUrl: 'https://first.example/v1' },
  { id: 'anthropic', name: 'Anthropic', type: 'anthropic', baseUrl: 'https://second.example/v1' },
].map((provider) => ({
  ...provider,
  isConfigured: true,
  isEnabled: true,
  hasOverride: true,
  modelCount: 2,
  features: { vision: true, toolUse: true, streaming: true, jsonMode: true, systemMessage: true },
}));
const config = (id: string) => ({
  userOverride: {
    providerType: id,
    baseUrl: `https://${id}.example/v1`,
    notes: `${id} saved notes`,
    isEnabled: true,
    billingType: 'pay-per-use',
  },
  baseConfig: {},
});
const gate = () => {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
};
const edit = (page: Page, name: string) =>
  page
    .locator('div.rounded-lg.border')
    .filter({ has: page.getByRole('heading', { name, exact: true }) })
    .getByTitle('Edit provider settings', { exact: true });
const notes = (page: Page) => page.getByPlaceholder('Optional notes about this configuration...');
// Response completion followed by a paint boundary lets the real rendered UI
// consume the released response. The unit regressions gate exact Promise order.
const paint = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );

for (const width of [1440, 375]) {
  test(`provider edits survive old requests and refresh failure at ${width}px`, async ({
    page,
  }, testInfo) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setViewportSize({ width, height: 1000 });
    const firstConfig = gate();
    const oldSave = gate();
    let firstConfigReads = 0;
    let saves = 0;
    let failRefresh = false;
    let listReads = 0;
    // Provider I/O is a controlled fixture; panel/auth/navigation use the gateway.
    await page.route('**/api/v1/providers', async (route) => {
      listReads++;
      await route.fulfill(
        failRefresh
          ? {
              status: 503,
              json: {
                success: false,
                error: { code: 'SERVICE_UNAVAILABLE', message: 'Fixture refresh offline' },
              },
            }
          : { json: { success: true, data: { providers, total: providers.length } } }
      );
    });
    await page.route('**/api/v1/providers/*/config', async (route) => {
      const id = new URL(route.request().url()).pathname.split('/').at(-2)!;
      if (route.request().method() === 'PUT') {
        saves++;
        expect(id).toBe('openai');
        expect(route.request().postDataJSON().notes).toBe('Submitted OpenAI values');
        await oldSave.promise;
        await route.fulfill({ json: { success: true, data: {} } });
      } else {
        if (id === 'openai' && ++firstConfigReads === 1) await firstConfig.promise;
        await route.fulfill({ json: { success: true, data: config(id) } });
      }
    });
    try {
      await page.goto('/settings/providers');
      const staleResponse = page.waitForResponse(
        (response) =>
          response.request().method() === 'GET' &&
          new URL(response.url()).pathname.endsWith('/providers/openai/config')
      );
      await edit(page, 'OpenAI').click();
      await expect.poll(() => firstConfigReads).toBe(1);
      await edit(page, 'Anthropic').click();
      await expect(
        page.getByRole('heading', { name: 'Edit Provider: Anthropic', exact: true })
      ).toBeVisible();
      firstConfig.release();
      await (await staleResponse).finished();
      await paint(page);
      await expect(
        page.getByRole('heading', { name: 'Edit Provider: Anthropic', exact: true })
      ).toBeVisible();
      await expect(notes(page)).toHaveValue('anthropic saved notes');
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();

      await edit(page, 'OpenAI').click();
      await notes(page).fill('Submitted OpenAI values');
      await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
      await expect.poll(() => saves).toBe(1);
      await expect(
        page.getByRole('button', { name: 'Reset to Default', exact: true })
      ).toBeDisabled();
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();
      await edit(page, 'Anthropic').click();
      await notes(page).fill('Unsaved Anthropic draft stays here');
      await expect(page.getByRole('button', { name: 'Save Changes', exact: true })).toBeEnabled();
      failRefresh = true;
      const saved = page.waitForResponse(
        (response) =>
          response.request().method() === 'PUT' &&
          new URL(response.url()).pathname.endsWith('/providers/openai/config')
      );
      oldSave.release();
      await (await saved).finished();
      const refreshWarning = page
        .getByRole('alert')
        .filter({ hasText: 'Showing previously loaded data' });
      await expect(refreshWarning).toContainText('Failed to load providers');
      await expect(
        page.getByRole('heading', { name: 'Edit Provider: Anthropic', exact: true })
      ).toBeVisible();
      await expect(notes(page)).toHaveValue('Unsaved Anthropic draft stays here');
      const capture = testInfo.outputPath('preserved-provider-draft.png');
      await page.screenshot({ path: capture });
      await testInfo.attach('preserved-provider-draft', {
        path: capture,
        contentType: 'image/png',
      });
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(
        page.getByRole('heading', { name: 'Configured Providers (2)', exact: true })
      ).toBeVisible();
      failRefresh = false;
      const readsBeforeRetry = listReads;
      await page.getByRole('button', { name: 'Try Again', exact: true }).click();
      await expect(refreshWarning).toHaveCount(0);
      await expect.poll(() => listReads).toBe(readsBeforeRetry + 1);
      expect(errors).toEqual([]);
    } finally {
      firstConfig.release();
      oldSave.release();
    }
  });

  test(`provider activation is exclusive per provider at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    let stored = providers.map((provider) => ({ ...provider }));
    const pending = gate();
    const activations: Array<{ id: string; enabled: boolean }> = [];
    let configReads = 0;
    await page.route('**/api/v1/providers', (route) =>
      route.fulfill({ json: { success: true, data: { providers: stored, total: stored.length } } })
    );
    await page.route('**/api/v1/providers/*/toggle', async (route) => {
      const id = new URL(route.request().url()).pathname.split('/').at(-2)!;
      const { enabled } = route.request().postDataJSON();
      activations.push({ id, enabled });
      if (id === 'openai') await pending.promise;
      stored = stored.map((provider) =>
        provider.id === id ? { ...provider, isEnabled: enabled } : provider
      );
      await route.fulfill({ json: { success: true, data: {} } });
    });
    await page.route('**/api/v1/providers/*/config', (route) => {
      configReads++;
      return route.fulfill({ json: { success: true, data: config('openai') } });
    });
    const card = (name: string) =>
      page
        .locator('div.rounded-lg.border')
        .filter({ has: page.getByRole('heading', { name, exact: true }) });
    const toggle = (name: string) => card(name).getByTitle(/Click to/);
    try {
      await page.goto('/settings/providers');
      const bounds = await toggle('OpenAI').boundingBox();
      expect(bounds).not.toBeNull();
      await toggle('OpenAI').click();
      await expect.poll(() => activations.length).toBe(1);
      // A second real pointer click is ignored by the pending disabled control.
      await page.mouse.click(bounds!.x + bounds!.width / 2, bounds!.y + bounds!.height / 2);
      await paint(page);
      expect(activations.filter((item) => item.id === 'openai')).toHaveLength(1);
      await expect(toggle('OpenAI')).toBeDisabled();
      await expect(edit(page, 'OpenAI')).toBeDisabled();
      expect(configReads).toBe(0);
      await expect(toggle('Anthropic')).toBeEnabled();
      await toggle('Anthropic').click();
      await expect(toggle('Anthropic')).toHaveAttribute('title', 'Disabled - Click to enable');
      await expect(toggle('OpenAI')).toBeDisabled();
      pending.release();
      await expect(toggle('OpenAI')).toHaveAttribute('title', 'Disabled - Click to enable');
      await expect(toggle('OpenAI')).toBeEnabled();
      await expect(edit(page, 'OpenAI')).toBeEnabled();
      expect(activations).toEqual([
        { id: 'openai', enabled: false },
        { id: 'anthropic', enabled: false },
      ]);
      expect(errors).toEqual([]);
    } finally {
      pending.release();
    }
  });
}
