import { expect, test, type Page } from '@playwright/test';
import { advanceDrone, applyCampaignCommand, campaignView, createCampaign, joinCampaign, warehouse } from '../../src/campaign/engine';
import { factoryId, FACTIONS, type CampaignState } from '../../src/campaign/model';
import { startFlight } from '../../src/campaign/flight';

const epoch = Date.UTC(2026,11,12);
async function previewState(page:Page, mobile:boolean, state:CampaignState, hash = '#territory') {
  const pilot = state.players[0]!;
  await page.setViewportSize(mobile ? {width:390,height:844} : {width:1440,height:900});
  await page.clock.setFixedTime(epoch + state.minute*60000);
  await page.addInitScript(() => sessionStorage.setItem('room-factory-campaign-key','a'.repeat(43)));
  await page.route('**/api/campaign/status', route => route.fulfill({ json:{enabled:true} }));
  await page.route('**/api/campaign/identity', route => route.fulfill({ json:{login:pilot.id} }));
  await page.route('**/api/campaign/state', route => route.fulfill({ json:campaignView(state,pilot,60000) }));
  await page.goto('?campaign=map'+hash);
  await expect(page.locator('.frontier-scene')).toBeVisible();
}

function scenario(count = 1) {
  const state = createCampaign();
  for (const faction of FACTIONS) for (let i=0; i<count; i++) {
    joinCampaign(state,faction+i,(faction === 'foundry' ? 'Гранит' : 'Топаз') + (i+1),faction,'airframe');
  }
  state.startedAt = epoch;
  const player = state.players[0]!;
  const from = warehouse(state,factoryId(player.id));
  const to = state.warehouses.find(w => w.park === 0 && w.sector === from.sector)!;
  from.stock.ore = 9;
  to.stock.plate = 4;
  return {state,player,from,to,vehicle:state.drones[0]!};
}

