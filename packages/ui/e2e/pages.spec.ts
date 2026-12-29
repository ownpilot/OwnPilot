import { test, expect, type Page } from '@playwright/test';
import { ALL_NAV_ITEMS } from '../src/constants/nav-items';

const PATHS = [...new Set(ALL_NAV_ITEMS.map((item) => item.to))];

/** What went wrong while a page was open: exceptions, logged errors and refused API calls. */
function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(`exception: ${error.message}`));
  page.on('console', (message) => {
    // The browser logs a refused request as well; the response below says which one it was.
    if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) {
      problems.push(`console: ${message.text()}`);
    }
  });
  page.on('response', (response) => {
    const { pathname } = new URL(response.url());
    if (pathname.startsWith('/api/') && response.status() >= 400) {
      problems.push(`${response.status()} ${response.request().method()} ${pathname}`);
    }
  });
  return problems;
}

test.describe('every page of the menu opens without an error', () => {
  for (const path of PATHS) {
    test(path, async ({ page }) => {
      const problems = watch(page);
      await page.goto(path);
      await page.waitForLoadState('networkidle');
      // This fails as well for a page that puts a second <main> into the one of the layout.
      await expect(page.locator('main')).toContainText(/\w/);
      // An address that the router does not know ends at the chat.
      if (path !== '/') expect(new URL(page.url()).pathname).not.toBe('/');
      expect(problems).toEqual([]);
    });
  }
});
