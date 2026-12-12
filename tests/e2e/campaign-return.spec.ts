import { test, expect, type Page } from '@playwright/test';
import { applyCampaignCommand, campaignView, createCampaign, joinCampaign, warehouse } from '../../src/campaign/engine';
import { factoryId } from '../../src/campaign/model';
import { newSoloCampaign } from '../../src/campaign/solo';
import { parseCampaignCommand } from '../../server/campaign-validation';

async function setup(page:Page,mobile:boolean) {
  const size=mobile ? {width:390,height:844} : {width:1440,height:900};
  await page.setViewportSize(size);
  const state=createCampaign();
  const player=joinCampaign(state,'owner','Мария','foundry','battery','complete');
  joinCampaign(state,'friend','Артём','foundry','airframe');
  joinCampaign(state,'other','Соперник','relay','airframe');
  const start=Date.now();
  applyCampaignCommand(state,player,{type:'start'},start);
  const store=warehouse(state,factoryId(player.id));
  state.events=[];
  let disconnected=false;
  const context=page.context();
  await context.addInitScript(()=>sessionStorage.setItem('room-factory-campaign-key','a'.repeat(43)));
  await context.route('**/api/campaign/status',route=>route.fulfill({json:{enabled:true}}));
  await context.route('**/api/campaign/identity',route=>route.fulfill({json:{login:'owner'}}));
  await context.route('**/api/campaign/state*',route=>disconnected ? route.abort() :
    route.fulfill({json:campaignView(state,player,60000)}));
  return {state,store,player,size,disconnect:(flag:boolean)=>{disconnected=flag;}};
}

