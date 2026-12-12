import { readFile } from 'node:fs/promises';
import { applyCampaignCommand, campaignView, createCampaign, joinCampaign } from '../../src/campaign/engine';
import type { CampaignCommand } from '../../src/campaign/model';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import type { XR8PipelineModule, XR8Scene } from '../../src/ar/xr8-types';
import { debugSession, debugState, openMenu, selectTool, startFresh3d } from './helpers';

const portrait = { width:390, height:844 };
const landscape = { width:844, height:390 };
const desktop = { width:1440, height:900 };
const shot = (page:Page, info:TestInfo, name:string) =>
  page.screenshot({path:info.outputPath(name+'.png'),scale:'css'});
const cell = (page:Page,x:number,z:number) => page.evaluate(([x,z]:[number,number]) =>
  window.__ROOM_FACTORY_DEBUG__!.getCellScreenPoint(x,z)!,[x,z] as [number,number]);

test('touch separates orbit, hold and confirmation on the active floor after rotation', async ({page,isMobile},info) => {
  const size = isMobile ? portrait : desktop;
  await page.setViewportSize(size);
  await startFresh3d(page);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5});
  const touch = (type:'touchStart'|'touchMove'|'touchEnd',...points:{x:number;y:number}[]) =>
    cdp.send('Input.dispatchTouchEvent',{type,touchPoints:points.map((p,i)=>({...p,id:i+1}))});
  const confirm = page.getByTestId('tool-confirm');
  const lens = page.locator('.touch-aim');
  await selectTool(page,'generator');
  const start = await cell(page,4,4);
  const next = await cell(page,5,4);
  const initialSpacing=Math.hypot(next.x-start.x,next.y-start.y);
  console.log('Initial 3D X spacing (CSS px)',size,initialSpacing);
  if (isMobile) expect(initialSpacing).toBeGreaterThan(26);
  await touch('touchStart',start);
  await touch('touchMove',{x:start.x+55,y:start.y});
  await touch('touchEnd');
  await expect(lens).toBeHidden();
  await expect(confirm).toBeHidden();
  await touch('touchStart',start,{x:start.x+65,y:start.y});
  await touch('touchMove',start,{x:start.x+85,y:start.y});
  await touch('touchEnd');
  await expect(confirm).toBeHidden();
  await page.getByTestId('reset-view').click();
  await page.getByTestId('floor-up').click();
  await expect(page.getByTestId('floor-current')).toHaveText('02');
  await selectTool(page,'generator');
  for (const viewport of isMobile ? [landscape,portrait] : [size]) {
    const wide = viewport === landscape;
    await page.setViewportSize(viewport);
    await page.waitForTimeout(400);
    const a=await cell(page,4,4), b=await cell(page,5,4);
    console.log('Projected X spacing',viewport,Math.hypot(a.x-b.x,a.y-b.y));
    await touch('touchStart',a);
    await expect(lens).toContainText('Этаж 2 · 5, 5');
    await page.waitForTimeout(340);
    await touch('touchMove',b);
    await expect(lens).toContainText('Этаж 2 · 6, 5');
    await expect(lens).toBeInViewport({ratio:0.99});
    const box=(await lens.boundingBox())!;
    expect(b.x<box.x || b.x>box.x+box.width || b.y<box.y || b.y>box.y+box.height).toBeTruthy();
    await shot(page,info,wide?'landscape':'lens');
    await touch('touchEnd');
    await expect(lens).toBeHidden();
    await expect(confirm).toBeInViewport({ratio:0.99});
    expect((await debugState(page)).buildings).toHaveLength(0);
    if(wide) {
      await page.keyboard.press('Escape');
      await selectTool(page,'generator');
    }
  }
  await confirm.click();
  expect((await debugState(page)).buildings).toMatchObject([{x:5,z:4,level:1}]);
  await page.keyboard.press('Escape');
  await selectTool(page,'conveyor');
  await page.locator('#scene-canvas').focus();
  await page.keyboard.press('ArrowDown');
  await expect(confirm).toBeVisible();
  await page.keyboard.press('Enter');
  expect((await debugState(page)).buildings).toHaveLength(2);
});

