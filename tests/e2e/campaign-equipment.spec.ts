import { expect, test, type Page } from '@playwright/test';
import { applyCampaignCommand, campaignView, createCampaign, joinCampaign, warehouse } from '../../src/campaign/engine';
import { factoryId, type CampaignCommand } from '../../src/campaign/model';
import { factoryPolicy } from '../../src/campaign/world-model';
import { plantConditions } from '../../src/campaign/plant';
import { RESEARCH, type EquipmentId, type ResearchId } from '../../src/campaign/content';
import { recipeOf } from '../../src/core/recipes';
import type { Building } from '../../src/core/types';

async function workshop(page: Page, mobile: boolean, stopped = false) {
  await page.setViewportSize(mobile ? { width:390, height:844 } : { width:1440, height:900 });
  const state = createCampaign();
  const player = joinCampaign(state, 'operator', 'Оператор', 'foundry', 'airframe', 'complete');
  joinCampaign(state, 'rival', 'Соперник', 'relay', 'battery');
  applyCampaignCommand(state, player, { type:'start' }, Date.now());
  state.world!.technologies.foundry = Object.keys(RESEARCH) as ResearchId[];
  player.factory.buildings = [];
  player.ports = ['metal'];
  const policy = factoryPolicy(player);
  function add(id:string, x:number, z:number, type:Building['type'], equipment:EquipmentId, props:Partial<Building> = {}) {
    const b: Building = { id, x, z, type, enabled:true, purchaseSource:'credits', rotation:0, progress:0, buffer:[], ...props };
    if (type === 'processor') {
      b.buffer = [...recipeOf(b).inputs];
      b.progress = recipeOf(b).seconds * .46;
    }
    player.factory.buildings.push(b);
    policy.machinery[id] = { equipment, speed:1, wear:0, heat:0 };
    return b;
  }
  add('mine',1,4,'extractor','standard',{ rotation:1, resource:'ore', progress:1 });
  add('in',2,4,'conveyor','standard',{ rotation:1, buffer:['ore'], progress:.3 });
  const belt = add('belt',3,4,'conveyor','standard',{ rotation:1, buffer:['ore'], progress:.5 });
  const metal = add('metal',4,4,'processor','furnace',{ recipe:'plate', rotation:1 });
  const press = add('press',1,1,'processor','press',{ recipe:'frame' });
  const board = add('board',4,1,'processor','lithography',{ recipe:'board' });
  const reactor = add('tank',7,1,'processor','reactor',{ recipe:'plastic' });
  const robot = add('assembly',7,4,'processor','assembler',{ recipe:'drone' });
  add('fan',1,6,'generator','liquid');
  add('grid',4,6,'generator','transformer');
  add('grid2',7,6,'generator','transformer');
  add('upper',4,4,'generator','generator',{ level:1 });
  add('extra',7,4,'processor','testbench',{ level:1, recipe:'avionics' });
  const store = warehouse(state, factoryId(player.id));
  store.stock = { gears:2, lubricant:2 };
  policy.machinery.metal!.wear = 28;
  if (stopped) {
    belt.buffer = ['copper'];
    belt.progress = .75;
    metal.output = ['plate'];
    metal.buffer = [];
    metal.progress = 0;
    store.stock.ore = store.capacity - 4;
    press.enabled = false;
    board.buffer = [];
    board.progress = 0;
    policy.machinery[reactor.id]!.heat = 82;
    policy.machinery[robot.id]!.wear = 100;
  }
  plantConditions(state,player);
  let reject = false;
  const snapshot = () => campaignView(state,player,60_000);
  await page.addInitScript(() => sessionStorage.setItem('room-factory-campaign-key','a'.repeat(43)));
  await page.route('**/api/campaign/state', route => route.fulfill({ json:snapshot() }));
  await page.route('**/api/campaign/command', async route => {
    if (reject) {
      reject = false;
      await route.fulfill({ status:400, json:{ error:'Сервер отклонил модификацию.' } });
      return;
    }
    applyCampaignCommand(state, player, route.request().postDataJSON() as CampaignCommand, Date.now());
    await route.fulfill({ json:snapshot() });
  });
  await page.goto('?campaign=factory&mode=3d&debug=1');
  const overview = page.getByTestId('floor-overview');
  await expect(overview).toHaveAttribute('aria-pressed','true');
  return { overview, store, policy, player, rejectNext:() => { reject = true; } };
}

async function stats(page: Page, name:string) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const stats = await page.evaluate(() => {
    const { drawCalls, triangles, geometries, textures, buildings } = window.__ROOM_FACTORY_DEBUG__!.getDiagnostics();
    return { drawCalls, triangles, geometries, textures, buildings };
  });
  console.log(name, JSON.stringify(stats));
  return stats;
}

