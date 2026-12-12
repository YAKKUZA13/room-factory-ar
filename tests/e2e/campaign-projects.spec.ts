import { expect, test } from '@playwright/test';
import { parseCampaignCommand } from '../../server/campaign-validation';
import { PROJECTS } from '../../src/campaign/content';
import { applyCampaignCommand, campaignView, CampaignError, createCampaign, joinCampaign } from '../../src/campaign/engine';
import { applyGovernedCampaignCommand } from '../../src/campaign/governance';
import { projectWarehouse } from '../../src/campaign/projects';

test('a project site opens on the map and its delivered stock enables module installation', async ({ page }) => {
  const state = createCampaign();
  joinCampaign(state, 'builder', 'Механик', 'foundry', 'airframe');
  joinCampaign(state, 'rival', 'Соперник', 'relay', 'battery');
  const actor = () => state.players.find(player => player.id === 'builder')!;
  applyCampaignCommand(state, actor(), { type: 'start' }, Date.now());
  state.world!.technologies.foundry.push('mobile-plants');
  const sector = state.world!.sectors.find(entry => entry.owner === 'foundry' && entry.kind !== 'base')!;
  const view = () => campaignView(state, actor(), 60_000);
  await page.addInitScript(() => sessionStorage.setItem('room-factory-campaign-key', 'a'.repeat(43)));
  await page.route('**/api/campaign/status', route => route.fulfill({ json: { enabled: true } }));
  await page.route('**/api/campaign/state*', route => route.fulfill({ json: view() }));
  await page.route('**/api/campaign/identity', route => route.fulfill({ json: { login: 'builder' } }));
  await page.route('**/api/campaign/command', route => {
    applyGovernedCampaignCommand(state, actor(), parseCampaignCommand(route.request().postDataJSON()), Date.now(),
      applyCampaignCommand, CampaignError);
    return route.fulfill({ json: view() });
  });
  await page.goto('?campaign=map#projects');

  const project = page.locator('#projects-list article').filter({ has: page.getByRole('heading', { name: PROJECTS.mobile[0] }) });
  await expect(project.locator('.campaign-project-progress progress')).toHaveAttribute('value', '0');
  const siteSector = project.locator('[data-world-form="project-site"] [name="sector"]');
  await expect(siteSector).toBeVisible();
  await siteSector.selectOption(String(sector.id));
  await project.getByRole('button', { name: 'Открыть стройплощадку' }).click();
  await expect(project.getByRole('button', { name: 'Установить модуль' }).first()).toBeDisabled();
  const link = project.getByRole('link', { name: 'Стройплощадка на карте' });
  await expect(link).toBeVisible();
  const site = projectWarehouse(state, 'foundry', 'mobile')!;
  await link.click();
  const marker = page.locator(`[data-depot="${site.id}"]`);
  await expect(marker).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Привезти груз' })).toBeVisible();

  site.stock = { ...PROJECTS.mobile[2][0] };
  await page.goto('?campaign=map#projects');
  await project.getByRole('button', { name: 'Установить модуль' }).first().click();
  await expect(project.locator('.campaign-project-progress progress')).toHaveAttribute('value', '1');
  await expect(project.getByText('Установлен', { exact: true })).toBeVisible();
});
