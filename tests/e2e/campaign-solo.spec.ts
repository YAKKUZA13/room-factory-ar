import { expect, test } from '@playwright/test';

test('opens, edits and resumes the local campaign without a server account', async ({ page }) => {
  const unexpectedRequests: string[] = [];
  await page.route('**/api/campaign/**', route => {
    unexpectedRequests.push(route.request().url());
    return route.abort();
  });
  await page.goto('./');
  await page.getByRole('link', { name: 'Одиночная кампания', exact: true }).click();
  await expect(page.getByText('Одиночная кампания', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Голосования', exact: true })).toHaveCount(0);
  const specialization = page.locator('#solo-specialization').getByRole('combobox', { name: 'Специализация', exact: true });
  await specialization.selectOption('controller');
  await page.getByRole('button', { name: 'Выбрать', exact: true }).click();
  await page.getByRole('link', { name: 'Завод', exact: true }).click();
  await expect(page.locator('.campaign-specialization')).toContainText('Первый выпуск · Контроллер');
  const start = page.getByRole('button', { name: 'Начать кампанию', exact: true });
  await start.click();
  await expect(start).toHaveCount(0);
  await expect(specialization).toHaveCount(0);
  await page.getByRole('link', { name: 'На завод ↗', exact: true }).click();
  await expect(page).toHaveURL(/campaign=solo-factory/);
  const pause = page.getByTestId('btn-pause');
  await expect(pause).toHaveAttribute('aria-label', 'Пауза');
  await pause.click();
  await expect(pause).toHaveAttribute('aria-label', 'Продолжить');
  await page.reload();
  await expect(pause).toHaveAttribute('aria-label', 'Продолжить');
  await page.locator('.workshop-map-link').click();
  await expect(page).toHaveURL(/campaign=solo$/);
  await expect(page.getByText('Одиночная кампания', { exact: true })).toBeVisible();
  await expect(start).toHaveCount(0);
  expect(unexpectedRequests).toEqual([]);
});
