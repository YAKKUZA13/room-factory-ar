import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { preview } from 'vite';
import { advanceCampaign, applyCampaignCommand, campaignView, createCampaign, joinCampaign, warehouse } from '../../src/campaign/engine';
import { starterAssembly } from '../../src/campaign/factory';
import { FACTIONS, factoryId, hubId, type CampaignView } from '../../src/campaign/model';
import { reserveCargo } from '../../src/campaign/reservations';

function fixture(epoch: number) {
  const state = createCampaign();
  for (const faction of FACTIONS) {
    for (const [i, role] of (['battery','controller','airframe','airframe'] as const).entries()) {
      const player = joinCampaign(state, faction+i, ['Энергия','Сигнал','Каркас','Ротор'][i] + ' ' + (faction === 'foundry' ? 'А' : 'Б'), faction, role);
      applyCampaignCommand(state, player, { type: 'edit', revision: 0, command: starterAssembly(role) }, epoch);
      applyCampaignCommand(state, player, { type: 'port', building: player.factory.buildings.at(-1)!.id, enabled: true }, epoch);
    }
  }
  applyCampaignCommand(state, state.players[0]!, { type: 'start' }, epoch);
  return state;
}

test('4v4 replenishment from the warning via the real dispatcher and three approvals', async ({ page, isMobile, request }, info) => {
  test.setTimeout(90000);
  const dir = await mkdtemp(join(tmpdir(), 'rf-supply-'));
  const file = join(dir, 'campaign.json');
  const minuteMs = 1000;
  const env = { ROOM_FACTORY_CAMPAIGN_FILE: file, ROOM_FACTORY_MINUTE_MS: String(minuteMs) };
  const previous = Object.entries(env).map(([key]) => [key, process.env[key]] as const);
  Object.assign(process.env, env);
  let server: Awaited<ReturnType<typeof preview>> | undefined;
  try {
    const campaign = fixture(Date.now() - 8 * minuteMs);
    const keys: Record<string,string> = {};
    const tokens = campaign.players.map(player => {
      const token = randomBytes(32).toString('base64url');
      keys[createHash('sha256').update(token).digest('hex')] = player.id;
      return token;
    });
    await writeFile(file, JSON.stringify({ campaign, minuteMs, keys }));
    server = await preview({ preview: { host: '127.0.0.1', port: 0 }, logLevel: 'silent' });
    const address = server.httpServer.address();
    if (!address || typeof address === 'string') throw new Error('Временный сервер не запустился.');
    const root = `http://127.0.0.1:${address.port}/room-factory-ar/`;
    const headers = (index: number) => ({ Authorization: 'Bearer ' + tokens[index] });
    const read = async (): Promise<CampaignView> => (await request.get(root+'api/campaign/state', { headers: headers(0) })).json();
    await page.setViewportSize(isMobile ? { width:390, height:844 } : { width:1440, height:900 });
    await page.addInitScript(token => sessionStorage.setItem('room-factory-campaign-key',token), tokens[0]!);
    await page.goto(root+'?campaign=map');
    const warning = page.locator('#campaign-brief .flow-alert');
    await expect(warning).toContainText('исчерпания');
    await warning.click();
    const flow = page.locator('#factory-flow');
    await expect(flow).toBeFocused();
    await expect(flow).toContainText('Склад фракции');
    await expect(flow).not.toContainText('Энергия Б');
    expect(await page.locator('.campaign').evaluate(el => el.scrollWidth)).toBeLessThanOrEqual(isMobile ? 390 : 1440);
    await expect(flow.getByRole('link', { name: 'Проверить рейс · 12 ед.' })).toBeInViewport({ ratio: 0.99 });
    await page.screenshot({ scale: 'css', path: info.outputPath('supply.png') });
    await flow.getByRole('link', { name: 'Проверить рейс · 12 ед.' }).click();
    await expect(page.locator('.frontier-manifest [data-good=lithium]')).toHaveValue('12');
    await expect(page.locator('.dispatch-payer')).toContainText('51%');
    await page.locator('[data-dispatch-button]').click();
    await expect(page.locator('.frontier-feedback')).toContainText('ждёт решения');
    const pending = await read();
    const vote = { type: 'vote', proposal: pending.factionProposals![0]!.id, approve: true };
    const approve = async (index: number) => expect((await request.post(root+'api/campaign/command', { headers: headers(index), data: vote })).ok()).toBe(true);
    await approve(1);
    expect((await read()).warehouses.find(store => store.id === hubId('foundry'))?.stock.lithium).toBe(12);
    await approve(2);
    await page.getByRole('link', { name: 'Завод', exact: true }).click();
    await page.reload();
    await expect(flow).toContainText('Загружено');
    await flow.locator('.supply-transit').scrollIntoViewIfNeeded();
    await page.screenshot({ scale: 'css', path: info.outputPath('inbound.png') });
    await expect(flow).toContainText('Принято', { timeout: 20000 });
    await expect.poll(async () => (await read()).player.produced.battery, { timeout: 30000 }).toBeGreaterThan(5);
    await page.getByRole('link', { name: 'Задачи', exact: true }).click();
    await expect(page.locator('#board-supply')).toContainText('месторождению', { timeout: 40000 });
    const confirmed=await read();
    expect(confirmed.player.received?.lithium).toBe(12);
    expect(confirmed.player.contribution?.total.delivered).toBe(12);
    expect(confirmed.warehouses.find(store=>store.id===hubId('foundry'))?.stock.lithium).toBe(0);
    const summary=page.locator('#return-summary');
    await expect(summary).toContainText('Разгружено на заводе · Литиевое сырьё × 12');
    await expect(summary).toContainText('Доставлено '+confirmed.player.contribution!.total.delivered);
    await page.reload();
    await expect(summary.locator('details').first()).toHaveAttribute('open','');
    await page.screenshot({ scale:'css', path:info.outputPath('confirmed.png') });
    await page.locator('#board-supply a').first().click();
    await expect(page).toHaveURL(/#territory\/\d+$/);
  } finally {
    await server?.close();
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(dir, { recursive:true, force:true });
  }
});

test('direct purchase, exchange, partial reservation and full warehouse choices', async ({ page, isMobile }, info) => {
  await page.setViewportSize(isMobile ? { width:390, height:844 } : { width:1440, height:900 });
  const start = Date.now();
  const state = fixture(start);
  const player = state.players[0]!;
  const supplier = state.players[1]!;
  const store = warehouse(state, factoryId(player.id));
  const source = warehouse(state, factoryId(supplier.id));
  reserveCargo(store, 'Бронь', { lithium: 4 });
  source.stock.lithium = 5;
  state.world!.orders.push({ id: 'ask', member: supplier.id, faction: player.faction, side: 'ask', good: 'lithium', amount: 8, price: 4 });
  await page.addInitScript(() => sessionStorage.setItem('room-factory-campaign-key', 'a'.repeat(43)));
  await page.route('**/api/campaign/status', route => route.fulfill({ json: { enabled:true } }));
  await page.route('**/api/campaign/state*', route => route.fulfill({ json: campaignView(state, player, 60000) }));
  await page.route('**/api/campaign/identity', route => route.fulfill({ json: { login: player.id } }));
  await page.goto('?campaign=map#production/supply');
  const flow = page.locator('#factory-flow');
  await expect(flow.locator('.stock-stats b')).toHaveText(['6','0','4','0']);
  await flow.getByRole('link', { name: /Подготовить заказ/ }).click();
  const contract = page.locator('#campaign-contract');
  await expect(contract.locator('[name=supplier]')).toHaveValue(supplier.id);
  await expect(contract.locator('[name=good]')).toHaveValue('lithium');
  await expect(contract.locator('[name=quantity]')).toHaveValue('5');
  await contract.locator('[name=price]').fill('7');
  await expect(contract.locator('output')).toContainText('35 кр.');
  await page.goBack();
  await flow.getByRole('link', { name: /Купить/ }).click();
  const order = page.locator('[data-world-form=order]');
  await expect(order.locator('[name=side]')).toHaveValue('bid');
  await expect(order.locator('[name=quantity]')).toHaveValue('8');
  await expect(order.locator('output')).toContainText('32 кр.');
  advanceCampaign(state,start+60,1);
  store.stock.battery = 140;
  await page.goto('?campaign=map#production/supply');
  await page.reload();
  await expect(flow).toContainText('Склад заполнен');
  await expect(flow).toContainText('Вывоз');
  await page.screenshot({ scale:'css', path:info.outputPath('capacity.png') });
  await flow.getByRole('link', { name:'Настроить отгрузку' }).click();
  await expect(page.locator('#factory-ports summary')).toBeFocused();
});
