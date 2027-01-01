import { test, expect, type Page } from '@playwright/test';
import { ALL_NAV_ITEMS } from '../src/constants/nav-items';

const PATHS = [...new Set([...ALL_NAV_ITEMS.map((item) => item.to), '/event-monitor'])];

/** What somebody with a phone could not see or reach on this page. */
async function layoutProblems(page: Page): Promise<string[]> {
  // Fonts differ between systems. With a wide one, a row that only just fits fails everywhere.
  await page.addStyleTag({
    content: `:not(code, pre, .font-mono) { font-family: Verdana, 'DejaVu Sans', sans-serif !important }`,
  });
  return page.evaluate(() => {
    const width = window.innerWidth;
    const problems = new Set<string>();
    const name = (el: Element) => {
      const label =
        el.getAttribute('aria-label') ||
        el.getAttribute('title') ||
        el.getAttribute('placeholder') ||
        el.textContent?.trim().replace(/\s+/g, ' ') ||
        '';
      return `<${el.tagName.toLowerCase()} class="${(el.getAttribute('class') ?? '').slice(0, 60)}"> ${label.slice(0, 40)}`;
    };
    const ancestors = (el: Element) => {
      const found: Element[] = [];
      for (let up = el.parentElement; up; up = up.parentElement) found.push(up);
      return found;
    };
    const overflowX = (el: Element) => getComputedStyle(el).overflowX;
    const scrollsSideways = (el: Element) =>
      /auto|scroll/.test(overflowX(el)) && el.scrollWidth > el.clientWidth;

    const root = document.scrollingElement!;
    if (root.scrollWidth > width) problems.add(`the page is ${root.scrollWidth}px wide`);
    const main = document.querySelector('main')!;
    // Only a list that is meant to scroll up and down, not a table or a row of tabs.
    for (const el of [main, ...main.querySelectorAll('.overflow-y-auto')]) {
      if (el.scrollWidth > el.clientWidth + 1 && !el.matches('.overflow-x-auto')) {
        problems.add(`${el.scrollWidth}px of content in ${el.clientWidth}px: ${name(el)}`);
      }
    }

    for (const el of main.querySelectorAll(
      'button, a[href], input, select, textarea, [role=tab]'
    )) {
      const box = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      if (style.visibility === 'hidden' || !box.width || !box.height) continue;
      const around = ancestors(el);
      if (around.some(scrollsSideways)) continue;
      const clip = around.filter((up) => overflowX(up) !== 'visible');
      const left = Math.max(0, ...clip.map((up) => up.getBoundingClientRect().left));
      const right = Math.min(width, ...clip.map((up) => up.getBoundingClientRect().right));
      if (box.right > right + 1 || box.left < left - 1) {
        problems.add(
          `cut off (${Math.round(box.left)}-${Math.round(box.right)} in ${Math.round(left)}-${Math.round(right)}): ${name(el)}`
        );
      }
    }

    // An area that scrolls, but that got no height from the layout.
    for (const el of main.querySelectorAll('*')) {
      const style = getComputedStyle(el);
      if (!/auto|scroll|hidden/.test(style.overflowY) || style.webkitLineClamp !== 'none') continue;
      const box = el.getBoundingClientRect();
      if (box.width > 40 && el.clientHeight < 40 && el.scrollHeight > el.clientHeight + 40) {
        problems.add(`${el.clientHeight}px high for ${el.scrollHeight}px of content: ${name(el)}`);
      }
      // A column of the desktop layout that was squeezed
      if (box.height > 100 && box.width < 100 && el.scrollWidth > el.clientWidth + 20) {
        problems.add(`${el.clientWidth}px wide for ${el.scrollWidth}px of content: ${name(el)}`);
      }
    }
    return [...problems];
  });
}

test.use({ viewport: { width: 360, height: 640 }, hasTouch: true });

test.describe('every page of the menu fits a phone', () => {
  for (const path of PATHS) {
    test(path, async ({ page }) => {
      await page.goto(path);
      await page.waitForLoadState('networkidle');
      await expect(page.locator('main')).toContainText(/\w/);
      expect(await layoutProblems(page)).toEqual([]);
    });
  }
});

