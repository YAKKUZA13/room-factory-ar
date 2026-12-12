import { expect, test, type Page } from '@playwright/test';
import { parseCampaignCommand } from '../../server/campaign-validation';
import { makeSeasonReport, recordContribution } from '../../src/campaign/contribution';
import { applyCampaignCommand, campaignView, CampaignError, createCampaign, joinCampaign } from '../../src/campaign/engine';
import { applyGovernedCampaignCommand } from '../../src/campaign/governance';
import { FACTIONS, FACTION_PLAYER_LIMIT } from '../../src/campaign/model';
import { recordAchievement } from '../../src/campaign/world-model';

test('full interseason lobby, private invitations, joint start and personal archive',async ({page,isMobile,context},info)=>{
  const state = createCampaign();
  for (const faction of FACTIONS) for (let i=0;i<FACTION_PLAYER_LIMIT;i++) {
    joinCampaign(state,faction+i,(faction==='foundry'?'Механик ':'Энергетик ')+(i+1),faction,faction==='foundry'?'airframe':'battery');
  }
  state.startedAt=Date.now()-3*86400000;
  state.minute=4320;
  state.winner='foundry';
  state.ended=true;
  const author = 'foundry1', target = 'relay1';
  recordContribution(state.players[1]!,4200,'delivered',26);
  recordAchievement(state,author,'Поставщик сезона');
  state.world!.report=makeSeasonReport(state.players);
  applyCampaignCommand(state,state.players[0]!,{type:'world',command:{action:'next',weeks:3}},Date.now());
  const shot = (tab:Page,name:string) => tab.screenshot({path:info.outputPath(name+'.png'),scale:'css'});
  async function visit(tab:Page,id:string) {
    await tab.setViewportSize(isMobile ? {width:390,height:844} : {width:1440,height:900});
    const actor = () => state.players.find(p=>p.id===id)!;
    const view = () => campaignView(state,actor(),60000);
    await tab.addInitScript(()=>sessionStorage.setItem('room-factory-campaign-key','a'.repeat(43)));
    await tab.route('**/api/campaign/status',route=>route.fulfill({json:{enabled:true}}));
    await tab.route('**/api/campaign/identity',route=>route.fulfill({json:{login:id}}));
    await tab.route('**/api/campaign/state*',route=>route.fulfill({json:view()}));
    await tab.route('**/api/campaign/command',route=>{
      applyGovernedCampaignCommand(state,actor(),parseCampaignCommand(route.request().postDataJSON()),
        Date.now(),applyCampaignCommand,CampaignError);
      return route.fulfill({json:view()});
    });
    await tab.goto('?campaign=map');
    await expect(tab.locator('.season-roster')).toContainText('24/24');
    await expect(tab.locator('[data-command=switch-faction]')).toHaveCount(0);
    expect(await tab.locator('.campaign').evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
  }
  await page.addInitScript(()=>{
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded','1');
    localStorage.setItem('room-factory:board-read:multiplayer:foundry1:foundry:1:100','old');
    localStorage.setItem('room-factory:board-read:multiplayer:foundry2:foundry:1:100','other');
    sessionStorage.setItem('room-factory:route-edit:v1',JSON.stringify({scope:JSON.stringify([true,1,100,'foundry','foundry1'])}));
  });
  await visit(page,author);
  expect(await page.evaluate(()=>[localStorage.getItem('room-factory:board-read:multiplayer:foundry1:foundry:1:100'),
    localStorage.getItem('room-factory:board-read:multiplayer:foundry2:foundry:1:100'),
    sessionStorage.getItem('room-factory:route-edit:v1')])).toEqual([null,'other',null]);
  const invite=async()=>{
    await page.getByLabel('С кем обменяться').selectOption(target);
    await page.getByRole('button',{name:'Предложить обмен'}).click();
    await expect(page.locator('.season-roster')).toContainText('Ждём согласия · Энергетик 2');
  };
  await invite();
  await page.getByRole('button',{name:'Отозвать заявку'}).click();
  await expect(page.getByLabel('С кем обменяться')).toBeVisible();
  await invite();
  const peer=await context.newPage();
  await visit(peer,target);
  await expect(peer.locator('.swap-in')).toContainText('Механик 2');
  const accept=peer.getByRole('button',{name:'Подтвердить обмен'});
  await expect(accept).toBeInViewport();
  await shot(peer,'lobby');
  await accept.click();
  await expect(peer.locator('.frontier-player')).toContainText('Литейный союз');
  await expect(peer.locator('.lobby-wait [role=status]')).toContainText('Переход подтверждён');
  await peer.close();
  await page.reload();
  await expect(page.locator('.frontier-player')).toContainText('Синдикат «Реле»');
  await page.getByRole('link',{name:/Архив сезонов/}).click();
  const archive=page.locator('.campaign-season-history');
  await archive.locator('summary').click();
  await expect(archive).toContainText('Ваша сторона · Литейный союз');
  await expect(archive).toContainText('Получено за сезон · Поставщик сезона');
  await expect(archive.locator('[data-personal]')).toContainText('26');
  await expect(archive.locator('[data-personal]')).toBeInViewport();
  await shot(page,'archive');
  await page.getByRole('link',{name:'В лобби'}).click();
  await page.getByRole('button',{name:'Предложить запуск'}).click();
  await page.getByRole('link',{name:'Голосование за запуск'}).click();
  const ballot=page.locator('[data-proposal-status=pending]');
  await expect(ballot).toContainText('Запустить сезон 2');
  await expect(ballot).toContainText('За 1 из 13');
  await expect(ballot).toContainText('За 0 из 13');
  await expect(ballot).toBeInViewport();
  await shot(page,'ballot');
});
