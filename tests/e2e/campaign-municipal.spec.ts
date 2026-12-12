import { expect, test, type Page } from '@playwright/test';
import { applyCampaignCommand, joinCampaign, warehouse } from '../../src/campaign/engine';
import { starterAssembly } from '../../src/campaign/factory';
import { CYCLE_MINUTES, factoryId, type CampaignState } from '../../src/campaign/model';
import { advanceSoloCampaign, newSoloCampaign } from '../../src/campaign/solo';

const key = 'room-factory:solo-campaign:v1';
const start = Date.UTC(2026, 11, 12);
const at = (minute: number) => start + minute * 60_000;

function stockedPlant() {
  const state = newSoloCampaign();
  const player = state.players[0]!;
  const store = warehouse(state, factoryId(player.id));
  applyCampaignCommand(state, player, { type: 'start' }, start);
  applyCampaignCommand(state, player, { type: 'edit', revision: player.revision, command: starterAssembly('airframe') }, start);
  applyCampaignCommand(state, player, { type: 'port', building: player.factory.buildings.at(-1)!.id, enabled: true }, start);
  while (state.minute < 120 && (store.stock.airframe ?? 0) < 20) advanceSoloCampaign(state, at(state.minute + 1), 60_000);
  expect(store.stock.airframe).toBe(20);
  applyCampaignCommand(state, player, { type: 'edit', revision: player.revision, command: { type: 'pause', paused: true } }, at(state.minute));
  return state;
}

async function resume(page: Page, state: CampaignState, mobile: boolean) {
  await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  await page.clock.setFixedTime(at(state.minute));
  await page.goto('./');
  await page.evaluate(({ key, state }) => localStorage.setItem(key, JSON.stringify(state)), { key, state });
  await page.getByRole('link', { name: 'Одиночная кампания', exact: true }).click();
}

const read = (page: Page): Promise<CampaignState> => page.evaluate(key => JSON.parse(localStorage.getItem(key)!), key);

test('first income from the warehouse via the board, reviewed flight and subsequent sale', async ({ page, isMobile }, info) => {
  test.setTimeout(90000);
  const state = stockedPlant();
  const balance = state.players[0]!.factory.credits;
  const shot = (name: string) => page.screenshot({ scale: 'css', path: info.outputPath(name + '.png') });
  await resume(page, state, isMobile);
  await page.getByRole('link', { name: 'Завод', exact: true }).click();
  const factory = page.locator('#factory-municipal');
  await expect(factory.locator('.municipal-stock b')).toHaveText(['20', '4', '0', '0']);
  await page.getByRole('link', { name: 'Муниципальные заказы', exact: true }).click();
  const market = page.locator('#municipal-order');
  await expect(market).toBeFocused();
  await expect(market).toBeInViewport({ ratio: 0.98 });
  await expect(market).toContainText('72 кр.');
  await expect(market).toContainText('384 / 384');
  await page.getByRole('link', { name: 'Задачи', exact: true }).click();
  const board = page.locator('#board-municipal');
  await expect(board.locator('.municipal-stock b')).toHaveText(['20', '4', '0', '0']);
  await expect(board).toBeInViewport({ ratio: 0.98 });
  await shot('offer');
  await board.getByRole('button', { name: 'Принять муниципальный заказ' }).click();
  await expect(board.locator('.municipal-stock b')).toHaveText(['16', '4', '0', '0']);
  await expect(board).toContainText('288 / 384');
  await page.reload();
  await board.getByRole('link', { name: 'Назначить рейс' }).click();
  const review = page.locator('.municipal-review');
  await expect(review).toContainText('Завод «Управляющий»');
  await expect(review).toContainText('Сборочный хаб');
  await expect(review).toContainText('Силовая рама × 4 из резерва');
  await expect(review).toContainText('Муниципалитет оплатит');
  await expect(review).toContainText('До хаба');
  await expect(review.locator('select')).not.toHaveValue('');
  const pending = await read(page);
  expect(pending.contracts).toHaveLength(1);
  await expect(review).toContainText(pending.contracts[0]!.id);
  expect(pending.drones.some(drone => drone.route?.contract === pending.contracts[0]!.id)).toBe(false);
  const send = review.getByRole('button', { name: 'Отправить транспорт' });
  await expect(send).toBeInViewport({ ratio: 1 });
  await shot('review');
  await send.click();
  const card = page.locator('.frontier-context .municipal-card');
  await expect(card).toContainText('Подлёт за грузом');
  await expect(card.locator('.municipal-stock b')).toHaveText(['16', '4', '0', '0']);
  const flying = await read(page);
  const drone = flying.drones.find(vehicle => vehicle.route?.contract === pending.contracts[0]!.id)!;
  await page.reload();
  await expect(card).toContainText('Подлёт за грузом');
  await page.clock.setFixedTime(at(drone.pickupAt!));
  await expect(card).toContainText('Груз в пути');
  await expect(card.locator('.municipal-stock b')).toHaveText(['16', '0', '4', '0']);
  expect((await read(page)).players[0]!.factory.credits).toBe(balance);
  await shot('cargo');
  await page.clock.setFixedTime(at(drone.until));
  await expect(card).toContainText('+72 кр.');
  await expect(card).toContainText('Баланс завода · ' + (balance + 72) + ' кр.');
  await expect(card.locator('.municipal-stock b')).toHaveText(['16', '0', '0', '4']);
  await expect(card).toBeInViewport({ ratio: 0.98 });
  await shot('income');
  await page.reload();
  await expect(card).toContainText('+72 кр.');
  expect((await read(page)).players[0]!.factory.credits).toBe(balance + 72);
  await card.getByRole('link', { name: 'Выставить на бирже' }).click();
  const form = page.locator('[data-world-form="order"]');
  for (const [field, value] of Object.entries({ market: '', good: 'airframe', side: 'ask', quantity: '4', price: '18' })) {
    await expect(form.locator('[name=' + field + ']')).toHaveValue(value);
  }
  await form.getByRole('button', { name: 'Выставить заявку' }).click();
  await expect.poll(async () => (await read(page)).world!.orders.some(entry => entry.member === 'solo-director')).toBe(true);
  await page.clock.setFixedTime(at(drone.until + 6));
  await expect.poll(async () => (await read(page)).players[0]!.factory.credits).toBe(balance + 144);
});

