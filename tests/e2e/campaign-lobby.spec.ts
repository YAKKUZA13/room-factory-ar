import { expect, test } from '@playwright/test';
import { campaignSetupRequired } from '../../src/campaign/auth';
import { createCampaign, joinCampaign } from '../../src/campaign/engine';
import { campaignLobby } from '../../src/campaign/lobby';
import { FACTION_PLAYER_LIMIT, type Faction } from '../../src/campaign/model';

test('losing a slot requires a new faction choice and preserves the player name', async ({ page, isMobile }, info) => {
  await page.setViewportSize(isMobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  const state = createCampaign();
  const fill = (side: Faction) => {
    for (let i = 0; i < FACTION_PLAYER_LIMIT; i++) joinCampaign(state, side + i, side + i, side, 'controller');
  };
  await page.addInitScript(() => sessionStorage.setItem('room-factory-campaign-key', 'a'.repeat(43)));
  await page.route('**/api/campaign/state', route => route.fulfill({ status: 409, json: { code: campaignSetupRequired } }));
  await page.route('**/api/campaign/training', route => route.fulfill({ json: { completed: true } }));
  await page.route('**/api/campaign/lobby', route => route.fulfill({ json: campaignLobby(state) }));
  await page.goto('./');
  const join = page.locator('#campaign-join');
  const faction = join.getByLabel('Фракция');
  const submit = join.getByRole('button', { name: 'Получить завод' });
  await expect(faction).toHaveValue('foundry');
  await join.getByLabel('Имя').fill('Сборщик');
  await join.getByRole('radio', { name: 'Энергетика' }).click();
  fill('foundry');
  await expect(faction).toHaveValue('', { timeout: 15000 });
  await expect(join.locator('.lobby-counts')).toContainText('24 чел. · мест нет');
  await expect(faction.locator('option[value=foundry]')).toHaveJSProperty('disabled', true);
  await expect(submit).toBeDisabled();
  await expect(join.getByLabel('Имя')).toHaveValue('Сборщик');
  await page.screenshot({ scale: 'css', path: info.outputPath('full-side.png') });
  await faction.selectOption('relay');
  await expect(submit).toBeEnabled();
  fill('relay');
  await expect(join).toContainText('Свободных мест нет', { timeout: 15000 });
  await expect(submit).toBeDisabled();
  await expect(join.getByRole('radio')).toHaveCount(0);
});
