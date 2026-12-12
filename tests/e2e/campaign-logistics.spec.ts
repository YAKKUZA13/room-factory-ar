import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { preview } from 'vite';
import { campaignView, createCampaign, joinCampaign } from '../../src/campaign/engine';
import { starterAssembly } from '../../src/campaign/factory';
import { completedTrainingFixture } from '../training-fixture';
import { nextFactorySite } from '../../src/campaign/factory-sites';
import { factoryId, FACTIONS, ROLES, type CampaignCommand, type CampaignView } from '../../src/campaign/model';


test('four players per faction approve and deliver direct orders between real factories', async ({ browser, playwright }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile-chromium', 'Eight independent browsers use a mix of desktop and mobile layouts.');
  test.setTimeout(120_000);
  const folder = await mkdtemp(join(tmpdir(), 'room-factory-logistics-'));
  const request = await playwright.request.newContext();
  const contexts: Awaited<ReturnType<typeof browser.newContext>>[] = [];
  const env = { ROOM_FACTORY_MINUTE_MS: '500', ROOM_FACTORY_CAMPAIGN_FILE: join(folder, 'campaign.json') };
  const previous = Object.entries(env).map(([key]) => [key, process.env[key]] as const);
  Object.assign(process.env, env);
  let server: Awaited<ReturnType<typeof preview>> | undefined;
  try {
    server = await preview({ preview: { host: '127.0.0.1', port: 0 }, logLevel: 'silent' });
    const address = server.httpServer.address();
    if (!address || typeof address === 'string') throw new Error('Веб-сервер тестовой кампании не запустился.');
    const root = `http://127.0.0.1:${address.port}/room-factory-ar/`;
    const api = `${root}api/campaign`;
    const players: { key: string; initial: CampaignView; page: Page }[] = [];
    const headers = (key: string) => ({ Authorization: `Bearer ${key}` });
    const state = async (key: string): Promise<CampaignView> => {
      const response = await request.get(`${api}/state`, { headers: headers(key) });
      expect(response.ok()).toBe(true);
      return response.json();
    };
    const command = (key: string, data: CampaignCommand) => request.post(`${api}/command`, { headers: headers(key), data });
    const ownStore = (view: CampaignView) => view.warehouses.find(store => store.id === factoryId(view.player.id))!;

    for (const faction of FACTIONS) {
      for (let index = 0; index < 4; index++) {
        const role = ROLES[index % ROLES.length]!;
        const name = `${faction === 'foundry' ? 'Литейщик' : 'Монтажник'} ${index + 1}`;
        const password = 'campaign-e2e-secret';
        const registered = await request.post(`${api}/register`, { data: { login: `${faction}-${index + 1}`, password, confirmPassword: password } });
        expect(registered.status()).toBe(201);
        const { key } = await registered.json();
        const response = await request.post(`${api}/join`, { headers: headers(key),
          data: { faction, role, name, training: completedTrainingFixture() } });
        expect(response.status()).toBe(201);
        const initial: CampaignView = await response.json();
        const placed = await command(key, { type: 'edit', revision: initial.player.revision, command: starterAssembly(role) });
        expect(placed.ok()).toBe(true);
        const assembled: CampaignView = await placed.json();
        expect((await command(key, { type: 'port', building: assembled.player.factory.buildings.at(-1)!.id, enabled: true })).ok()).toBe(true);
        const mobile = index === 1 && faction === 'relay' || index === 2 && faction === 'foundry';
        const context = await browser.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 960 },
          isMobile: mobile, hasTouch: mobile, reducedMotion: 'reduce' });
        contexts.push(context);
        const page = await context.newPage();
        await page.addInitScript(token => sessionStorage.setItem('room-factory-campaign-key', token), key);
        players.push({ key, initial, page });
      }
    }
    const host = players[0]!;
    expect((await command(host.key, { type: 'start' })).ok()).toBe(true);
    await Promise.all(players.map(async ({ page, initial }) => {
      await page.goto(`${root}?campaign=map`);
      await expect(page.locator('.frontier-factory-site')).toHaveCount(4);
      await expect(page.locator('.frontier-cluster[data-cluster^=rival-]')).toHaveCount(2);
      await expect(page.locator('.frontier-factory-site[data-personal=true]')).toHaveAttribute('data-depot', ownStore(initial).id);
      const positions = await page.locator('.frontier-factory-site').evaluateAll(nodes => nodes.map(node => node.getAttribute('transform')));
      expect(new Set(positions).size).toBe(4);
    }));
    await host.page.screenshot({ path: testInfo.outputPath('map-4v4.png') });

    const teams = [
      { sender: players[0]!, recipient: players[1]!, voter: players[2]!, good: 'airframe' },
      { sender: players[6]!, recipient: players[7]!, voter: players[4]!, good: 'controller' },
    ] as const;
    const [team] = teams;
    const route = (from: string, to: string, drone: string): CampaignCommand => ({ type: 'route', from, to, drone,
      cargo: { airframe: 2 }, repeat: false, batteryBelow: null, contract: null });
    const unauthorized = await command(host.key, route(ownStore(team.sender.initial).id, ownStore(teams[1].recipient.initial).id, host.initial.drones[0]!.id));
    expect(unauthorized.status()).toBe(400);
    expect(await unauthorized.json()).toMatchObject({ error: expect.stringMatching(/фракции/) });

    await Promise.all(teams.map(async ({ sender, recipient, voter, good }, index) => {
      const from = ownStore(sender.initial);
      const to = ownStore(recipient.initial);
      expect(from.sector).not.toBe(to.sector);
      await expect.poll(async () => (ownStore(await state(sender.key)).stock[good] ?? 0), { timeout: 25_000 }).toBeGreaterThan(0);
      await recipient.page.locator(`.frontier-factory-site[data-depot="${from.id}"]`).click();
      await recipient.page.getByRole('link', { name: 'Заказать у завода', exact: true }).click();
      const orderForm = recipient.page.locator('#campaign-contract');
      await expect(orderForm.getByLabel('Поставщик')).toHaveValue(sender.initial.player.id);
      await orderForm.getByLabel('Товар').selectOption(good);
      await orderForm.getByLabel('Количество').fill('1');
      await orderForm.getByRole('button', { name: 'Открыть контракт' }).click();
      await expect.poll(async () => (await state(sender.key)).contracts.some(order => order.requestedSupplier === sender.initial.player.id)).toBe(true);
      const contract = (await state(sender.key)).contracts.find(order => order.requestedSupplier === sender.initial.player.id)!;
      const page = sender.page;
      await page.getByRole('link', { name: 'Задачи', exact: true }).click();
      await page.getByRole("link",{name:"Открыть контракт",exact:true}).click();
      await page.getByRole('button', { name: 'Подтвердить и зарезервировать груз', exact: true }).click();
      await expect.poll(async () => ownStore(await state(sender.key)).reservations?.[contract.id]?.[good]).toBe(1);
      await page.getByRole('link', { name: 'Карта', exact: true }).click();
      const marker = (id: string) => page.locator(`.frontier-factory-site[data-depot="${id}"]`);
      await page.getByRole('button', { name: 'Отправить груз', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Куда доставить?' })).toBeVisible();
      await marker(to.id).click();
      await expect(page.getByRole('heading', { name: 'Груз рейса' })).toBeVisible();
      await expect(page.locator('.frontier-planned')).toHaveCount(1);
      await page.getByRole('combobox', { name: 'Контракт', exact: true }).selectOption(contract.id);
      await expect(page.locator('[data-cargo-total]')).toHaveText('1/32');
      if (index === 0) await page.screenshot({ path: testInfo.outputPath('dispatch-4v4.png') });
      await page.getByRole('button', { name: 'Отправить транспорт', exact: true }).click();
      await expect(page.locator('.frontier-feedback')).toContainText('ждёт решения фракции');
      const before = await state(sender.key);
      const motion = before.factionProposals?.find(proposal => proposal.command.type === 'route' && proposal.command.contract === contract.id)!;
      expect(motion.status).toBe('pending');
      const vote = { type: 'vote', proposal: motion.id, approve: true } satisfies CampaignCommand;
      expect((await command(recipient.key, vote)).ok()).toBe(true);
      expect((await state(sender.key)).factionProposals?.find(proposal => proposal.id === motion.id)?.status).toBe('pending');
      const approval = await command(voter.key, vote);
      expect(approval.ok()).toBe(true);
      const underway: CampaignView = await approval.json();
      expect(underway.factionProposals?.find(proposal => proposal.id === motion.id)?.status).toBe('executed');
      await expect(page.locator('.frontier-live').first()).toBeAttached();
      const vehicle = underway.drones.find(drone => drone.route?.from === from.id && drone.route.to === to.id)!;
      expect(vehicle).toMatchObject({ phase: 'pickup', cargo: {} });
      expect(underway.warehouses.find(store => store.id === from.id)?.reservations?.[vehicle.id]?.[good]).toBe(1);
      expect(vehicle?.flight?.at(-1)?.warehouse).toBe(to.id);
      const trackingLink = page.locator('#campaign-contracts a[href="#territory/vehicle/' + encodeURIComponent(vehicle.id) + '"]');
      await expect(trackingLink).toHaveCount(1);
      await page.getByRole('link',{name:'Рынок',exact:true}).click();
      await trackingLink.click();
      await expect(page.locator('.trip-strip')).toBeVisible();
      await expect(page.locator('.frontier-drone[aria-pressed=true]')).toHaveAttribute('data-aircraft',vehicle.id);
      await expect.poll(async () => ownStore(await state(recipient.key)).stock[good], { timeout: 25_000 }).toBe(1);
      await expect.poll(async () => (await state(sender.key)).drones.find(drone => drone.id === vehicle.id)?.trips).toBe(1);
      const source = await state(sender.key);
      expect(source.player.produced[good]! - (ownStore(source).stock[good] ?? 0)).toBe(1);
    }));

    await host.page.getByRole('link', { name: 'Хроника', exact: true }).click();
    await expect(host.page.locator('#campaign-contribution .frontier-stat').filter({ hasText: 'Доставлено' }).first()).toContainText('1 ед.');
    await host.page.getByRole('link', { name: 'Карта', exact: true }).click();
    await host.page.getByRole('button', { name: 'Показать мой завод', exact: true }).click();
    await expect(host.page.locator('.frontier-scene')).toHaveAttribute('data-detail', 'site');
    await expect(host.page.locator('.frontier-factory-site[data-personal=true]')).toBeVisible();
    await host.page.screenshot({ path: testInfo.outputPath('industrial-park.png') });

    // Use the same live 4v4 campaign to check the municipal shortcut and an actual mobile vote.
    const before = await state(host.key);
    await host.page.getByRole('link', { name: 'Задачи', exact: true }).click();
    const card = host.page.locator('#board-municipal');
    await card.getByRole('button', { name: 'Принять муниципальный заказ' }).click();
    await card.getByRole('link', { name: 'Назначить рейс' }).click();
    const review = host.page.locator('.municipal-review');
    await expect(review).toContainText('51%');
    await review.getByRole('button', { name: 'Предложить рейс' }).click();
    const tracking = host.page.locator('.frontier-context .municipal-card');
    await expect(tracking).toContainText('за 1 из 3');
    const pending = await state(host.key);
    const order = pending.contracts.find(entry => entry.municipal && entry.supplier === host.initial.player.id)!;
    expect(ownStore(pending).reservations?.[order.id]).toEqual({ airframe: 4 });
    expect((await state(players[4]!.key)).contracts.some(entry => entry.id === order.id)).toBe(false);
    const approve = async (page: Page) => {
      await page.getByRole('link', { name: 'Голосования', exact: true }).click();
      const proposal = page.locator('[data-faction-proposal]').filter({ hasText: 'заказ ' + order.id });
      await proposal.getByRole('button', { name: 'За', exact: true }).click();
      await expect(proposal).toContainText('Ваш голос · за');
    };
    await approve(team.recipient.page);
    await expect(tracking).toContainText('за 2 из 3');
    await expect(host.page.locator('.campaign-message')).toBeHidden();
    expect((await state(host.key)).drones.some(vehicle => vehicle.route?.contract === order.id)).toBe(false);
    await host.page.screenshot({ path: testInfo.outputPath('municipal-vote.png') });
    await approve(team.voter.page);
    await expect(tracking).toContainText('+72 кр.', { timeout: 25000 });
    await expect(host.page.locator('.campaign-message')).toBeHidden();
    expect((await state(host.key)).player.factory.credits).toBe(before.player.factory.credits + 72);
    await host.page.screenshot({ path: testInfo.outputPath('municipal-receipt.png') });
  } finally {
    await Promise.all(contexts.map(context => context.close()));
    if (server) await new Promise<void>((resolve, reject) => server!.httpServer.close(error => error ? reject(error) : resolve()));
    await request.dispose();
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(folder, { recursive: true, force: true });
  }
});

