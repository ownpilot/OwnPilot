import { test, expect } from '@playwright/test';

const empty = { provider: null, model: null, fallbackProvider: null, fallbackModel: null };
type Routing = { [Key in keyof typeof empty]: string | null };
const initial: Routing = { ...empty, provider: 'openai', model: 'model-a' };
function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}
const result = (routing: Routing, source: 'process' | 'channel') => ({
  routing,
  resolved: {
    ...routing,
    provider: routing.provider ?? 'openai',
    model: routing.model ?? 'model-a',
    source: Object.values(routing).some(Boolean) ? source : 'global',
  },
});

for (const width of [1440, 375]) {
  test(`routing saves preserve newer drafts and fallback can clear at ${width}px`, async ({
    page,
  }, testInfo) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setViewportSize({ width, height: 1000 });
    await page.addInitScript(() => localStorage.setItem('ownpilot:modelrouting:skipHome', 'true'));
    const routes: Record<string, Routing> = {
      chat: { ...initial },
      channel: { ...initial },
      channel_media: { ...initial },
      pulse: { ...empty, fallbackProvider: 'openai', fallbackModel: 'model-c' },
    };
    const channel: Record<string, Routing> = { default: { ...initial }, media: { ...initial } };
    const pendingChat = gate();
    const pendingMedia = gate();
    const writes: Array<{ key: string; model: string | null }> = [];
    await page.route('**/api/v1/models', (route) =>
      route.fulfill({
        json: {
          success: true,
          data: {
            configuredProviders: ['openai'],
            models: ['model-a', 'model-b', 'model-c'].map((id) => ({
              id,
              name: id,
              provider: 'openai',
            })),
          },
        },
      })
    );
    await page.route(/\/api\/v1\/model-routing(?:\/[^?]*)?(?:\?.*)?$/, async (route) => {
      const url = new URL(route.request().url());
      const rest = url.pathname.slice('/api/v1/model-routing'.length);
      let data: unknown;
      if (!rest)
        data = {
          routing: routes,
          resolved: Object.fromEntries(
            Object.entries(routes).map(([key, value]) => [key, result(value, 'process').resolved])
          ),
        };
      else if (rest === '/channels')
        data = {
          channels: [
            {
              pluginId: 'test-channel',
              name: 'Fixture channel',
              platform: 'telegram',
              status: 'connected',
              routing: channel.default,
              resolved: result(channel.default!, 'channel').resolved,
              mediaRouting: channel.media,
              mediaResolved: result(channel.media!, 'channel').resolved,
            },
          ],
        };
      else {
        const isChannel = rest.startsWith('/channels/');
        const key = isChannel ? (url.searchParams.get('kind') ?? 'default') : rest.slice(1);
        const store = isChannel ? channel : routes;
        if (route.request().method() === 'PUT') {
          const submitted = route.request().postDataJSON() as Routing;
          writes.push({ key, model: submitted.model });
          if (key === 'chat' && writes.filter((item) => item.key === key).length === 1)
            await pendingChat.promise;
          if (
            isChannel &&
            key === 'media' &&
            writes.filter((item) => item.key === key).length === 1
          )
            await pendingMedia.promise;
          store[key] = submitted;
        } else if (route.request().method() === 'DELETE') store[key] = { ...empty };
        data =
          route.request().method() === 'DELETE'
            ? { cleared: true }
            : result(store[key]!, isChannel ? 'channel' : 'process');
      }
      await route.fulfill({ json: { success: true, data } });
    });
    const card = (name: string) =>
      page
        .locator('div.rounded-xl.border')
        .filter({ has: page.getByRole('heading', { name, exact: true }) });
    try {
      await page.goto('/settings/model-routing');
      const chat = card('Web Chat');
      await chat.locator('select').nth(1).selectOption('model-b');
      await chat.getByRole('button', { name: 'Save', exact: true }).click();
      await expect.poll(() => writes.some((item) => item.key === 'chat')).toBe(true);
      await chat.locator('select').nth(1).selectOption('model-c');
      await expect(chat.getByRole('button', { name: 'Clear', exact: true })).toBeDisabled();
      const pulse = card('Pulse & Triggers');
      await expect(pulse.getByRole('button', { name: 'Clear', exact: true })).toBeVisible();
      await pulse.getByRole('button', { name: 'Clear', exact: true }).click();
      await expect(pulse.locator('select').nth(2)).toHaveValue('');
      pendingChat.release();
      await expect(chat.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
      await expect(chat.locator('select').nth(1)).toHaveValue('model-c');
      await chat.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(chat.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
      expect(writes.filter((item) => item.key === 'chat').map((item) => item.model)).toEqual([
        'model-b',
        'model-c',
      ]);

      const channelCard = card('Fixture channel');
      const media = channelCard.getByText('Media Messages', { exact: true }).locator('..');
      const text = channelCard.getByText('Messages', { exact: true }).locator('..');
      await media.locator('select').nth(1).selectOption('model-b');
      await media.getByRole('button', { name: 'Save', exact: true }).click();
      await expect.poll(() => writes.some((item) => item.key === 'media')).toBe(true);
      await media.locator('select').nth(1).selectOption('model-c');
      await expect(media.getByRole('button', { name: 'Clear', exact: true })).toBeDisabled();
      await text.locator('select').nth(1).selectOption('model-b');
      await text.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(text.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
      pendingMedia.release();
      await expect(media.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
      await expect(media.locator('select').nth(1)).toHaveValue('model-c');
      const capture = testInfo.outputPath('preserved-routing-draft.png');
      await page.screenshot({ path: capture });
      await testInfo.attach('preserved-routing-draft', { path: capture, contentType: 'image/png' });
      await media.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(media.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
      expect(writes.filter((item) => item.key === 'media').map((item) => item.model)).toEqual([
        'model-b',
        'model-c',
      ]);
      expect(errors).toEqual([]);
    } finally {
      pendingChat.release();
      pendingMedia.release();
    }
  });
}
