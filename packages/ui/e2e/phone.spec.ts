import { test, expect, type Page } from '@playwright/test';
import { ALL_NAV_ITEMS } from '../src/constants/nav-items';

// The tabs of the coding agent settings do not fit yet.
const PATHS = [...new Set([...ALL_NAV_ITEMS.map((item) => item.to), '/event-monitor'])].filter(
  (path) => path !== '/settings/coding-agents'
);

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
      const { id } = answer.id ? answer : (answer.memory ?? answer.trigger ?? answer.goal);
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