test('local delivery to a park, confirmed loading, hold, backhaul, return and service survive reload',async ({page,isMobile},info) => {
  const {state,player,from,to,vehicle} = scenario(24);
  const route = {type:'route',drone:vehicle.id,from:from.id,to:to.id,cargo:{ore:3},backhaul:{plate:2},
    repeat:false,batteryBelow:null,contract:null} as const;
  applyCampaignCommand(state,player,route,epoch);
  const advance = (minute:number) => {
    state.minute = minute;
    advanceDrone(state,vehicle);
  };
  await previewState(page,isMobile,state,'#territory/vehicle/'+encodeURIComponent(vehicle.id));
  const marker = page.locator('.frontier-drone[aria-pressed=true]');
  const panel = page.locator('.trip-readout');
  async function check(name:string,phase:string,load:number,caption:string) {
    await page.clock.setFixedTime(epoch + state.minute * 60000);
    await page.reload();
    await expect(panel).toHaveAttribute('data-trip-phase',phase);
    await expect(panel).toContainText(caption);
    await expect(marker).toHaveAttribute('data-load',String(load));
    await expect(marker).toBeInViewport();
    await expect(page.locator('.trip-strip')).toBeInViewport();
    await expect(page.locator('.frontier-map-viewport')).toBeInViewport({ratio:0.95});
    expect(await page.locator('.frontier-map').evaluate(el => el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
    await page.screenshot({path:info.outputPath(name+'.png'),scale:'css',animations:'disabled'});
  }
  await check('pickup','pickup',0,'В резерве');
  advance(vehicle.pickupAt!);
  await check('loading','outbound',3,'Погрузка подтверждена');
  await expect(marker.locator('use')).toBeVisible();
  expect(await marker.locator('use').evaluate(el => (el as SVGGraphicsElement).getBBox().width)).toBeGreaterThan(30);
  expect(vehicle.until-state.minute).toBe(6);
  advance(state.minute+3);
  await check('outbound','outbound',3,to.label);
  to.stock.ore = to.capacity-4;
  advance(vehicle.until);
  await check('blocked','blocked',3,'Нет места');
  to.stock.ore = 0;
  advance(state.minute+1);
  await check('backhaul','returning',2,'Принято · Руда × 3');
  expect(to.stock.ore).toBe(3);
  advance(vehicle.until);
  await check('return','returning',0,'Возвращено');
  expect(from.stock.plate).toBe(2);
  advance(vehicle.until);
  await check('charging','charging',0,'Заряжается');
  advance(vehicle.until);
  vehicle.trips = 3; // next trip requires servicing
  applyCampaignCommand(state,player,route,epoch + state.minute*60000);
  advance(vehicle.pickupAt!);
  advance(vehicle.until);
  advance(vehicle.until);
  advance(vehicle.until);
  await check('service','maintenance',0,'На обслуживании');
});

test('24 per faction, locate own plot by search, keyboard navigation and editable route after refresh',async ({page,isMobile},info) => {
  const {state,from,to} = scenario(24);
  expect(()=>joinCampaign(state,'extra','Лишний','foundry','battery')).toThrow('заняты все места');
  await previewState(page,isMobile,state);
  const scene = page.locator('.frontier-scene');
  if (isMobile) {
    await scene.scrollIntoViewIfNeeded();
    const bounds = (await scene.boundingBox())!;
    const x = bounds.x + bounds.width/2, y = bounds.y + bounds.height/2;
    const cdp = await page.context().newCDPSession(page);
    const pinch = (distance:number) => [{x:x-distance,y,id:1},{x:x+distance,y,id:2}];
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:pinch(25)});
    for (const distance of [45,70,95]) await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:pinch(distance)});
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await expect(scene).toHaveAttribute('data-detail','region');
    await page.locator('[data-map-zoom=reset]').tap();
    await expect(scene).toHaveAttribute('data-detail','continent');
    await cdp.detach();
  }
  const search = page.locator('[name=map-store-search]');
  await search.fill('Топаз');
  await expect(page.locator('[data-map-search-results] button')).toHaveCount(0);
  await search.fill('Гранит1»');
  await page.locator('[data-map-store="'+from.id+'"]').click();
  await expect(scene).toHaveAttribute('data-detail','site');
  const personal = scene.locator('[data-personal=true]');
  await expect(personal).toBeInViewport();
  await scene.press('ArrowUp');
  await scene.press('+');
  await personal.press('Enter');
  await page.locator('[data-map-zoom=factory]').click();
  await page.screenshot({path:info.outputPath('park.png'),scale:'css'});
  await page.locator('[data-map-action=send-from]').click();
  await page.locator('[data-map-store="'+to.id+'"]').click();
  await page.locator('[data-cargo-side=cargo] select').selectOption('ore');
  await page.locator('[data-cargo-side=cargo] [data-map-action=add-cargo]').click();
  await page.locator('[data-good=ore]').fill('3');
  await page.locator('[data-map-options] summary').click();
  await page.locator('[name=repeat]').check();
  await page.reload();
  await expect(page.locator('.frontier-manifest [data-good=ore]')).toHaveValue('3');
  await expect(page.locator('[name=repeat]')).toBeChecked();
  await expect(page.locator('.frontier-context')).toContainText('внутри сектора');
  await expect(page.locator('.frontier-context')).toContainText('51%');
  await expect(page.locator('.frontier-planned')).toHaveCount(1);
  await page.locator('[data-map-action=cancel-draft]').click();
  await page.reload();
  await expect(page.locator('.frontier-manifest')).toHaveCount(0);
});

test('crossing vehicles stay distinct on the same point with motion reduced',async ({page,isMobile},info) => {
  const {state,from,to,vehicle} = scenario();
  const second = state.drones[1]!;
  for (const [d,a,b] of [[vehicle,from,to],[second,to,from]] as const) {
    startFlight(d,0,a,[b,6]);
    d.phase='repositioning';
    d.pendingHome=b.id;
  }
  state.minute=3;
  await page.emulateMedia({reducedMotion:'reduce'});
  await previewState(page,isMobile,state,'#territory/vehicle/'+encodeURIComponent(vehicle.id));
  const markers = page.locator('.frontier-drone');
  await expect(markers).toHaveCount(2);
  await expect(page.locator('.trip-strip')).toContainText('Меняет базу');
  const positions = () => markers.evaluateAll(elements => elements.map(el => el.getAttribute('transform')));
  const before = await positions();
  expect(new Set(before).size).toBe(2);
  await page.clock.setFixedTime(epoch + 4*60000);
  expect(await positions()).toEqual(before);
  await page.screenshot({path:info.outputPath('crossing.png'),scale:'css'});
});