test('a map snapshot with 700 factories per side opens a park without drawing every factory at once', async ({ page,isMobile }, testInfo) => {
  await page.setViewportSize(isMobile ? {width:390,height:844} : {width:1440,height:900});
  const campaign = createCampaign();
  const viewer = joinCampaign(campaign, 'pilot', 'Наблюдатель', 'foundry', 'airframe');
  for (const faction of FACTIONS) {
    const first = faction === viewer.faction ? 1 : 0;
    for (let index = first; index < 700; index++) {
      const location = nextFactorySite(campaign, faction)!;
      const id = `${faction}-${index}`;
      const name = `Завод ${index + 1}`;
      campaign.players.push({ ...viewer, id, name, faction });
      campaign.warehouses.push({ id: factoryId(id), label: name, faction, ...location, capacity: 144, stock: {} });
    }
  }
  const snapshot = campaignView(campaign, viewer, 60_000);
  await page.addInitScript(() => sessionStorage.setItem('room-factory-campaign-key', 'a'.repeat(43)));
  await page.route('**/api/campaign/status', route => route.fulfill({ json: { enabled: true } }));
  await page.route('**/api/campaign/state', route => route.fulfill({ json: snapshot }));
  await page.goto('?campaign=map');
  await expect(page.locator('.frontier-cluster')).toHaveCount(4);
  await expect(page.locator('.frontier-cluster text')).toHaveText(['350', '350', '350', '350']);
  await expect(page.locator('.frontier-factory-site')).toHaveCount(1);
  await page.screenshot({ path: testInfo.outputPath('map-700v700.png') });
  await page.locator('.frontier-cluster[data-cluster^=sector-]').first().click();
  await expect(page.locator('.frontier-cluster[data-cluster^=park-]').first()).toBeVisible();
  await page.locator('.frontier-cluster[data-cluster^=park-]').first().click();
  await expect(page.locator('.frontier-scene')).toHaveAttribute('data-detail', 'site');
  const visible = await page.locator('.frontier-factory-site').count();
  expect(visible).toBeGreaterThanOrEqual(87);
  expect(visible).toBeLessThan(350);
  await page.screenshot({ path: testInfo.outputPath('park-700v700.png') });
});