test('expired reservation appears on the next cycle card', async ({ page, isMobile }, info) => {
  const state = stockedPlant();
  applyCampaignCommand(state, state.players[0]!, { type: 'world', command: { action: 'municipal-order', season: 1, cycle: 0 } }, at(state.minute));
  state.minute = CYCLE_MINUTES - 1;
  await resume(page, state, isMobile);
  await page.getByRole('link', { name: 'Задачи', exact: true }).click();
  const card = page.locator('#board-municipal');
  await expect(card).toContainText('Борт не успеет');
  await page.clock.setFixedTime(at(CYCLE_MINUTES));
  await expect(card).toContainText('Снят резерв · 4 ед.');
  await expect(card.locator('.municipal-stock b')).toHaveText(['20', '4', '0', '0']);
  await expect(card.getByRole('button', { name: 'Принять муниципальный заказ' })).toBeEnabled();
  await page.screenshot({ path: info.outputPath('expiry.png'), scale: 'css' });
});

test('two solo tabs accepting the same offer see one shared reservation', async ({ page, context, isMobile }) => {
  const state = stockedPlant();
  await resume(page, state, isMobile);
  await page.getByRole('link', { name: 'Задачи', exact: true }).click();
  const second = await context.newPage();
  await second.setViewportSize(page.viewportSize()!);
  await second.goto(page.url());
  const tabs = [page, second];
  const buttons = tabs.map(tab => tab.locator('#board-municipal').getByRole('button', { name: 'Принять муниципальный заказ' }));
  await Promise.all(buttons.map(button => expect(button).toBeEnabled()));
  await Promise.all(buttons.map(button => button.click()));
  for (const tab of tabs) {
    await expect(tab.locator('#board-municipal .municipal-stock b')).toHaveText(['16', '4', '0', '0']);
    await expect(tab.locator('#board-municipal')).toContainText('Назначить рейс');
    const saved = await read(tab);
    expect(saved.contracts).toHaveLength(1);
    expect(warehouse(saved, factoryId('solo-director')).reservations).toEqual({ [saved.contracts[0]!.id]: { airframe: 4 } });
  }
  await second.close();
});

for (const newcomer of [true, false]) test('funded bid beside ' + (newcomer ? 'first shipment' : 'exhausted budget'), async ({ page, isMobile }, info) => {
  const state = stockedPlant();
  if (!newcomer) {
    const player = state.players[0]!;
    applyCampaignCommand(state, player, { type: 'world', command: { action:'municipal-order', season:1, cycle:0 } }, at(state.minute));
    applyCampaignCommand(state, player, { type:'route', drone:state.drones[0]!.id, from:factoryId(player.id), to:state.contracts[0]!.to!,
      cargo:{ airframe:4 }, contract:state.contracts[0]!.id, repeat:false, batteryBelow:null }, at(state.minute));
    advanceSoloCampaign(state, at(CYCLE_MINUTES), 60_000, CYCLE_MINUTES);
    expect(state.contracts[0]!.accepted).toBe(4);
  }
  const now = at(state.minute);
  const balance = state.players[0]!.factory.credits;
  for (let i = 0; i < 4; i++) {
    const ally = joinCampaign(state, 'additional-' + i, 'Завод ' + i, 'foundry', 'airframe');
    warehouse(state, factoryId(ally.id)).stock.airframe = 4;
    applyCampaignCommand(state, ally, { type: 'world', command: { action: 'municipal-order', season: 1, cycle: newcomer ? 0 : 1 } }, now);
    if (!i) applyCampaignCommand(state, ally, { type: 'world', command: { action: 'order', side: 'bid', good: 'airframe', quantity: 3, price: 21 } }, now);
  }
  await resume(page, state, isMobile);
  await page.getByRole('link', { name: 'Задачи', exact: true }).click();
  const card = page.locator('#board-municipal');
  await expect(card).toContainText(newcomer ? 'Стартовый резерв · 96 кр.' : 'Субсидии не хватает');
  await expect(card).toContainText('0 / 384');
  await expect(card).toContainText('Силовая рама × 3 по 21 кр.');
  await expect(card.getByRole('button')).toHaveCount(newcomer ? 1 : 0);
  await page.screenshot({ scale: 'css', path: info.outputPath('budget.png') });
  await card.getByRole('link', { name: 'Проверить заявку' }).click();
  const form = page.locator('[data-world-form="order"]');
  await expect(form.locator('[name=quantity]')).toHaveValue('3');
  await expect(form.locator('[name=price]')).toHaveValue('21');
  expect((await read(page)).players[0]!.factory.credits).toBe(balance);
  await form.getByRole('button', { name: 'Выставить заявку' }).click();
  await expect.poll(async () => (await read(page)).players[0]!.factory.credits).toBe(balance + 63);
});
