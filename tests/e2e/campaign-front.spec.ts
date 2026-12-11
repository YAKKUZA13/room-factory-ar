import { expect, test, type Page } from '@playwright/test';
import { parseCampaignCommand } from '../../server/campaign-validation';
import { neighbors } from '../../src/campaign/content';
import { makeSeasonReport, recordContribution } from '../../src/campaign/contribution';
import { advanceCampaign, applyCampaignCommand, campaignView, CampaignError, createCampaign, joinCampaign, warehouse } from '../../src/campaign/engine';
import { applyGovernedCampaignCommand } from '../../src/campaign/governance';
import { factoryId, hubId, type CampaignState } from '../../src/campaign/model';

const minuteMs = 60_000;

function prepareCampaign() {
  const campaign = createCampaign();
  const player = joinCampaign(campaign, 'pilot', 'Механик', 'foundry', 'airframe');
  const rival = joinCampaign(campaign, 'rival', 'Монтажник', 'relay', 'battery');
  const epoch = Date.now();
  applyCampaignCommand(campaign, player, { type: 'start' }, epoch);
  campaign.minute = 20;
  return { campaign, player, rival, epoch };
}

async function campaignPage(page: Page, campaign: CampaignState, playerId: () => string) {
  const actor = () => campaign.players.find(member => member.id === playerId())!;
  const view = () => campaignView(campaign, actor(), minuteMs);
  await page.addInitScript(() => sessionStorage.setItem('room-factory-campaign-key', 'a'.repeat(43)));
  await page.route('**/api/campaign/status', route => route.fulfill({ json: { enabled: true } }));
  await page.route('**/api/campaign/state*', route => route.fulfill({ json: view() }));
  await page.route('**/api/campaign/identity', route => route.fulfill({ json: { login: playerId() } }));
  await page.route('**/api/campaign/command', route => {
    applyGovernedCampaignCommand(campaign, actor(), parseCampaignCommand(route.request().postDataJSON()), Date.now(),
      applyCampaignCommand, CampaignError);
    return route.fulfill({ json: view() });
  });
}

test('dispatches drones from the sector panel and keeps its draft while the map updates', async ({ page }) => {
  const { campaign, player, epoch } = prepareCampaign();
  const world = campaign.world!;
  const source = warehouse(campaign, factoryId(player.id));
  const hub = warehouse(campaign, hubId(player.faction));
  const target = world.sectors.find(sector => sector.owner === null && neighbors(sector, world.sectors[source.sector]!) === 1)!;
  source.stock.drone = 4;
  hub.stock.drone = 2;
  applyCampaignCommand(campaign, player, { type: 'world', command: { action: 'deploy-units', from: hub.id, sector: target.id, quantity: 1 } }, Date.now());
  world.front!.sectors[target.id] = { units: { relay: 1 } };
  await campaignPage(page, campaign, () => player.id);
  await page.goto(`?campaign=map#territory/${target.id}`);

  const panel = page.getByRole('region', { name: 'Техника в секторе' });
  const deployment = panel.locator('[data-world-form="deploy-units"]');
  await expect(panel.getByText('1 ед. · 20 мин', { exact: true })).toBeVisible();
  await expect(page.locator(`[data-force-sector="${target.id}"][data-owner=relay]`)).toHaveCount(1);
  await deployment.getByLabel('Склад отправления').selectOption(source.id);
  await deployment.getByLabel('Дроны').fill('2');
  advanceCampaign(campaign, epoch + 21 * minuteMs, minuteMs);
  await expect(panel.getByText('1 ед. · 19 мин', { exact: true })).toBeVisible();
  await expect(deployment.getByLabel('Склад отправления')).toHaveValue(source.id);
  await expect(deployment.getByLabel('Дроны')).toHaveValue('2');

  await deployment.getByRole('button', { name: 'Отправить технику' }).click();
  await expect(page.locator(`[data-march-sector="${target.id}"]`)).toHaveCount(2);
  expect(warehouse(campaign, source.id).stock.drone).toBe(2);
  advanceCampaign(campaign, epoch + 41 * minuteMs, minuteMs);
  await expect(panel.getByText('Сектор оспаривается.', { exact: false })).toBeVisible();
  await expect(page.locator(`[data-force-sector="${target.id}"]`)).toHaveCount(2);
  await expect(page.locator(`[data-sector="${target.id}"]`)).toHaveAttribute('data-frontier-status', 'contested');
});

test('shows faction totals and requires a vote from the opposing faction to open the next season', async ({ page }) => {
  const { campaign, player, rival } = prepareCampaign();
  recordContribution(player, campaign.minute, 'produced', 11);
  recordContribution(rival, campaign.minute, 'delivered', 4);
  campaign.ended = true;
  campaign.winner = player.faction;
  campaign.world!.report = makeSeasonReport(campaign.players);
  let actor = player.id;
  await campaignPage(page, campaign, () => actor);
  await page.goto('?campaign=map#journal');

  const report = page.getByRole('table', { name: 'Вклад за сезон' });
  await expect(report.getByRole('row', { name: 'Ваш вклад 11 0 0 0' })).toBeVisible();
  await page.getByRole('button', { name: 'Предложить новый сезон' }).click();
  await page.getByRole('link', { name: 'Голосование за следующий сезон' }).click();
  const ballot = page.locator('[data-proposal-status="pending"]');
  await expect(ballot.getByText('Литейный союз', { exact: true })).toBeVisible();
  await expect(ballot.getByText('Синдикат «Реле»', { exact: true })).toBeVisible();
  expect(campaign.world!.season).toBe(1);

  actor = rival.id;
  await page.reload();
  await ballot.getByRole('button', { name: 'За', exact: true }).click();
  await expect(ballot).toHaveCount(0);
  expect(campaign.world!.season).toBe(2);
  await page.getByRole('link', { name: 'Хроника' }).click();
  await page.getByText('Сезон 1 · Литейный союз', { exact: true }).click();
  await expect(report.getByRole('row', { name: 'Ваш вклад 0 4 0 0' })).toBeVisible();
});