test('the MCP page fits a phone while it loads', async ({ page }) => {
  let answer = () => {};
  const held = new Promise<void>((resolve) => (answer = resolve));
  await page.route('**/api/v1/mcp/serve/info', async (route) => {
    await held;
    await route.continue();
  });
  await page.goto('/settings/mcp-servers');
  await expect(page.locator('main .animate-pulse')).toBeVisible();
  expect(await layoutProblems(page)).toEqual([]);
  answer();
  await expect(page.getByRole('heading', { name: 'OwnPilot MCP Server' })).toBeVisible();
});

test('the files of a skill can be read and changed on a phone', async ({ page }) => {
  const file = 'references/a-rather-long-name-of-a-file-with-many-words-in-it.md';
  const files = '**/api/v1/extensions/a-skill/files';
  await page.route('**/api/v1/extensions/a-skill', (route) =>
    route.fulfill({ json: { success: true, data: { package: { name: 'A skill' } } } })
  );
  await page.route(files, (route) =>
    route.fulfill({
      json: {
        success: true,
        data: {
          skillDir: '/s',
          manifestFile: file,
          tree: [{ path: file, name: file, type: 'file' }],
        },
      },
    })
  );
  let saved: unknown;
  await page.route(`${files}/**`, (route) => {
    if (route.request().method() === 'PUT') saved = route.request().postDataJSON();
    return route.fulfill({ json: { success: true, data: { path: file, content: '# Title' } } });
  });

  await page.goto('/skills/a-skill/edit');
  const entry = page.getByRole('button', { name: file });
  await expect(entry).toBeVisible();
  expect(await layoutProblems(page)).toEqual([]);

  await entry.click();
  await page.getByRole('textbox', { name: /^Text of/ }).fill('# Other');
  expect(await layoutProblems(page)).toEqual([]);
  await page.getByTitle('Show preview').click();
  await expect(page.getByRole('heading', { name: 'Other' })).toBeVisible();
  expect(await layoutProblems(page)).toEqual([]);
  await page.getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => saved).toEqual({ content: '# Other' });

  await page.getByTitle('Show the files').click();
  await expect(entry).toBeVisible();
});

test('a session of a coding agent with long texts fits a phone', async ({ page }) => {
  const long = 'without-a-break-'.repeat(12);
  const at = new Date().toISOString();
  const session = {
    id: 'long',
    provider: 'claude-code',
    displayName: `Claude Code: ${long}`,
    mode: 'auto',
    acpEnabled: true,
    state: 'running',
    prompt: long,
    model: long,
    cwd: `/work/${long}`,
    startedAt: at,
  };
  await page.route('**/api/v1/coding-agents/sessions', (route) =>
    route.fulfill({ json: { success: true, data: [session] } })
  );
  await page.routeWebSocket('**/ws', (socket) => {
    socket.onMessage((raw) => {
      const event = JSON.parse(String(raw));
      if (event.type !== 'coding-agent:subscribe') return;
      const payload = {
        sessionId: session.id,
        acpEnabled: true,
        messages: [
          { role: 'user', content: long, timestamp: at },
          { role: 'assistant', content: `${long}\n\n\`\`\`\n${long}\n\`\`\``, timestamp: at },
        ],
        toolCalls: [
          {
            toolCallId: 't',
            title: `Read ${long}`,
            kind: 'read',
            status: 'completed',
            locations: [{ path: `/work/${long}` }],
            startedAt: at,
          },
        ],
        plan: { entries: [{ content: long, status: 'pending', priority: 'high' }], updatedAt: at },
        permission: {
          sessionId: session.id,
          requestId: 'r',
          toolCallId: 't',
          title: `Write ${long}`,
          timestamp: at,
          options: [
            { optionId: 'yes', name: 'Allow for the whole of this session', kind: 'allow_always' },
            { optionId: 'no', name: 'Reject and say what to do instead', kind: 'reject_once' },
          ],
        },
      };
      socket.send(JSON.stringify({ type: 'coding-agent:acp:snapshot', payload }));
    });
  });
  await page.goto('/agents/code');
  const card = page.locator('main [role=button]').filter({ hasText: 'without-a-break-' }).first();
  await expect(card).toBeVisible();
  expect(await layoutProblems(page)).toEqual([]);
  await card.click();
  await expect(page.getByRole('button', { name: /^Allow for the whole/ })).toBeVisible();
  expect(await layoutProblems(page)).toEqual([]);
});

