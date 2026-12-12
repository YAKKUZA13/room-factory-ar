import { expect, test } from '@playwright/test';
import { applyCampaignCommand, campaignView, createCampaign, joinCampaign } from '../../src/campaign/engine';
import type { CampaignCommand } from '../../src/campaign/model';
import { createInitialFactoryState } from '../../src/core/initial-world';
import { debugState } from './helpers';

test('campaign construction keeps the draft until the server confirms the move', async ({ page, isMobile }) => {
  if (isMobile) await page.setViewportSize({ width: 390, height: 844 });
  const campaign = createCampaign();
  const player = joinCampaign(campaign, 'workshop-ack', 'Технолог', 'foundry', 'airframe');
  player.factory = { ...createInitialFactoryState(), factoryId: player.id };
  applyCampaignCommand(campaign, player, { type: 'edit', revision: 0,
    command: { type: 'place', buildingType: 'extractor', x: 4, z: 4, level: 0, rotation: 0 } }, Date.now());
  const snapshot = () => campaignView(campaign, player, 60_000);
  let release: ((accept: boolean) => void) | undefined;
  await page.addInitScript(() => sessionStorage.setItem('room-factory-campaign-key', 'a'.repeat(43)));
  await page.route('**/api/campaign/state', route => route.fulfill({ json: snapshot() }));
  await page.route('**/api/campaign/command', async route => {
    const accept = await new Promise<boolean>(resolve => { release = resolve; });
    release = undefined;
    if (!accept) {
      await route.fulfill({ status: 400, json: { error: 'Сервер отклонил перенос.' } });
      return;
    }
    applyCampaignCommand(campaign, player, route.request().postDataJSON() as CampaignCommand, Date.now());
    await route.fulfill({ json: snapshot() });
  });
  await page.goto('?campaign=factory&mode=3d&debug=1');
  const floors = page.getByTestId('floor-overview');
  await expect(floors).toHaveAttribute('aria-pressed', 'true');
  await floors.click();
  await expect(floors).toHaveAttribute('aria-pressed', 'false');
  const position = await page.evaluate(() => [
    window.__ROOM_FACTORY_DEBUG__!.getCellScreenPoint(4, 4),
    window.__ROOM_FACTORY_DEBUG__!.getCellScreenPoint(6, 4),
  ]);
  const select = (point: { x: number; y: number }) => isMobile
    ? page.touchscreen.tap(point.x, point.y) : page.mouse.click(point.x, point.y);
  await select(position[0]!);
  await page.getByTestId('inspector-move').click();
  await select(position[1]!);
  const confirm = page.getByTestId('tool-confirm');
  const pending = page.getByText('Ожидает подтверждения сервера', { exact: true });
  const success = page.getByText('Постройка перемещена', { exact: true });
  await confirm.click();
  await expect(pending).toBeVisible();
  await expect.poll(() => typeof release).toBe('function');
  await expect(success).toBeHidden();
  expect((await debugState(page)).buildings[0]?.x).toBe(4);
  release!(false);
  await expect(page.getByText('Сервер отклонил перенос.', { exact: true })).toBeVisible();
  await expect(pending).toBeHidden();
  await expect(confirm).toBeVisible();
  expect((await debugState(page)).buildings[0]?.x).toBe(4);

  await confirm.click();
  await expect.poll(() => typeof release).toBe('function');
  await expect(success).toBeHidden();
  release!(true);
  await expect(success).toBeVisible();
  await expect(pending).toBeHidden();
  expect((await debugState(page)).buildings[0]?.x).toBe(6);
});