for (const stopped of [false,true]) test('industrial line ' + (stopped ? 'stalled' : 'working'), async ({ page, isMobile }, info) => {
  const { overview } = await workshop(page,isMobile,stopped);
  const name = stopped ? 'stalled' : 'working';
  await stats(page,name + '-overview');
  await page.screenshot({ scale:'css',path:info.outputPath(name + '-overview.png') });
  await overview.click();
  await expect(overview).toHaveAttribute('aria-pressed','false');
  await stats(page,name + '-floor');
  await page.mouse.move(isMobile ? 194 : 720, isMobile ? 420 : 450);
  await page.mouse.wheel(0,-930);
  await page.waitForTimeout(500);
  await stats(page,name + '-close');
  await page.screenshot({ scale:'css',path:info.outputPath(name + '-close.png') });
  if (!stopped) {
    await page.getByTestId('btn-pause').click();
    await expect(page.getByTestId('btn-pause')).toHaveText('▶');
    await expect(page.locator('.line-picker')).toContainText('Завод остановлен');
    await page.screenshot({ scale:'css',path:info.outputPath('paused.png') });
  }
});

test('pick behind the second floor, preview, refuse, repair and reuse without leaking models', async ({page,isMobile}, info) => {
  test.setTimeout(110000);
  const { player,policy,rejectNext,store } = await workshop(page,isMobile);
  await page.locator('.line-picker').selectOption('upper');
  await expect(page.getByTestId('floor-current')).toHaveText('02');
  await page.locator('.line-picker').selectOption('metal');
  await expect(page.getByTestId('floor-current')).toHaveText('01');
  const current = page.locator('.workshop-profile strong');
  await expect(current).toHaveText('Доменная печь');
  await page.screenshot({ scale:'css',path:info.outputPath('chain.png') });
  const button = (id:string) => page.locator('[data-gear="'+id+'"]');
  const apply = page.locator('[data-equipment-apply]');
  const quote = page.locator('[data-workshop-spec]');
  await page.locator('.workshop-settings summary').click();
  await expect(button('buffer')).toBeAttached();
  const strip = page.locator('.gear-models');
  await strip.evaluate(row => { row.scrollLeft = row.scrollWidth; });
  const scroll = await strip.evaluate(row => row.scrollLeft);
  expect(scroll).toBeGreaterThan(0);
  await page.locator('[data-speed] input').dispatchEvent('input');
  expect(await strip.evaluate(row => row.scrollLeft)).toBe(scroll);
  await button('arc').click();
  await expect(button('arc').locator('canvas')).toBeVisible();
  await expect(quote).toContainText('Износ / мин');
  await expect(apply).toContainText('100 кр.');
  await page.locator('.workshop-settings').evaluate(element => element.scrollIntoView({block:'start'}));
  await page.screenshot({ scale:'css',path:info.outputPath('preview.png') });
  await page.locator('[data-equipment-cancel]').click();
  await expect(apply).toBeDisabled();
  await button('arc').click();
  rejectNext();
  await apply.click();
  await expect(page.getByText('Сервер отклонил модификацию.',{exact:true})).toBeVisible();
  await expect(current).toHaveText('Доменная печь');
  expect(player.factory.credits).toBe(900);
  await apply.click();
  await expect(current).toHaveText('Дуговая печь');
  expect(player.factory.credits).toBe(800);
  await page.locator('[data-equipment-repair]').click();
  await expect.poll(() => policy.machinery.metal!.wear).toBe(0);
  expect(store.stock.gears).toBe(1);
  expect(store.stock.lubricant).toBe(1);
  const first = await stats(page,'arc-first');
  for (let i=0; i<3; i++) {
    await button('furnace').click();
    await expect(quote).toContainText('Из лотка');
    await apply.click();
    await expect(current).toHaveText('Доменная печь');
    await button('arc').click();
    await apply.click();
    await expect(current).toHaveText('Дуговая печь');
  }
  expect(player.factory.credits).toBe(800);
  const last = await stats(page,'arc-final');
  expect(last.geometries).toEqual(first.geometries);
  expect(last.textures).toEqual(first.textures);
  expect(last.drawCalls).toEqual(first.drawCalls);
});

test('wrong ingredient and full store recover precisely one item',async ({page,isMobile}) => {
  const { policy } = await workshop(page,isMobile,true);
  const menu = page.locator('.line-picker');
  for (const phrase of ['Неверный ингредиент','Склад заполнен','Модуль выключен','Нужен ремонт','Перегрев','Ожидает сырьё'])
    await expect(menu).toContainText(phrase);
  await menu.selectOption('belt');
  await expect(page.locator('.workshop-reason')).toContainText('Неверный ингредиент');
  await page.locator('[data-extract-cargo]').click();
  await expect(page.locator('.workshop-cargo')).toBeHidden();
  expect(policy.salvage?.cargo).toEqual({ copper:1 });
  await menu.selectOption('metal');
  await expect(page.locator('.workshop-reason')).toContainText('склад заполнен');
  await page.locator('[data-extract-cargo]').click();
  await expect(page.locator('.workshop-cargo')).toBeHidden();
  expect(policy.salvage?.cargo).toEqual({ copper:1, plate:1 });
});
