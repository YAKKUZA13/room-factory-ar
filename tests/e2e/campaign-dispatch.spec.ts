import { expect, test } from '@playwright/test';
import { applyCampaignCommand, campaignView, CampaignError, createCampaign, joinCampaign, warehouse } from '../../src/campaign/engine';
import { applyGovernedCampaignCommand } from '../../src/campaign/governance';
import { factoryId, hubId } from '../../src/campaign/model';
import { advanceSoloCampaign, newSoloCampaign } from '../../src/campaign/solo';

for (const minute of [330, 348]) {
  test('dispatch shows pending aircraft and the latest start on tick ' + minute, async ({ page, isMobile }, info) => {
    await page.setViewportSize(isMobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
    const state = createCampaign();
    const actor = joinCampaign(state, 'sender', 'Поставщик', 'foundry', 'airframe');
    const ally = joinCampaign(state, 'ally', 'Второй завод', 'foundry', 'controller');
    joinCampaign(state, 'other', 'Соперник', 'relay', 'battery');
    state.startedAt = Date.now() - minute * 60_000;
    state.minute = minute;
    const source = warehouse(state, factoryId(actor.id));
    source.stock.airframe = 20;
    const hub = hubId('foundry');
    const held = state.drones[0]!;
    const alternative = state.drones[1]!;
    applyCampaignCommand(state, actor, { type: 'world', command: { action: 'municipal-order', season: 1, cycle: 0 } }, Date.now());
    warehouse(state, factoryId(ally.id)).stock.controller = 4;
    applyGovernedCampaignCommand(state, ally, { type: 'route', drone: held.id, from: factoryId(ally.id), to: hub,
      cargo: { controller: 2 }, contract: null, repeat: false, batteryBelow: null }, Date.now(), applyCampaignCommand, CampaignError);
    // Fixed snapshots make the exact deadline tick reproducible. Actual votes run in the 4v4 test.
    await page.addInitScript(() => sessionStorage.setItem('room-factory-campaign-key', 'a'.repeat(43)));
    await page.route('**/api/campaign/status', route => route.fulfill({ json: { enabled: true } }));
    await page.route('**/api/campaign/identity', route => route.fulfill({ json: { login: actor.id } }));
    await page.route('**/api/campaign/state', route => route.fulfill({ json: campaignView(state, actor, 60_000) }));
    await page.goto('?campaign=map#fleet');
    const fleet = page.locator('#fleet');
    await expect(fleet).toContainText('Голосование');
    await fleet.locator('[data-command=track]').first().click();
    const context = page.locator('.frontier-context');
    await expect(context).toContainText('Выберите другой борт');
    await expect(context.getByRole('button', { name: 'Спланировать рейс' })).toHaveCount(0);
    await context.getByRole('button', { name: '← Флот' }).click();
    const available = context.locator(`[data-map-drone="${alternative.id}"]`);
    await expect(available).toContainText('Cargo-02 №02');
    await expect(context.locator(`[data-map-drone="${held.id}"]`)).toContainText('Cargo-02 №01');
    await available.click();
    await context.getByRole('button', { name: 'Спланировать рейс' }).click();
    await context.locator('[data-map-store="' + source.id + '"]').click();
    await context.locator('[data-map-store="' + hub + '"]').click();
    await context.getByLabel('Контракт', { exact: true }).selectOption(state.contracts[0]!.id);
    const picker = context.locator('[name=dispatch-vehicle]');
    await expect(picker).toHaveValue(alternative.id);
    await expect(picker.locator('option').first()).toHaveJSProperty('disabled', true);
    await expect(context.locator('.dispatch-time')).toContainText('через 12 мин');
    await expect(context.locator('.dispatch-time')).toContainText('последний старт на 347-й минуте');
    await expect(context.locator('.dispatch-payer')).toContainText('муниципалитет');
    const button = context.locator('[data-dispatch-button]');
    if (minute === 348) {
      await expect(button).toBeDisabled();
      await expect(context.locator('[data-departure-warning]')).toContainText('Приёмка на минуте 360');
    } else await expect(button).toBeEnabled();
    await expect(button).toBeInViewport({ ratio: 0.99 });
    const refreshed = page.waitForResponse(response => response.url().endsWith('/api/campaign/state'));
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await (await refreshed).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(button).toBeInViewport({ ratio: 0.99 });
    await page.screenshot({ scale: 'css', path: info.outputPath('dispatch-' + minute + '.png') });
  });
}

test('recall from the fleet restores the original contract reservation on landing', async ({ page, isMobile }, info) => {
  await page.setViewportSize(isMobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  const start = Date.UTC(2026, 11, 12);
  const state = newSoloCampaign();
  const player = state.players[0]!;
  const source = warehouse(state, factoryId(player.id));
  source.stock.airframe = 20;
  const vehicle = state.drones[0]!;
  applyCampaignCommand(state, player, { type: 'start' }, start);
  applyCampaignCommand(state, player, { type: 'world', command: { action: 'municipal-order', season: 1, cycle: 0 } }, start);
  const order = state.contracts[0]!;
  applyCampaignCommand(state, player, { type: 'route', drone: vehicle.id, from: source.id, to: hubId(player.faction),
    contract: order.id, cargo: { airframe: 4 }, repeat: false, batteryBelow: null }, start);
  advanceSoloCampaign(state, start + 8 * 60_000, 60_000);
  expect(vehicle.phase).toBe('outbound');
  await page.clock.setFixedTime(start + 8 * 60_000);
  await page.goto('./');
  await page.evaluate(save => localStorage.setItem('room-factory:solo-campaign:v1', JSON.stringify(save)), state);
  await page.getByRole('link', { name: 'Одиночная кампания', exact: true }).click();
  await page.getByRole('link', { name: 'Флот', exact: true }).click();
  await page.locator('#fleet [data-command=track]').first().click();
  const pane = page.locator('.frontier-context');
  await pane.getByRole('button', { name: 'Вернуть груз отправителю' }).click();
  await expect(pane).toContainText('Возвращается');
  await expect(pane).toContainText('Силовая рама');
  await page.screenshot({ scale: 'css', path: info.outputPath('recall.png') });
  await page.getByRole('link', { name: 'Задачи', exact: true }).click();
  const card = page.locator('#board-municipal');
  await expect(card).toContainText('Возврат на склад');
  await expect(card.locator('.municipal-stock b')).toHaveText(['16', '0', '4', '0']);
  await page.clock.setFixedTime(start + 10 * 60_000);
  await expect(card.locator('.municipal-stock b')).toHaveText(['16', '4', '0', '0']);
  await expect(card.getByRole('link', { name: 'Назначить рейс' })).toBeVisible();
  await expect(page.locator('#campaign-brief')).toContainText(String(player.factory.credits));
  await page.screenshot({ scale: 'css', path: info.outputPath('restored.png') });
});