test('return digest points to real objects, survives polling and shares read receipts between tabs',async ({page,isMobile},info)=>{
  const {state,store,player,size}=await setup(page,isMobile);
  await page.goto('?campaign=map#tasks');
  await expect(page.locator('#board-events')).toHaveText('Новых событий нет.');
  await expect(page.locator('#return-summary')).toBeHidden();
  state.minute=1500;
  state.sequence=3;
  player.offline={through:1500,skipped:60};
  player.lastActiveMinute=1500;
  player.factory.credits+=72;
  store.stock={battery:5};
  player.received={lithium:12};
  const total={produced:5,delivered:4,orders:1,modules:1};
  player.contribution={total,cycles:{5:{...total}},recent:[
    {kind:'delivery',minute:1470,units:4,order:'Заказ-1',destination:'Сборочный хаб',vehicle:'vehicle',paid:72},
    {kind:'module',minute:1473,project:'mobile',module:0},
  ]};
  const goal=state.world!.sectors.find(s=>!s.owner)!;
  goal.owner='foundry';
  state.world!.projects.foundry.mobile=[0];
  state.contracts.push({id:'Заказ-1',buyer:'friend',supplier:player.id,good:'airframe',accepted:4,quantity:4,price:18,deadline:1700,faction:'foundry'},
    {id:'Заказ-2',buyer:'friend',requestedSupplier:player.id,good:'battery',accepted:0,quantity:2,price:32,deadline:1550,faction:'foundry'});
  state.factionProposals=[{id:'Р-1',faction:'foundry',author:'friend',season:1,status:'pending',votes:[{player:'friend',approve:true}],
    createdMinute:1200,expiresMinute:1560,command:{type:'world',command:{action:'funding',quantity:50}}}];
  state.events.push({minute:1470,faction:'foundry',message:'Груз приняли в хабе'});
  await page.reload();
  const digest=page.locator('#return-summary');
  await expect(digest.locator('details').first()).toHaveAttribute('open','');
  await expect(digest).toContainText('пропущено 60 мин');
  await expect(digest).toContainText('Голосование');
  await expect(digest).toContainText('Заказ-2');
  await expect(digest).toContainText('Баланс +72');
  await expect(digest).toContainText('Разгружено на заводе');
  await expect(digest).toContainText('Доставлено 4');
  await expect(digest).toContainText(goal.name);
  await expect(digest).toContainText('установлено 1/3');
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await expect(digest).toBeVisible();
  expect(await digest.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await page.screenshot({path:info.outputPath('return.png'),scale:'css'});
  await digest.locator('.return-more summary').click();
  await page.screenshot({path:info.outputPath('details.png'),scale:'css'});
  await digest.getByRole('link',{name:/Доставлено 4/}).click();
  await expect(page.locator('#campaign-contribution')).toBeFocused();
  await expect(page.locator('#campaign-contribution')).toContainText('Вклад за цикл 5');
  await page.screenshot({path:info.outputPath('contribution.png'),scale:'css'});
  await page.locator('#campaign-contribution').getByRole('link',{name:/Заказ-1/}).click();
  await expect(page.locator('[id="contract-Заказ-1"]')).toBeFocused();
  await page.getByRole('link',{name:'Задачи',exact:true}).click();
  const second=await page.context().newPage();
  await second.setViewportSize(size);
  await second.goto('?campaign=map#tasks');
  await expect(second.locator('#return-summary')).toBeVisible();
  await second.locator('#return-summary button').click();
  await expect(digest).toBeHidden();
  await expect(page.locator('#board-events')).toHaveText('Новых событий нет.');
  await second.close();
  await page.reload();
  await expect(page.locator('#campaign-sync')).toContainText('тик 1500');
  await expect(digest).toBeHidden();
  state.world!.season++;
  state.startedAt!+=100;
  state.minute=0;
  state.events=[];
  state.sequence++;
  await page.reload();
  await expect(page.locator('#campaign-sync')).toContainText('тик 0');
  await expect(digest).toBeHidden();
});

test('lost command response only triggers reads and recovers the confirmed debit',async ({page,isMobile},info)=>{
  const {state,player,disconnect}=await setup(page,isMobile);
  let count=0;
  await page.route('**/api/campaign/command',route=>{
    count++;
    const input=route.request().postDataJSON();
    applyCampaignCommand(state,player,parseCampaignCommand(input),Date.now());
    player.commandReceipt={serial:input.intent.serial,id:input.intent.id,digest:'test'};
    state.sequence=1;
    disconnect(true);
    return route.abort();
  });
  await page.goto('?campaign=map#market');
  const button=page.locator('#campaign-contract [type=submit]');
  await button.click();
  const status=page.locator('#campaign-sync');
  await expect(status).toContainText('данные устарели');
  await expect(page.locator('#campaign-brief')).toContainText('900');
  await button.click();
  expect(count).toBe(1);
  await page.screenshot({path:info.outputPath('lost.png'),scale:'css'});
  disconnect(false);
  await status.getByRole('button',{name:'Обновить'}).click();
  await expect(status).toContainText('Команда подтверждена сервером');
  await expect(page.locator('#campaign-brief')).toContainText('840');
  await expect(page.locator('#campaign-contracts li')).toHaveCount(1);
  expect(count).toBe(1);
  expect(player.factory.credits).toBe(840);
  await page.screenshot({path:info.outputPath('restored.png'),scale:'css'});
  await button.click();
  await expect(status).toContainText('Новая команда не отправлена');
  expect(count).toBe(1);
  await status.getByRole('button',{name:'Понятно'}).click();
  await expect(status.locator('button')).toBeHidden();
});

test('solo displays chunked progress after a day away then retains the offline stop',async ({page,isMobile},info)=>{
  await page.setViewportSize(isMobile ? {width:390,height:844} : {width:1440,height:900});
  const state=newSoloCampaign();
  const now=Date.now();
  await page.clock.setFixedTime(new Date(now));
  applyCampaignCommand(state,state.players[0]!,{type:'start'},now);
  const key='room-factory:solo-campaign:v1';
  await page.goto('./');
  await page.evaluate(({key,state})=>localStorage.setItem(key,JSON.stringify(state)),{key,state});
  await page.goto('?campaign=solo#tasks');
  await expect(page.locator('#campaign-sync')).toContainText('тик 0');
  await page.locator('#board-read').click();
  await page.clock.setFixedTime(new Date(now+1500*60000));
  await page.reload();
  const sync=page.locator('#campaign-sync');
  await expect(sync.locator('progress')).toBeVisible();
  await page.screenshot({path:info.outputPath('catchup.png'),scale:'css'});
  await expect(sync).toContainText('тик 1500',{timeout:45000});
  await expect(sync.locator('progress')).toBeHidden();
  await expect(page.locator('#return-summary')).toContainText('пропущено 60 мин');
  await page.screenshot({path:info.outputPath('solo.png'),scale:'css'});
});