test('mock AR locks editing during loss and requests an explicit table reset', async ({page,isMobile},info) => {
  await page.setViewportSize(isMobile ? portrait : desktop);
  await page.goto('./?mockAR=1&mode=ar&debug=1');
  const place = page.getByTestId('scan-place');
  await expect(place).toBeEnabled();
  await page.mouse.click(180,300);
  await expect(place).toBeVisible();
  await page.locator('#scan-surface').click();
  await shot(page,info,'surface');
  await place.click();
  await selectTool(page,'generator');
  const p = await cell(page,4,4);
  await page.mouse.click(p.x,p.y);
  await expect(page.getByTestId('tool-confirm')).toBeVisible();
  await page.evaluate(()=>window.__ROOM_FACTORY_DEBUG__!.setTracking('limited'));
  await expect(page.getByTestId('tool-confirm')).toBeHidden();
  await expect(page.locator('#toolbar-root')).toHaveClass(/is-disabled/);
  await page.keyboard.press('Enter');
  await shot(page,info,'limited');
  expect((await debugState(page)).buildings).toHaveLength(0);
  await page.evaluate(()=>window.__ROOM_FACTORY_DEBUG__!.setTracking('lost'));
  await page.evaluate(()=>window.__ROOM_FACTORY_DEBUG__!.setTracking('normal'));
  await expect(place).toBeEnabled();
  await place.click();
  await page.getByTestId('reset-view').click();
  await expect(place).toBeVisible();
  await place.click();
  await page.evaluate(()=>window.__ROOM_FACTORY_DEBUG__!.setMarkerVisible(false));
  await page.getByTestId('bind-now').click();
  await expect(page.locator('#btn-binding-cancel')).toBeInViewport({ratio:.99});
  await shot(page,info,'binding');
  await page.evaluate(()=>window.__ROOM_FACTORY_DEBUG__!.setMarkerVisible(true));
  await expect.poll(()=>debugSession(page)).toBe('BOUND_TRACKING');
  await page.evaluate(()=>{
    const api=window.__ROOM_FACTORY_DEBUG__!;
    api.setMarkerVisible(false);
    api.setTracking('lost');
    api.setTracking('normal');
  });
  await expect(page.locator('[data-screen=relocalization]')).toBeVisible();
  await expect(page.locator('#btn-reloc-temporary')).toBeInViewport({ratio:.99});
  await expect(page.locator('.notifications')).toBeHidden();
  await shot(page,info,'restore');
  await page.evaluate(()=>window.__ROOM_FACTORY_DEBUG__!.setMarkerVisible(true));
  await expect.poll(()=>debugSession(page)).toBe('BOUND_TRACKING');
  await expect(page.locator('#game-ui')).toBeVisible();
  await openMenu(page);
  await page.locator('#menu-diagnostics').click();
  const download=page.waitForEvent('download');
  await page.locator('#btn-diagnostics-export').click();
  const file=await download;
  const raw=await readFile(await file.path(),'utf8');
  expect(JSON.parse(raw).snapshot).toMatchObject({mode:'mock',anchor:'marker',slam:'normal'});
  expect(raw).not.toMatch(/worldPose|markerToFactory|factoryId|playerId|data:image|device|buildingId|sessionStorage/i);
  await file.delete();
});

// Only the native camera boundary is simulated. The production loader, marker
// metadata, 3D renderer, campaign access, input and session lifecycle are real.
declare global {
  interface Window { cameraProbe: { fail:boolean; runs:number; stops:number; released:number } }
}
async function installCameraProbe(page:Page) {
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,'maxTouchPoints',{value:5,configurable:true});
    const url=new URL(location.href);
    if(url.searchParams.get('campaign')==='solo-factory') {
      url.searchParams.set('debug','1');
      history.replaceState(null,'',url);
    }
    const probe=window.cameraProbe={fail:true,runs:0,stops:0,released:0};
    let pipeline:XR8PipelineModule;
    let active:HTMLCanvasElement;
    const pipelineModule=()=>({name:'stub'});
    window.XR8={
      XrController:{configure(){},pipelineModule,hitTest:()=>[]},
      GlTextureRenderer:{pipelineModule},
      Threejs:{pipelineModule,xrScene(){
        const three=window.THREE!;
        const camera=new three.PerspectiveCamera(45,innerWidth/innerHeight,.01,100);
        camera.position.set(0,1.4,1.4);
        camera.lookAt(0,0,0);
        camera.updateMatrixWorld();
        const renderer={domElement:active,dispose(){probe.released++;},forceContextLoss(){}};
        return {scene:new three.Scene(),camera,renderer:renderer as XR8Scene['renderer']};
      }},
      addCameraPipelineModule(){},
      addCameraPipelineModules(modules){pipeline=modules.at(-1)!;},
      run({canvas}){
        active=canvas;
        probe.runs++;
        if(probe.fail) return pipeline.onCameraStatusChange!({status:'failed'});
        pipeline.onStart!();
        pipeline.onUpdate!({processCpuResult:{reality:{trackingStatus:'NORMAL'}}});
      },
      stop(){probe.stops++;},
    };
  });
}

