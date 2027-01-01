import { expect, test } from '@playwright/test';

test('a capture is written down, and becomes a task with one click', async ({ page }) => {
  const text = `Water the plants ${Date.now()}`;
  await page.goto('/captures');
  await page.locator('main header').getByRole('button', { name: 'Capture' }).click();
  await page.locator('textarea').last().fill(text);
  await page.getByRole('button', { name: 'Add', exact: true }).click();

  const card = page.locator('main li').filter({ hasText: text });
  await expect(card).toBeVisible();
  await expect(card.getByRole('button', { name: 'Save as a bookmark' })).toHaveCount(0);
  await card.getByRole('button', { name: 'Save as a task' }).click();
  await expect(card).toHaveCount(0);

  const answer = await page.request.get('/api/v1/tasks', { params: { search: text } });
  const tasks = (await answer.json()).data as Array<{ id: string; title: string }>;
  expect(tasks.map((task) => task.title)).toEqual([text]);
  expect((await page.request.delete(`/api/v1/tasks/${tasks[0]!.id}`)).ok()).toBe(true);
});
