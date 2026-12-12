import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { preview } from 'vite';
import { ROLE_NAMES } from '../../src/campaign/model';
import { completedTrainingFixture } from '../training-fixture';
import { buildLesson } from './lesson-steps';

test('new operator from root to first revenue, voted resupply and contribution', async ({ page, browser, request, isMobile }, info) => {
  test.setTimeout(155_000);
  const viewport = isMobile ? { width: 390, height: 844 } : { width: 1440, height: 900 };
  await page.setViewportSize(viewport);
  const ally = await browser.newPage({ viewport, isMobile, hasTouch: isMobile });
  const shot = async (name: string) => {
    await page.screenshot({ scale: 'css', path: info.outputPath(name + '.png') });
  };
  const dir = await mkdtemp(join(tmpdir(), 'room-factory-journey-'));
  const env = { ROOM_FACTORY_CAMPAIGN_FILE: join(dir, 'save.json'), ROOM_FACTORY_MINUTE_MS: '400' };
  const previous = Object.entries(env).map(([key]) => [key, process.env[key]] as const);
  Object.assign(process.env, env);
  let server: Awaited<ReturnType<typeof preview>> | undefined;
  try {
    server = await preview({ preview: { host: '127.0.0.1', port: 0 }, logLevel: 'silent' });
    const address = server.httpServer.address();
    if (!address || typeof address === 'string') throw new Error('Временный сервер не запустился.');
    const root = 'http://127.0.0.1:' + address.port + '/room-factory-ar/';
    await page.goto(root);
    await page.getByRole('link', { name: 'Войти в штаб' }).click();
    await page.getByRole('button', { name: 'Регистрация', exact: true }).click();
    const form = page.locator('#campaign-register');
    const password = randomUUID();
    await form.getByLabel('Логин', { exact: true }).fill('operator');
    await form.getByLabel('Пароль', { exact: true }).fill(password);
    await form.getByLabel('Повтори пароль', { exact: true }).fill(password);
    await form.getByLabel('Повтори пароль', { exact: true }).press('Enter');
    await page.getByRole('link', { name: 'Пройти обучение', exact: true }).click();
    await buildLesson(page, isMobile, () => shot('correction'));
    await page.getByRole('button', { name: 'Отправить 2 пластины' }).click();
    await page.locator('.frontier-context').getByRole('button', { name: /Сборочный хаб/ }).click();
    await page.getByRole('button', { name: 'Отправить транспорт' }).click();
    await expect(page.locator('.frontier-context')).toContainText('Пустой подлёт');
    await page.reload();
    await expect(page.locator('.frontier-context')).toContainText('Зачёт сохранён в аккаунте');
    await page.getByRole('link', { name: 'Выбрать фракцию' }).click();
    const signup = page.locator('#campaign-join');
    await signup.getByLabel('Фракция').selectOption('foundry');
    await signup.getByLabel('Имя', { exact: true }).fill('Энергетик');
    await signup.getByRole('radio', { name: ROLE_NAMES.battery }).click();
    await signup.getByRole('button', { name: 'Получить завод' }).click();
    const start = page.getByRole('button', { name: 'Начать кампанию' });
    await expect(start).toBeDisabled();

    // Only the two supporting accounts use replay fixtures. The operator uses the UI throughout.
    const peerPassword = randomUUID();
    for (const faction of ['foundry', 'relay']) {
      const account = await request.post(root + 'api/campaign/register', {
        data: { login: faction, password: peerPassword, confirmPassword: peerPassword },
      });
      expect(account.status()).toBe(201);
      const { key } = await account.json();
      const joined = await request.post(root + 'api/campaign/join', {
        headers: { Authorization: 'Bearer ' + key },
        data: { faction, name: faction, role: 'airframe', training: completedTrainingFixture() },
      });
      expect(joined.status()).toBe(201);
    }
    await start.click();
    await ally.goto(root);
    await ally.getByRole('link', { name: 'Войти в штаб' }).click();
    const login = ally.locator('#campaign-sign-in');
    await login.getByLabel('Логин', { exact: true }).fill('foundry');
    await login.getByLabel('Пароль', { exact: true }).fill(peerPassword);
    await login.getByRole('button', { name: 'Войти', exact: true }).click();
    await ally.getByRole('link', { name: 'Голосования', exact: true }).click();
    const approve = async () => {
      const proposal = ally.locator('[data-faction-proposal]').filter({ has: ally.getByRole('button', { name: 'За', exact: true }) });
      await proposal.getByRole('button', { name: 'За', exact: true }).click();
      await expect(proposal).toHaveCount(0);
    };

    await page.getByRole('link', { name: 'Достроить линию' }).click();
    const guide = page.locator('#tutorial');
    await guide.getByRole('button', { name: /Примерить станцию/ }).click();
    await expect(page.getByTestId('placement-recipe')).toHaveValue('battery');
    await shot('line');
    await page.getByTestId('tool-confirm').click();
    await guide.getByRole('button', { name: 'К отгрузке' }).click();
    await page.getByTestId('inspector-port').click();
    await guide.getByRole('link', { name: 'Найти работу' }).click({ timeout: 25000 });
    const card = page.locator('#municipal-order');
    const accept = card.getByRole('button', { name: 'Принять муниципальный заказ' });
    await expect(accept).toBeEnabled({ timeout: 20000 });
    await shot('order');
    await accept.click();
    await card.getByRole('link', { name: 'Назначить рейс' }).click();
    await page.locator('.municipal-review').getByRole('button', { name: 'Предложить рейс' }).click();
    const receipt = page.locator('.frontier-context .municipal-card');
    await expect(receipt).toContainText('за 1 из 2');
    await approve();
    await expect(receipt).toContainText('+64 кр.', { timeout: 25000 });
    await shot('income');
    const navigate = (name: string) => page.getByRole('link', { name, exact: true }).click();
    await navigate('Завод');
    const flow = page.locator('#factory-flow');
    await flow.getByRole('link', { name: 'Проверить рейс · 12 ед.' }).click();
    await expect(page.locator('.frontier-manifest [data-good=lithium]')).toHaveValue('12');
    await page.locator('[data-dispatch-button]').click();
    await expect(page.locator('.frontier-feedback')).toContainText('ждёт решения');
    await approve();
    await navigate('Завод');
    await expect(flow).toContainText('Принято', { timeout: 25000 });
    await page.reload();
    await navigate('Задачи');
    const summary = page.locator('#return-summary');
    await expect(summary).toContainText('Разгружено на заводе · Литиевое сырьё × 12');
    await summary.scrollIntoViewIfNeeded();
    await shot('return');
    await navigate('Хроника');
    const contribution = page.locator('#campaign-contribution .frontier-stat').filter({ hasText: 'Доставлено' }).first();
    await expect(contribution).toContainText('14 ед.');
    await contribution.scrollIntoViewIfNeeded();
    await shot('contribution');
  } finally {
    await ally.close();
    await server?.close();
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(dir, { recursive: true, force: true });
  }
});
