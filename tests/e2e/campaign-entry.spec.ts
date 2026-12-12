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
    let connected = true;
    await page.route(`${apiOrigin}/api/campaign/status`, route => connected ? route.fulfill({
      json: { enabled: true },
      headers: { 'Access-Control-Allow-Origin': new URL(root).origin },
    }) : route.abort());

    await page.goto(root);
    await expect(page.getByRole('heading', { name: 'Вход в кампанию' })).toBeVisible();
    await expect(page).toHaveURL(root);
    await expect(page.getByRole('link', { name: 'Одиночная кампания' })).toHaveAttribute('href', root + '?campaign=solo');
    await expect(page.getByRole('link', { name: 'Обучение кампании' })).toHaveAttribute('href', root + '?campaign=training');
    connected = false;
    await page.reload();
    const retry = page.getByRole('button', { name: 'Повторить подключение' });
    await expect(retry).toBeVisible();
    await page.getByRole('link', { name: 'Одиночная кампания' }).click();
    await expect(page.getByRole('button', { name: 'Начать кампанию' })).toBeVisible();
    await page.goto(root);
    await expect(retry).toBeVisible();
    connected = true;
    await retry.click();
    await expect(page.getByRole('heading', { name: 'Вход в кампанию' })).toBeVisible();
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

test('standalone build opens local campaigns offline after loading the shell', async ({ page, context }) => {
  await page.goto('./');
  await expect(page.getByRole('link', { name: 'Войти в штаб' })).toBeVisible();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  const cached = await page.evaluate(async () => (await Promise.all((await caches.keys()).map(async key =>
    (await (await caches.open(key)).keys()).map(request => new URL(request.url).pathname)))).flat());
  expect(cached.length).toBeGreaterThan(1);
  expect(cached.every(path => /^\/room-factory-ar\/(index\.html|assets\/[^/]+\.(js|css))$/.test(path))).toBe(true);
  await context.setOffline(true);
  await page.getByRole('link', { name: 'Одиночная кампания' }).click();
  const start = page.getByRole('button', { name: 'Начать кампанию' });
  await start.click();
  await expect(start).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.frontier-player')).toBeVisible();
  await expect(start).toHaveCount(0);
  await page.goto('./?campaign=training');
  await expect(page.locator('#campaign-learning')).toContainText('генератор');
  await page.goto('./?campaign=workshop');
  await expect(page.getByTestId('start-3d')).toBeVisible();
});