test('campaign AR permission failure, live 3D fallback, background, restart and cancelled load',async ({page,isMobile},info)=>{
  await page.setViewportSize(isMobile?portrait:desktop);
  await installCameraProbe(page);
  await page.goto('./?campaign=solo');
  await page.getByRole('button',{name:'Начать кампанию'}).click();
  await page.getByRole('link',{name:'Открыть завод в AR'}).click();
  const allow = page.locator('#btn-permission-allow');
  const back = page.locator('#btn-permission-3d');
  const ar = async () => {await openMenu(page);await page.locator('#menu-mode-ar').click();};
  await expect(allow).toBeVisible();
  await expect(page.locator('#permission-print')).toHaveAttribute('href',/print/);
  await shot(page,info,'permission');
  if (isMobile) {
    await page.setViewportSize(landscape);
    await expect(allow).toBeInViewport({ratio:.99});
    await expect(back).toBeInViewport({ratio:.99});
    await shot(page,info,'permission-wide');
    await page.setViewportSize(portrait);
  }
  const initial=await debugState(page);
  expect(initial.buildings.length).toBeGreaterThan(0);
  await back.click();
  await ar();
  await allow.click();
  await expect.poll(()=>debugSession(page)).toBe('CAMERA_DENIED');
  await shot(page,info,'denied');
  await page.locator('#btn-error-3d').click();
  const check3d = async () => {
    await expect(page.locator('#ar-canvas')).toHaveCount(0);
    await expect(page.locator('#scene-canvas')).toBeVisible();
    await expect.poll(()=>page.evaluate(()=>document.querySelector<HTMLCanvasElement>('#scene-canvas')!.getContext('webgl2')?.isContextLost())).toBe(false);
    const current=await debugState(page);
    expect(current.buildings.map(b=>b.id)).toEqual(initial.buildings.map(b=>b.id));
    expect(current.cellSizeMeters).toBe(initial.cellSizeMeters);
  };
  await check3d();
  await shot(page,info,'fallback');
  await page.evaluate(()=>{window.cameraProbe.fail=false;});
  await ar();
  await allow.click();
  const place=page.getByTestId('scan-place');
  await expect(place).toBeEnabled();
  await expect(page.locator('#scan-scale')).toBeDisabled();
  if (isMobile) {
    await page.setViewportSize(landscape);
    await expect(place).toBeInViewport({ratio:.99});
    await expect(page.locator('#scan-3d')).toBeInViewport({ratio:.99});
    await page.setViewportSize(portrait);
  }
  await place.click();
  await openMenu(page);
  await page.locator('#menu-settings').click();
  await page.locator('#settings-performance').selectOption('low');
  await expect(page.locator('#settings-scale')).toBeDisabled();
  await expect.poll(()=>page.locator('#ar-canvas').evaluate(node=>(node as HTMLCanvasElement).width)).toBe(isMobile?390:1440);
  await page.locator('#settings-close').click();
  await page.evaluate(()=>{
    for(const value of ['hidden','visible']){
      Object.defineProperty(document,'visibilityState',{value,configurable:true});
      document.dispatchEvent(new Event('visibilitychange'));
    }
  });
  await expect(allow).toBeEnabled();
  await expect(page.locator('#ar-canvas')).toHaveCount(0);
  await expect(page.locator('#permission-status')).toContainText('Камера выключена');
  await allow.click();
  await expect(place).toBeEnabled();
  await page.locator('#scan-3d').click();
  await check3d();
  const metadata='**/marker/room-factory-marker.json';
  await page.route(metadata,route=>route.abort());
  await ar();
  await allow.click();
  await expect.poll(()=>debugSession(page)).toBe('ENGINE_ERROR');
  await page.locator('#btn-error-3d').click();
  await check3d();
  await page.unroute(metadata);
  await ar();
  const intercepted=page.waitForRequest(metadata);
  let release!:()=>void;
  const wait=new Promise<void>(resolve=>{release=resolve;});
  await page.route(metadata,async route=>{await wait; await route.continue();});
  await allow.click();
  await intercepted;
  await back.click();
  const completed=page.waitForResponse(metadata);
  release();
  await completed;
  await check3d();
  expect(await page.evaluate(()=>window.cameraProbe)).toMatchObject({runs:3,stops:3,released:2});
});

