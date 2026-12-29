import { test, expect } from '@playwright/test';

test.describe('on a desktop', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
  });

  test('the menu finds a page, and Escape closes it', async ({ page }) => {
    await page.getByTestId('sidebar-customize-link').click();
    const menu = page.getByRole('dialog', { name: 'Main menu' });
    await menu.getByTestId('customize-search').fill('habit');
    await menu.getByTestId('customize-item-habits').getByRole('link').click();
    await expect(page).toHaveURL(/\/habits$/);
    await expect(menu).toBeHidden();

    await page.getByTestId('sidebar-customize-link').click();
    await expect(menu).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
  });

  test('a click right after the hover leaves the menu open', async ({ page }) => {
    const button = page.getByTestId('sidebar-customize-link');
    const menu = page.getByRole('dialog', { name: 'Main menu' });
    const { x, y, width, height } = (await button.boundingBox())!;
    await page.mouse.move(x + width / 2 - 5, y + height / 2);
    await page.mouse.move(x + width / 2, y + height / 2);
    await expect(menu).toBeVisible();
    // The backdrop is above the button now, so these are clicks at the place, not on the button.
    await page.mouse.down();
    await page.mouse.up();
    await page.waitForTimeout(300);
    await expect(menu).toBeVisible();
    await page.waitForTimeout(1000);
    await page.mouse.down();
    await page.mouse.up();
    await expect(menu).toBeHidden();
  });

  test('a page that loads late does not close the menu', async ({ page }) => {
    let deliver!: () => void;
    const held = new Promise<void>((resolve) => (deliver = resolve));
    await page.route(/HabitsPage/, async (route) => {
      await held;
      await route.continue();
    });
    const button = page.getByTestId('sidebar-customize-link');
    const menu = page.getByRole('dialog', { name: 'Main menu' });
    await button.click();
    await menu.getByTestId('customize-search').fill('habit');
    await menu.getByTestId('customize-item-habits').getByRole('link').click();
    await expect(menu).toBeHidden();
    await button.click();
    await expect(menu).toBeVisible();
    deliver();
    await expect(
      page.locator('main').getByRole('heading', { name: 'Habits' }).first()
    ).toBeVisible();
    await expect(menu).toBeVisible();
  });

  test('a pinned page stays in the quick access after a reload', async ({ page }) => {
    const pinned = page.getByTestId('sidebar').getByRole('link', { name: 'Habits' });
    await expect(pinned).toHaveCount(0);

    const toggle = async (name: string) => {
      await page.getByTestId('sidebar-customize-link').click();
      const menu = page.getByRole('dialog', { name: 'Main menu' });
      await menu.getByTestId('customize-search').fill('habits');
      await menu.getByRole('button', { name }).click();
      await menu.getByRole('button', { name: 'Close main menu' }).click();
      await expect(menu).toBeHidden();
    };

    await toggle('Pin Habits to quick access');
    await expect(pinned).toBeVisible();
    await page.reload();
    await expect(pinned).toBeVisible();
    await toggle('Unpin Habits from quick access');
    await expect(pinned).toHaveCount(0);
  });

  test('the search opens with the keyboard and leads to a page', async ({ page }) => {
    const search = page.getByRole('dialog', { name: 'Global search' });
    await page.keyboard.press('Control+k');
    await expect(search.getByRole('textbox')).toBeFocused();
    await search.getByRole('textbox').fill('zzzz-nothing');
    await expect(search).toContainText('No results');
    await page.keyboard.press('Escape');
    await expect(search).toBeHidden();

    await page.getByTestId('sidebar').getByRole('button', { name: 'Search' }).click();
    await search.getByRole('textbox').fill('bookmarks');
    await search
      .getByRole('button', { name: /Bookmarks/ })
      .first()
      .click();
    await expect(page).toHaveURL(/\/bookmarks$/);
    await expect(search).toBeHidden();
  });

  test('the side panel has a chat, and remembers the tab', async ({ page }) => {
    await page.getByRole('button', { name: 'Expand stats panel' }).click();
    await page.getByTestId('chat-tab').click();
    await expect(page.getByTestId('chat-send-btn')).toBeDisabled();
    await page.getByTestId('chat-input').fill('Hello');
    await expect(page.getByTestId('chat-send-btn')).toBeEnabled();

    await page.reload();
    await page.getByRole('button', { name: 'Expand stats panel' }).click();
    await expect(page.getByTestId('chat-input')).toBeVisible();
  });

  test('the small chat opens on every page but the chat', async ({ page }) => {
    await page.getByRole('button', { name: 'Open chat' }).click();
    await page.getByRole('button', { name: 'Close chat' }).click();
    await expect(page.getByRole('button', { name: 'Open chat' })).toBeVisible();
    await page.goto('/');
    await expect(page.locator('main textarea')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Open chat' })).toHaveCount(0);
  });
});

test('the menu of a phone leads to a page', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Open menu' }).click();
  const menu = page.getByRole('dialog', { name: 'Main menu' });
  await menu.getByTestId('customize-search').fill('notes');
  await menu.getByTestId('customize-item-notes').getByRole('link').click();
  await expect(page).toHaveURL(/\/notes$/);
  await expect(menu).toBeHidden();
});
