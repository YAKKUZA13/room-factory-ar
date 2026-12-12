import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { preview } from 'vite';
import { starterAssembly } from '../../src/campaign/factory';
import { ROLE_NAMES, ROLES, type Role } from '../../src/campaign/model';
import { ITEM_LABELS } from '../../src/core/recipes';
import { completedTrainingFixture } from '../training-fixture';

const viewport = (mobile: boolean) => mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 };
const shot = (page: Page, info: TestInfo, file: string) => page.screenshot({ scale: 'css', path: info.outputPath(file + '.png') });

async function commission(page: Page, info: TestInfo, role: Role, solo = false) {
  await page.getByRole('link', { name: 'Достроить линию' }).click();
  const guide = page.locator('#tutorial');
  const confirm = page.getByTestId('tool-confirm');
  await expect(guide).toContainText(ITEM_LABELS[role]);
  await expect(guide).toBeInViewport({ ratio: 1 });
  await guide.getByRole('button', { name: /Примерить станцию/ }).click();
  await expect(page.getByTestId('floor-current')).toHaveText('0' + (starterAssembly(role).level + 1));
  await expect(page.getByTestId('placement-recipe')).toHaveValue(role);
  await expect(confirm).toBeInViewport({ ratio: 1 });
  await shot(page, info, 'preview-' + role);
  await confirm.click();
  const port = page.getByTestId('inspector-port');
  await guide.getByRole('button', { name: 'К отгрузке' }).click();
  await expect(port).toHaveAttribute('aria-pressed', 'false');
  await expect(port).toBeInViewport({ ratio: 0.99 });
  await shot(page, info, 'port-' + role);
  await port.click();
  await expect(port).toHaveAttribute('aria-pressed', 'true');
  if (solo) await page.evaluate(() => sessionStorage.setItem('test-elapsed-ms', String(60 * 60_000)));
  const work = guide.getByRole('link', { name: 'Найти работу' });
  await expect(work).toBeInViewport({ ratio: 1, timeout: 25000 });
  await work.click();
  await expect(page.locator('#municipal-order')).toContainText(ITEM_LABELS[role]);
  await expect(page.locator('#municipal-order')).toBeInViewport({ ratio: 0.98 });
  await shot(page, info, 'work-' + role);
}

for (const role of ROLES) {
  test('solo commissioning ' + role, async ({ page, isMobile }, info) => {
    await page.setViewportSize(viewport(isMobile));
    // Advance the clock read by createSoloAccess across navigations. Keep native
    // animation frames so the 3D renderer cannot outrun software WebGL.
    await page.addInitScript(epoch => {
      Date.now = () => epoch + Number(sessionStorage.getItem('test-elapsed-ms'));
    }, Date.UTC(2026, 11, 12));
    await page.goto('./');
    await page.getByRole('link', { name: 'Одиночная кампания', exact: true }).click();
    const lobby = page.locator('#solo-specialization');
    await expect(lobby.locator('svg')).toHaveCount(3);
    await expect(lobby.locator('[data-role=battery]')).toContainText('Нужен литий');
    await lobby.getByRole('radio', { name: ROLE_NAMES[role] }).click();
    await expect(page.locator('.lobby-launch')).toContainText(ITEM_LABELS[role]);
    await shot(page, info, 'roles-' + role);
    await page.getByRole('button', { name: 'Начать кампанию' }).click();
    await commission(page, info, role, true);
  });
}

test('recruitment, launch and late entry on the local server', async ({ browser, request, isMobile }, info) => {
  test.setTimeout(150000);
  const folder = await mkdtemp(join(tmpdir(), 'room-factory-lobby-'));
  const env = { ROOM_FACTORY_CAMPAIGN_FILE: join(folder, 'save.json'), ROOM_FACTORY_MINUTE_MS: '250' };
  const previous = Object.entries(env).map(([key]) => [key, process.env[key]] as const);
  Object.assign(process.env, env);
  let server: Awaited<ReturnType<typeof preview>> | undefined;
  const pages: Page[] = [];
  try {
    server = await preview({ preview: { host: '127.0.0.1', port: 0 }, logLevel: 'silent' });
    const address = server.httpServer.address();
    if (!address || typeof address === 'string') throw new Error('Веб-сервер тестовой кампании не запустился.');
    const root = `http://127.0.0.1:${address.port}/room-factory-ar/`;
    const enroll = async (role: Role) => {
      // Only seed the prerequisite. The complete registration and lesson have their own unseeded E2E.
      const password = 'local-test-account-04';
      const registration = await request.post(root + 'api/campaign/register', { data: { login: role, password, confirmPassword: password } });
      expect(registration.status()).toBe(201);
      const { key } = await registration.json();
      const credit = await request.post(root + 'api/campaign/training', { headers: { Authorization: 'Bearer ' + key },
        data: { training: completedTrainingFixture() } });
      expect(credit.ok()).toBe(true);
      const page = await browser.newPage({ viewport: viewport(isMobile), isMobile, hasTouch: isMobile });
      pages.push(page);
      await page.goto(root);
      await page.getByRole('link', { name: 'Войти в штаб' }).click();
      const login = page.locator('#campaign-sign-in');
      await login.getByLabel('Логин', { exact: true }).fill(role);
      await login.getByLabel('Пароль', { exact: true }).fill(password);
      await login.getByRole('button', { name: 'Войти' }).click();
      const form = page.locator('#campaign-join');
      await expect(form.locator('.role-card')).toHaveCount(3);
      if (role === 'airframe') await expect(form).toContainText('Ждём участников');
      if (role === 'battery') await expect(form.getByLabel('Фракция')).toHaveValue('relay');
      if (role === 'controller') {
        await expect(form).toContainText('уже идёт');
        await expect(form.locator('[data-role=controller]')).toContainText('Нужен специалист');
      }
      await form.getByLabel('Имя').fill(ROLE_NAMES[role]);
      await form.getByRole('radio', { name: ROLE_NAMES[role] }).click();
      await shot(page, info, 'lobby-' + role);
      await form.getByRole('button', { name: 'Получить завод' }).click();
      await expect(page.locator('.frontier-player')).toContainText(ROLE_NAMES[role]);
      return page;
    };
    const host = await enroll('airframe');
    const start = host.getByRole('button', { name: 'Начать кампанию' });
    await expect(start).toBeDisabled();
    const second = await enroll('battery');
    await expect(second.getByRole('button', { name: 'Начать кампанию' })).toHaveCount(0);
    await expect(start).toBeEnabled();
    await start.click();
    await expect(start).toHaveCount(0);
    const late = await enroll('controller');
    await commission(late, info, 'controller');
  } finally {
    await Promise.all(pages.map(page => page.close()));
    if (server) await new Promise<void>(resolve => server!.httpServer.close(() => resolve()));
    for (const [key, value] of previous) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    await rm(folder, { recursive: true, force: true });
  }
});
