import { expect, test } from '@playwright/test';
import { createServer } from 'vite';

test('opens the network campaign at the published root and keeps the local workshop accessible', async ({ page }) => {
  const apiOrigin = 'https://campaign.example';
  const server = await createServer({
    base: '/room-factory-ar/',
    define: { 'import.meta.env.VITE_CAMPAIGN_API_ORIGIN': JSON.stringify(apiOrigin) },
    server: { host: '127.0.0.1', port: 0 },
    logLevel: 'silent',
  });
  try {
    await server.listen();
    const address = server.httpServer?.address();
    if (!address || typeof address === 'string') throw new Error('Веб-сервер приложения не запустился.');
    const root = `http://127.0.0.1:${address.port}/room-factory-ar/`;
    await page.route(`${apiOrigin}/api/campaign/status`, route => route.fulfill({
      json: { enabled: true },
      headers: { 'Access-Control-Allow-Origin': new URL(root).origin },
    }));

    await page.goto(root);
    await expect(page.getByRole('heading', { name: 'Вход в кампанию' })).toBeVisible();
    await expect(page).toHaveURL(root);
    await page.getByRole('link', { name: 'Локальная мастерская' }).click();
    await expect(page).toHaveURL(`${root}?campaign=workshop`);
    await expect(page.getByRole('link', { name: 'Одиночная кампания', exact: true })).toBeVisible();
    await page.getByRole('link', { name: 'Кампания «Промышленный рубеж»' }).click();
    await expect(page).toHaveURL(`${root}?campaign=map`);
    await expect(page.getByRole('heading', { name: 'Вход в кампанию' })).toBeVisible();
  } finally {
    await server.close();
  }
});
