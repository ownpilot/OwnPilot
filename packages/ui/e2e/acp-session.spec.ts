import { expect, test } from '@playwright/test';

// Exercise the real session UI without launching a provider or spending model credits.
test('ACP keeps turns distinct while streaming and after returning from the phone session list', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 640 });
  const session = {
    id: 'acp-fixture',
    provider: 'wrongstack',
    displayName: 'WrongStack',
    mode: 'auto',
    acpEnabled: true,
    state: 'completed',
    prompt: 'First question',
    cwd: '/work',
    startedAt: new Date().toISOString(),
  };
  const messages = [
    { role: 'user', content: session.prompt, timestamp: session.startedAt },
    { role: 'assistant', content: 'First reply', timestamp: session.startedAt },
  ];
  await page.route('**/api/v1/coding-agents/sessions', (route) =>
    route.fulfill({ json: { success: true, data: [session] } })
  );
  let emit!: (type: string, payload: Record<string, unknown>) => void;
  await page.routeWebSocket('**/ws', (socket) => {
    emit = (type, payload) =>
      socket.send(JSON.stringify({ type, payload: { sessionId: session.id, ...payload } }));
    socket.onMessage((raw) => {
      const event = JSON.parse(String(raw));
      if (event.type === 'coding-agent:subscribe' && event.payload.sessionId === session.id)
        emit('coding-agent:acp:snapshot', {
          acpEnabled: true,
          messages,
          toolCalls: [],
          plan: null,
        });
    });
  });
  await page.route('**/coding-agents/sessions/acp-fixture/acp/prompt', (route) => {
    const { prompt } = route.request().postDataJSON();
    messages.push(
      { role: 'user', content: prompt, timestamp: session.startedAt },
      { role: 'assistant', content: 'Checking files', timestamp: session.startedAt },
      { role: 'assistant', content: 'Second reply', timestamp: session.startedAt }
    );
    emit('coding-agent:acp:message', { role: 'user', content: prompt });
    emit('coding-agent:acp:message', {
      role: 'assistant',
      content: { type: 'text', text: 'Checking files' },
    });
    for (const text of ['Second', ' reply'])
      emit('coding-agent:acp:message', {
        role: 'assistant',
        startsMessage: text === 'Second',
        content: { type: 'text', text },
      });
    return route.fulfill({
      json: { success: true, data: { stopReason: 'end_turn', output: 'Second reply' } },
    });
  });
  await page.goto('/agents/code');
  const card = page.locator('main [role=button]').filter({ hasText: session.prompt });
  await card.click();
  const reply = page.getByText('First reply', { exact: true });
  await expect(reply).toBeVisible();
  const input = page.getByPlaceholder('Send follow-up prompt...');
  await expect(input).toBeInViewport();
  await input.fill('Second question');
  await input.press('Enter');
  const second = page.getByText('Second reply', { exact: true });
  await expect(second).toBeVisible();
  await expect(page.getByText('Checking files', { exact: true })).toBeVisible();
  await expect(reply).toBeVisible();
  await page.getByRole('button', { name: /All sessions/ }).click();
  await card.click();
  await expect(second).toBeVisible();
  await expect(page.getByText('Checking files', { exact: true })).toBeVisible();
  await expect(reply).toBeVisible();
  await expect(page.getByText('Second question', { exact: true })).toHaveCount(1);
  emit('coding-agent:session:state', { state: 'completed', acpClosed: true });
  await expect(page.getByText(/This session has ended/)).toBeVisible();
  await expect(input).toHaveCount(0);
  await expect(second).toBeVisible();
  emit('coding-agent:session:state', {
    state: 'failed',
    error: 'ACP turn timed out after 5000ms',
    acpClosed: true,
  });
  await expect(page.getByRole('alert').filter({ hasText: 'ACP turn timed out' })).toBeVisible();
  expect(
    await page.locator('main').evaluate((el) => el.scrollWidth - el.clientWidth)
  ).toBeLessThanOrEqual(1);
});

test('ACP history opens older saved turns on a phone without an active agent', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  const reply = {
    id: 'saved',
    provider: 'wrongstack',
    prompt: 'Earlier question',
    output: 'A'.repeat(260),
    success: false,
    error: 'Agent stopped',
    durationMs: 500,
    createdAt: '2026-01-03T10:00:00Z',
  };
  for (const path of ['sessions', 'status']) {
    await page.route('**/api/v1/coding-agents/' + path, (route) =>
      route.fulfill({ json: { success: true, data: [] } })
    );
  }
  await page.route('**/api/v1/coding-agents/results?*', (route) => {
    const params = new URL(route.request().url()).searchParams;
    const older = params.get('offset') === '20';
    const data = older
      ? [reply]
      : Array.from({ length: 20 }, (_, i) => ({
          ...reply,
          id: String(i),
          prompt: 'Recent task ' + i,
        }));
    return route.fulfill({
      json: {
        success: true,
        data: { data, pagination: { page: older ? 2 : 1, limit: 20, total: 21, totalPages: 2 } },
      },
    });
  });
  await page.goto('/agents/code');
  await page.getByRole('button', { name: 'History (21)' }).click();
  await page.getByRole('button', { name: 'Older', exact: true }).click();
  await page.getByRole('button', { name: /Earlier question/ }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Agent stopped')).toBeVisible();
  await expect(dialog.locator('pre')).toHaveText(reply.output);
  expect(
    await dialog.locator('pre').evaluate((el) => el.scrollWidth - el.clientWidth)
  ).toBeLessThanOrEqual(1);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await page.getByRole('button', { name: 'Newer', exact: true }).click();
  await expect(page.getByText('Recent task 0', { exact: true })).toBeVisible();
});
