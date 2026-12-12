import { expect, test, type Page } from '@playwright/test';
import { TRANSPORT, type TransportId } from '../../src/campaign/content';
import { applyCampaignCommand, warehouse } from '../../src/campaign/engine';
import { factoryId, hubId, type CampaignState } from '../../src/campaign/model';
import { advanceSoloCampaign, newSoloCampaign } from '../../src/campaign/solo';
import { assembleVehicle } from '../../src/campaign/world';

const key = 'room-factory:solo-campaign:v1';
const epoch = Date.UTC(2026,11,12);
const read = (page:Page): Promise<CampaignState> => page.evaluate(k => JSON.parse(localStorage.getItem(k)!),key);
async function open(page:Page, mobile:boolean, state:CampaignState) {
  await page.setViewportSize(mobile ? {width:390,height:844} : {width:1440,height:900});
  await page.clock.setFixedTime(epoch + state.minute*60000);
  await page.goto('./');
  await page.evaluate(({key,state}) => localStorage.setItem(key,JSON.stringify(state)),{key,state});
  await page.getByRole('link',{ name:'Одиночная кампания', exact:true }).click();
}

test('all eleven fleet types, roster and map markers share one library',async ({page,isMobile}, info) => {
  const state = newSoloCampaign();
  const player = state.players[0]!;
  applyCampaignCommand(state,player,{type:'start'},epoch);
  state.drones = state.drones.filter(d => d.faction !== player.faction);
  const keys = Object.keys(TRANSPORT) as TransportId[];
  const fleet = keys.map(id => assembleVehicle(state,player.faction,id,hubId(player.faction)));
  const cargo = fleet.find(d => d.vehicle === 'cargo')!;
  const hub = warehouse(state,cargo.home);
  hub.stock.ore = 12;
  applyCampaignCommand(state,player,{ type:'route',drone:cargo.id,from:hub.id,to:factoryId(player.id),
    cargo:{ore:12},contract:null,repeat:false,batteryBelow:null },epoch);
  Object.assign(fleet.find(d => d.vehicle==='heavy')!,{phase:'maintenance',until:18});
  await open(page,isMobile,state);
  await page.getByRole('link',{name:'Флот',exact:true}).click();
  const cards = page.locator('.fleet-card');
  await expect(cards).toHaveCount(keys.length);
  await expect(page.locator('symbol[id^=fleet-art-]')).toHaveCount(keys.length);
  await expect(page.locator('#campaign-fleet canvas')).toHaveCount(0);
  for(const [index,id] of keys.entries()) {
    const card = cards.nth(index);
    await expect(card.locator('h3')).toHaveText(TRANSPORT[id][0]);
    await expect(card.locator('use')).toHaveAttribute('href','#fleet-art-'+id);
    expect(await card.locator('use').evaluate(el => (el as SVGGraphicsElement).getBBox().width)).toBeGreaterThan(50);
    expect(await card.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
  }
  await expect(cards.nth(1)).toContainText('Свободно · 20');
  await expect(cards.nth(1)).toContainText('Руда × 12');
  await expect(cards.nth(2)).toContainText('На обслуживании');
  const screenshot = (name:string) => page.screenshot({path:info.outputPath(name+'.png'),scale:'css'});
  await cards.nth(1).evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
  await screenshot('fleet');
  if(!isMobile) {
    await page.setViewportSize({width:1440,height:2000});
    await page.locator('#campaign-fleet').screenshot({path:info.outputPath('gallery.png'),scale:'css'});
    await page.setViewportSize({width:1440,height:900});
  }
  await cards.nth(5).getByRole('button',{name:'На карте'}).click();
  const pane = page.locator('.frontier-context');
  await expect(pane).toContainText(TRANSPORT.crawler[0]);
  await expect(page.locator('.frontier-drone[aria-pressed=true] path')).toHaveAttribute('data-silhouette','crawler');
  await expect(page.locator('.frontier-drone[aria-pressed=true]')).toBeInViewport();
  await screenshot('map');
  await pane.getByRole('button',{name:'← Флот'}).click();
  for(const id of keys) {
    await expect(page.locator('.frontier-roster [data-silhouette="'+id+'"]')).toHaveCount(1);
    await expect(page.locator('.frontier-drone [data-silhouette="'+id+'"]')).toHaveCount(1);
  }
  await screenshot('roster');
  await page.getByRole('link',{name:'Флот',exact:true}).click();
  await cards.nth(5).getByRole('button',{name:'Назначить рейс'}).click();
  await expect(pane).toContainText('Где забрать груз?');
  expect((await read(page)).drones.find(d=>d.vehicle==='crawler')?.route).toBeNull();
});

function assembledDrone() {
  const state = newSoloCampaign();
  const player = state.players[0]!;
  applyCampaignCommand(state,player,{type:'start'},epoch);
  const store = warehouse(state,factoryId(player.id));
  const module = { enabled:true, rotation:0, progress:0, purchaseSource:'credits', buffer:[] } as const;
  player.factory.buildings = [
    { ...module, id:'gen', type:'generator', x:0,z:0,buffer:[] },
    { ...module, id:'assembly', type:'processor', recipe:'drone', x:4,z:4,buffer:['airframe','avionics'] },
  ];
  player.ports=['assembly'];
  player.starterBlueprint='complete';
  advanceSoloCampaign(state,epoch+5*60000,60000);
  expect(store.stock.drone).toBe(1);
  return {state,store};
}

test('the 3D station links to commissioning after the warehouse receives a drone', async ({page,isMobile}, info) => {
  const {state} = assembledDrone();
  await open(page,isMobile,state);
  await page.getByRole('link',{name:'Завод',exact:true}).click();
  await page.getByRole('link',{name:'Открыть 3D-завод'}).click();
  await page.locator('.line-picker').selectOption('assembly');
  const link = page.locator('.workshop-fleet');
  await expect(link).toBeVisible();
  await expect(link).toContainText('дроны × 1');
  await link.scrollIntoViewIfNeeded();
  await page.screenshot({scale:'css',path:info.outputPath('inspector.png')});
  await link.click();
  const button = page.locator('[data-command=commission]');
  await expect(button).toBeEnabled();
  await expect(button).toBeInViewport();
  expect((await read(page)).drones).toHaveLength(state.drones.length);
});

test('factory output becomes an idle Cargo on the factory site before planning a trip', async ({page,isMobile},info) => {
  const {state,store} = assembledDrone();
  await open(page,isMobile,state);
  await page.getByRole('link',{name:'Завод',exact:true}).click();
  await page.locator('.fleet-ready a').click();
  const commission = page.locator('[data-command=commission]');
  await expect(commission).toBeInViewport();
  await commission.click();
  const receipt = page.locator('#fleet-receipt');
  await expect(receipt).toContainText('Рейс назначается отдельно');
  const after = await read(page);
  const created = after.drones.at(-1)!;
  expect(after.drones).toHaveLength(state.drones.length+1);
  expect(created).toMatchObject({vehicle:'cargo',phase:'idle',route:null,home:store.id});
  expect(created.flight).toBeUndefined();
  expect(warehouse(after,store.id).stock.drone ?? 0).toBe(0);
  await expect(commission).toBeDisabled();
  await receipt.getByRole('button').click();
  const marker = page.locator('.frontier-drone[aria-pressed=true]');
  await expect(marker).toHaveAttribute('data-aircraft',created.id);
  await expect(marker).toBeInViewport();
  await expect(page.locator('.frontier-context')).toContainText('Готов к рейсу');
  await expect(page.locator('.frontier-context')).toContainText(store.label);
  await page.screenshot({scale:'css',path:info.outputPath('commission.png')});
  await page.reload();
  await expect(marker).toHaveAttribute('data-aircraft',created.id);
  expect((await read(page)).drones).toHaveLength(after.drones.length);
});