test('network workshop keeps an in-flight edit across 3D and AR, then locks the inspector on loss', async ({page,isMobile}, info) => {
  await page.setViewportSize(isMobile ? portrait : desktop);
  const state=createCampaign();
  const player=joinCampaign(state,'local-operator','Оператор','foundry','airframe','incomplete');
  joinCampaign(state,'local-rival','Соперник','relay','battery');
  const now=Date.now();
  applyCampaignCommand(state,player,{type:'start'},now);
  const snapshot=()=>campaignView(state,player,60_000);
  let count=0;
  let confirm!:()=>void;
  const wait=new Promise<void>(resolve=>{confirm=resolve;});
  await page.addInitScript(()=>sessionStorage.setItem('room-factory-campaign-key','x'.repeat(43)));
  await page.route('**/api/campaign/state',route=>route.fulfill({json:snapshot()}));
  await page.route('**/api/campaign/command',async route=>{
    count++;
    await wait;
    applyCampaignCommand(state,player,route.request().postDataJSON() as CampaignCommand,now);
    await route.fulfill({json:snapshot()});
  });
  await page.goto('./?campaign=factory&debug=1&mode=3d&mockAR=1');
  const guide=page.locator('#tutorial');
  await guide.getByRole('button',{name:/Примерить станцию/}).click();
  const initial=await debugState(page);
  await page.getByTestId('tool-confirm').click();
  await expect.poll(()=>count).toBe(1);
  await openMenu(page);
  await page.locator('#menu-mode-ar').click();
  await page.getByTestId('scan-place').click();
  expect((await debugState(page)).buildings).toEqual(initial.buildings);
  confirm();
  await guide.getByRole('button',{name:'К отгрузке'}).click();
  const port=page.getByTestId('inspector-port');
  await expect(port).toBeInViewport({ratio:.99});
  await expect(page.getByTestId('bind-now')).toBeHidden();
  await shot(page,info,'inspector');
  if (isMobile) {
    await page.setViewportSize(landscape);
    await port.scrollIntoViewIfNeeded();
    await expect(port).toBeInViewport({ratio:.99});
    await expect(guide).toBeInViewport({ratio:.99});
    await shot(page,info,'inspector-wide');
    await page.setViewportSize(portrait);
  }
  await page.evaluate(()=>window.__ROOM_FACTORY_DEBUG__!.setTracking('limited'));
  await expect(page.locator('#inspector-root')).toHaveJSProperty('inert',true);
  await page.evaluate(()=>window.__ROOM_FACTORY_DEBUG__!.setTracking('normal'));
  await expect(page.locator('#inspector-root')).toHaveJSProperty('inert',false);
  await openMenu(page);
  await page.locator('#menu-mode-3d').click();
  await expect.poll(()=>debugSession(page)).toBe('DESKTOP_3D');
  const current=await debugState(page);
  expect(current.buildings).toHaveLength(initial.buildings.length+1);
  expect(current.buildings).toEqual(player.factory.buildings);
  expect(current.credits).toEqual(player.factory.credits);
  expect(current.cellSizeMeters).toEqual(initial.cellSizeMeters);
  expect(count).toBe(1);
});
