import { test, expect, type Page } from '@playwright/test';

/** Calls the API from the page, because the gateway refuses a request without the right origin. */
const callApi = (page: Page, method: string, path: string, body?: unknown) =>
  page.evaluate(
    async ([method, path, body]) => {
      const response = await fetch(`/api/v1${path}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body,
      });
      if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
      return response.json();
    },
    [method, path, body && JSON.stringify(body)] as const
  );

/** The editor needs a stored workflow: an unknown id leads back to the list. */
let id: string;

test.beforeEach(async ({ page }) => {
  await page.goto('/about');
  const workflow = { name: `Browser test ${Date.now()}`, nodes: [], edges: [] };
  id = (await callApi(page, 'POST', '/workflows', workflow)).data.id;
});

test.afterEach(async ({ page }) => {
  await callApi(page, 'DELETE', `/workflows/${id}`);
});

test('a phone shows one part of the workflow editor at a time', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(`/workflows/${id}`);
  const tools = page.getByPlaceholder('Search tools...');
  const canvas = page.locator('.react-flow');
  await expect(tools).toBeVisible();
  await expect(canvas).toBeHidden();
  await page.getByRole('button', { name: 'Canvas', exact: true }).click();
  await expect(canvas).toBeVisible();
  expect((await canvas.boundingBox())!.height).toBeGreaterThan(300);
  await expect(tools).toBeHidden();
  await expect(page.getByRole('button', { name: 'Config', exact: true })).toBeInViewport();
  await page.getByRole('button', { name: 'Config', exact: true }).click();
  await expect(page.getByText('Select a node to configure')).toBeVisible();
});

test('a desktop shows the tools next to the canvas', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/workflows/${id}`);
  await expect(page.getByPlaceholder('Search tools...')).toBeVisible();
  await expect(page.locator('.react-flow')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Canvas', exact: true })).toHaveCount(0);
});
