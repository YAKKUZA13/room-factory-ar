import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { preview } from 'vite';
import { trainingOrderId } from '../../src/campaign/training';
import { clickCell, selectTool, waitForBuildings } from './helpers';

test('registers the first account, finishes training and returns to the factory after signing in', async ({ page, isMobile }) => {
  test.skip(isMobile, 'One complete workshop and registration scenario is sufficient.');
  test.setTimeout(75_000);
  const folder = await mkdtemp(join(tmpdir(), 'room-factory-training-'));
  const env = { ROOM_FACTORY_CAMPAIGN_FILE: join(folder, 'save.json') };
  const previous = Object.entries(env).map(([key]) => [key, process.env[key]] as const);
  Object.assign(process.env, env);
  let server: Awaited<ReturnType<typeof preview>> | undefined;
  try {
    server = await preview({ preview: { host: '127.0.0.1', port: 0 }, logLevel: 'silent' });
    const address = server.httpServer.address();
    if (!address || typeof address === 'string') throw new Error('Веб-сервер учебной кампании не запустился.');
    const root = `http://127.0.0.1:${address.port}/room-factory-ar/`;
    const password = '-trained-workshop-test-';
    await page.goto(`${root}?campaign=map`);
    const auth = page.locator('#campaign-login');
    const signIn = auth.locator('#campaign-sign-in');
    const registration = auth.locator('#campaign-register');
    await expect(signIn).toBeVisible();
    await expect(registration).toHaveCount(0);
    await expect(auth.getByText('Войти со старым ключом')).toHaveCount(0);
    await auth.getByRole('button', { name: 'Регистрация', exact: true }).click();
    await expect(signIn).toHaveCount(0);
    await auth.getByRole('button', { name: 'Вход', exact: true }).click();
    await expect(registration).toHaveCount(0);
    await auth.getByRole('button', { name: 'Регистрация', exact: true }).click();
    await registration.getByLabel('Логин', { exact: true }).fill('learner');
    await registration.getByLabel('Пароль', { exact: true }).fill(password);
    await registration.getByLabel('Повтори пароль', { exact: true }).fill('different-workshop-test');
    await registration.getByRole('button', { name: 'Зарегистрироваться', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('Пароли не совпадают');
    await registration.getByLabel('Повтори пароль', { exact: true }).fill(password);
    await registration.getByLabel('Повтори пароль', { exact: true }).press('Enter');
    await expect(page.getByRole('link', { name: 'Пройти обучение', exact: true })).toBeVisible();
    await expect(page.locator('#campaign-join')).toBeHidden();

    await page.goto(`${root}?campaign=training-factory&mode=3d&debug=1`);
    await expect(page.getByTestId('floor-current')).toHaveText('01');
    await selectTool(page, 'generator');
    await clickCell(page, 2, 2);
    await waitForBuildings(page, 1);
    await selectTool(page, 'extractor');
    await page.getByTestId('tool-rotate').click();
    await clickCell(page, 3, 4);
    await waitForBuildings(page, 2);
    await selectTool(page, 'conveyor');
    await clickCell(page, 4, 4);
    await waitForBuildings(page, 3);
    await selectTool(page, 'processor');
    await page.getByTestId('placement-recipe').selectOption('plate');
    await clickCell(page, 5, 4);
    await waitForBuildings(page, 4);
    await page.getByTestId('tool-cancel').click();
    await clickCell(page, 5, 4);
    await page.getByRole('button', { name: 'Отгрузка', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Отгрузка', exact: true })).toHaveAttribute('aria-pressed', 'true');

    await page.getByRole('link', { name: 'Карта', exact: true }).click();
    const guide = page.locator('#campaign-learning');
    await expect(guide).toContainText('выберите сборочный хаб', { timeout: 25_000 });
    await page.reload();
    await expect(guide).toContainText('выберите сборочный хаб');
    await page.getByRole('button', { name: 'Отправить груз', exact: true }).click();
    await page.getByRole('searchbox', { name: 'Поиск по складам фракции' }).fill('Сборочный хаб');
    await page.locator('[data-map-search-results] [data-map-store="foundry-hub"]').click();
    await page.getByRole('combobox', { name: 'Контракт', exact: true }).selectOption(trainingOrderId);
    await page.getByRole('button', { name: 'Отправить транспорт', exact: true }).click();
    await expect(guide.getByRole('heading', { name: 'Обучение пройдено' })).toBeVisible({ timeout: 28_000 });

    await guide.getByRole('link', { name: 'Перейти в сетевую кампанию' }).click();
    const factory = page.locator('#campaign-join');
    await factory.getByLabel('Имя', { exact: true }).fill('Новый технолог');
    await factory.getByRole('button', { name: 'Получить завод', exact: true }).click();
    await expect(page.locator('.frontier-player')).toContainText('Новый технолог');
    await page.evaluate(() => {
      sessionStorage.removeItem('room-factory-campaign-key');
      localStorage.removeItem('room-factory-campaign-key');
    });
    await page.reload();
    await signIn.getByLabel('Логин', { exact: true }).fill('learner');
    await signIn.getByLabel('Пароль', { exact: true }).fill(password);
    await signIn.getByRole('button', { name: 'Войти', exact: true }).click();
    await expect(page.locator('.frontier-player')).toContainText('Новый технолог');
  } finally {
    if (server) await new Promise<void>((resolve, reject) => server!.httpServer.close(error => error ? reject(error) : resolve()));
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(folder, { recursive: true, force: true });
  }
});
