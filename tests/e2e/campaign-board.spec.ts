import { expect, test } from '@playwright/test';
import { neighbors } from '../../src/campaign/content';
import { campaignView, createCampaign, joinCampaign } from '../../src/campaign/engine';
import { operationWarehouse } from '../../src/campaign/model';

test('faction board opens the correct destinations and remembers read changes', async ({ page }) => {
  const campaign = createCampaign();
  const player = joinCampaign(campaign, 'board-pilot', 'Механик', 'foundry', 'airframe');
  const world = campaign.world!;
  campaign.startedAt = Date.now();
  campaign.minute = 20;
  const home = world.sectors.find(sector => sector.owner === player.faction)!;
  const target = world.sectors.find(sector => sector.owner === null && neighbors(sector, home) === 1)!;
  campaign.warehouses.push({
    id: operationWarehouse(player.faction, target.id), sector: target.id, faction: player.faction,
    label: 'Плацдарм', capacity: 256, stock: { sensor: 2, navigation: 2 },
  });
  world.operations.push({ faction: player.faction, sector: target.id, strength: 0 });
  world.orders.push({ id: 'Б-1', faction: player.faction, member: 'requester', side: 'bid', good: 'steel', amount: 4, price: 9 });
  campaign.contracts.push({ id: 'К-1', buyer: player.id, faction: player.faction, good: 'gears', quantity: 3, accepted: 0,
    price: 10, deadline: 120 });
  campaign.events.push({ minute: 20, faction: player.faction, message: 'Груз принят' });
  await page.addInitScript(() => sessionStorage.setItem('room-factory-campaign-key', 'a'.repeat(43)));
  await page.route('**/api/campaign/status', route => route.fulfill({ json: { enabled: true } }));
  await page.route('**/api/campaign/state', route => route.fulfill({ json: campaignView(campaign, player, 60_000) }));
  await page.route('**/api/campaign/identity', route => route.fulfill({ json: { login: 'board-pilot' } }));
  await page.goto('?campaign=map#tasks');
  const tasks = page.locator('#tasks');
  await expect(tasks.getByRole('heading', { name: 'Задачи фракции' })).toBeVisible();
  await expect(tasks.getByText('Груз принят', { exact: true })).toBeVisible();
  await tasks.getByRole('button', { name: 'Отметить прочитанным' }).click();
  await expect(tasks.getByText('Новых событий нет.')).toBeVisible();
  campaign.events.push({ minute: 20, faction: player.faction, message: 'Транспорт заряжен' });
  await page.reload();
  await expect(tasks.getByText('Транспорт заряжен', { exact: true })).toBeVisible();
  await expect(tasks.getByText('Груз принят', { exact: true })).toHaveCount(0);

  await tasks.getByRole('link', { name: 'Открыть контракт' }).click();
  await expect(page.locator('[id="contract-К-1"]')).toBeFocused();
  await page.getByRole('link', { name: 'Задачи', exact: true }).click();
  await tasks.getByRole('link', { name: 'Открыть биржу' }).click();
  await expect(page.locator('[data-world-form="order"] [name="good"]')).toHaveValue('steel');
  await expect(page.locator('[data-world-form="order"] [name="side"]')).toHaveValue('ask');
  await page.getByRole('link', { name: 'Задачи', exact: true }).click();
  await tasks.getByRole('link', { name: 'Открыть сектор' }).click();
  await expect(page.locator('.frontier-context').getByRole('heading', { name: target.name, exact: true })).toBeVisible();
});
