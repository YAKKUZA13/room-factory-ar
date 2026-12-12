import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { devices, expect, test } from '@playwright/test';
import { preview } from 'vite';
import { buildLesson } from './lesson-steps';

test('registers the first account, finishes training and returns to the factory after signing in', async ({ page, isMobile, browser }, info) => {
  test.setTimeout(125_000);
  const viewport = isMobile ? { width: 390, height: 844 } : { width: 1440, height: 900 };
  await page.setViewportSize(viewport);
  const shot = (name: string) => page.screenshot({ path: info.outputPath(`${name}.png`), scale: 'css' });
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
    await page.goto(root);
    await page.getByRole('link', { name: 'Войти в штаб' }).click();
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

    await page.getByRole('link', { name: 'Пройти обучение', exact: true }).click();
    await buildLesson(page, isMobile);
    const dispatch = page.getByRole('button', { name: 'Отправить 2 пластины' });
    await expect(dispatch).toBeFocused();
    await expect(dispatch).toBeInViewport({ ratio: 1 });
    await expect(page.locator('.frontier-context')).toContainText('Резерв · 2 из 2');
    await expect(page.locator('.frontier-context')).toContainText('Свободен');
    await shot('reserve');
    await dispatch.click();
    const hub = page.locator('.frontier-context').getByRole('button', { name: /Сборочный хаб/ });
    await expect(hub).toBeFocused();
    await expect(hub).toBeInViewport({ ratio: 1 });
    const pin = page.locator('[data-depot="foundry-hub"]');
    await expect(pin).toBeInViewport({ ratio: 1 });
    await shot('destination');
    if (isMobile) await hub.tap();
    else await pin.click();
    const send = page.getByRole('button', { name: 'Отправить транспорт' });
    await expect(send).toBeFocused();
    await expect(send).toBeInViewport({ ratio: 1 });
    await expect(page.locator('.frontier-manifest')).toContainText('УЧ-1 · Пластины × 2');
    await expect(page.locator('.frontier-quote')).toContainText('12 игр. мин');
    await expect(page.locator('.frontier-quote')).toContainText('3 кр.');
    await shot('manifest');
    await send.click();
    const pane = page.locator('.frontier-context');
    await expect(pane).toContainText('Пустой подлёт');
    await expect(pane).toContainText('На борту · 0 из 2');
    await shot('pickup');
    await page.reload();
    await expect(dispatch).toHaveCount(0);
    await expect(pane).toContainText('На борту · 2 из 2');
    await shot('loaded');
    const receipt = pane.getByRole('heading', { name: 'Обучение пройдено' });
    await expect(receipt).toBeInViewport({ ratio: 1 });
    await expect(pane).toContainText('+36 кр.');
    await expect(pane).toContainText('Зачёт сохранён в аккаунте');
    const next = page.getByRole('link', { name: 'Выбрать фракцию' });
    await expect(next).toBeInViewport({ ratio: 1 });
    await shot('receipt');
    await page.reload();
    await expect(pane).toContainText('Зачёт сохранён в аккаунте');
    await expect(pane.getByText('+36 кр.', { exact: true })).toHaveCount(1);
    await next.click();
    await expect(page.locator('#campaign-join')).toBeVisible();
    // A second player sharing this browser must not inherit the previous credit.
    await page.getByRole('button', { name: 'Выйти' }).click();
    await auth.getByRole('button', { name: 'Регистрация' }).click();
    await registration.getByLabel('Логин', { exact: true }).fill('next-learner');
    await registration.getByLabel('Пароль', { exact: true }).fill(password);
    await registration.getByLabel('Повтори пароль', { exact: true }).fill(password);
    await registration.getByRole('button', { name: 'Зарегистрироваться' }).click();
    await expect(page.getByRole('button', { name: 'Пройти обучение заново' })).toBeVisible();
    await expect(page.locator('#campaign-join')).toBeHidden();

    // A clean second browser has neither the local replay nor the first session.
    const other = await browser.newContext({ ...(isMobile ? devices['Pixel 7'] : devices['Desktop Chrome']), viewport });
    try {
      const second = await other.newPage();
      await second.goto(root);
      await second.getByRole('link', { name: 'Войти в штаб' }).click();
      const signInAgain = async () => {
        const form = second.locator('#campaign-sign-in');
        await form.getByLabel('Логин', { exact: true }).fill('learner');
        await form.getByLabel('Пароль', { exact: true }).fill(password);
        await form.getByRole('button', { name: 'Войти', exact: true }).click();
      };
      await signInAgain();
      const factory = second.locator('#campaign-join');
      await expect(factory.getByLabel('Фракция')).toBeInViewport({ ratio: 1 });
      await factory.getByLabel('Фракция').selectOption('relay');
      await factory.getByLabel('Имя', { exact: true }).fill('Новый технолог');
      await factory.getByRole('button', { name: 'Получить завод', exact: true }).click();
      await expect(second.locator('.frontier-player')).toContainText('Новый технолог');
      await second.getByRole('link', { name: 'Хроника', exact: true }).click();
      await second.getByText('Аккаунт', { exact: true }).click();
      await second.getByRole('button', { name: 'Выйти' }).click();
      await signInAgain();
      await expect(second.locator('.frontier-player')).toContainText('Новый технолог');
      await expect(factory).toBeHidden();
    } finally {
      await other.close();
    }
  } finally {
    if (server) await new Promise<void>((resolve, reject) => server!.httpServer.close(error => error ? reject(error) : resolve()));
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(folder, { recursive: true, force: true });
  }
});

test('finishes offline without an account and synchronizes the shipment in a second tab', async ({ page, context, isMobile }) => {
  test.setTimeout(90_000);
  const viewport = isMobile ? { width: 390, height: 844 } : { width: 1440, height: 900 };
  await page.setViewportSize(viewport);
  const apiCalls: string[] = [];
  context.on('request', request => {
    if (request.url().includes('/api/campaign/')) apiCalls.push(request.method());
  });
  await page.goto('./');
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await context.setOffline(true);
  await page.getByRole('link', { name: 'Обучение кампании' }).click();
  await buildLesson(page, isMobile);
  await page.getByRole('button', { name: 'Отправить 2 пластины' }).click();
  await page.locator('.frontier-context').getByRole('button', { name: /Сборочный хаб/ }).click();
  const second = await context.newPage();
  await second.setViewportSize(viewport);
  await second.goto('./');
  await second.getByRole('link', { name: 'Продолжить обучение' }).click();
  await expect(second.getByRole('button', { name: 'Отправить 2 пластины' })).toBeVisible();
  await page.bringToFront();
  await page.getByRole('button', { name: 'Отправить транспорт' }).click();
  await expect(page.locator('.frontier-context')).toContainText('Пустой подлёт');
  await second.bringToFront();
  await expect(second.locator('.frontier-context')).toContainText('На борту');
  await page.close();
  await expect(second.locator('[data-lesson-credit]')).toContainText('на устройстве', { timeout: 20_000 });
  await expect(second.getByRole('link', { name: 'Войти в штаб и выбрать фракцию' })).toBeInViewport({ ratio: 1 });
  await second.reload();
  await expect(second.locator('.frontier-context')).toContainText('+36 кр.');
  expect(apiCalls).toHaveLength(0);
});