test('the API keys fit a phone when providers are configured', async ({ page }) => {
  const name = 'A provider with a rather long name for a small screen';
  const ids = ['one-long-provider-id', 'two-long-provider-id', 'three-long-provider-id'];
  await page.route(/\/api\/v1\/(settings|models|providers|providers\/categories)$/, (route) => {
    const data = {
      settings: {
        configuredProviders: ids,
        localProviders: [],
        availableProviders: [],
        defaultProvider: ids[0],
        defaultModel: 'm',
      },
      models: {
        models: [{ id: 'm', name: `${name} model`, provider: ids[0] }],
        configuredProviders: ids,
      },
      providers: { providers: ids.map((id) => ({ id, name, apiKeyEnv: '' })), total: 3 },
      categories: { categories: { Popular: ids }, uncategorized: [] },
    }[new URL(route.request().url()).pathname.split('/').at(-1)!];
    return route.fulfill({ json: { success: true, data } });
  });
  await page.goto('/settings/api-keys');
  const popular = page.getByRole('button', { name: /Popular/ });
  await expect(popular).toBeVisible();
  const remove = page.getByRole('button', { name: 'Remove' }).first();
  if (!(await remove.isVisible())) await popular.click();
  await expect(remove).toBeVisible();
  expect(await layoutProblems(page)).toEqual([]);
});

test.describe('long names and addresses fit a phone', () => {
  const NAME = 'A rather long name of something that has to be done before the end of the week';
  const URL_TEXT = `https://example.com/${'without-a-break/'.repeat(6)}`;
  const DAY = new Date().toISOString().slice(0, 10);
  const RECORDS: Array<[page: string, api: string, body: Record<string, unknown>]> = [
    ['/notes', 'notes', { title: NAME, content: URL_TEXT }],
    ['/tasks', 'tasks', { title: NAME, description: URL_TEXT }],
    ['/goals', 'goals', { title: NAME, description: URL_TEXT }],
    ['/memories', 'memories', { type: 'fact', content: URL_TEXT }],
    ['/bookmarks', 'bookmarks', { title: NAME, url: URL_TEXT }],
    ['/captures', 'captures', { content: URL_TEXT }],
    [
      '/contacts',
      'contacts',
      { name: NAME, company: NAME, email: `${'a'.repeat(50)}@example.com` },
    ],
    [
      '/calendar',
      'calendar',
      { title: NAME, startDate: DAY, startTime: '10:00', location: URL_TEXT },
    ],
    [
      '/triggers',
      'triggers',
      {
        name: NAME,
        description: URL_TEXT,
        type: 'schedule',
        config: { cron: '0 9 * * *' },
        action: { type: 'notification', payload: { message: NAME } },
        enabled: false,
      },
    ],
  ];
  for (const [path, api, data] of RECORDS) {
    test(path, async ({ page }) => {
      const created = await page.request.post(`/api/v1/${api}`, { data });
      expect(created.status()).toBe(201);
      const answer = (await created.json()).data;
      const { id } = answer.id
        ? answer
        : (answer.memory ?? answer.trigger ?? answer.goal ?? answer.capture);
      try {
        await page.goto(path);
        const shown = String(data.title ?? data.name ?? data.content);
        await expect(page.locator('main').getByText(shown).first()).toBeVisible();
        await page.waitForLoadState('networkidle');
        expect(await layoutProblems(page)).toEqual([]);
      } finally {
        expect((await page.request.delete(`/api/v1/${api}/${id}`)).ok()).toBe(true);
      }
    });
  }
});
