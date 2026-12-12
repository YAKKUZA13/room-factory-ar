import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { preview } from 'vite';
import { createCampaign, joinCampaign, warehouse } from '../../src/campaign/engine';
import { factoryId, hubId } from '../../src/campaign/model';

test('build, find and vote on a supply plan in a private 4v4 campaign', async ({ context, page, isMobile }, info) => {
  const size = isMobile ? { width: 390, height: 844 } : { width: 1440, height: 900 };
  const folder = await mkdtemp(join(tmpdir(), 'rf-supply-'));
  const file = join(folder, 'save.json');
  const previous = process.env.ROOM_FACTORY_CAMPAIGN_FILE;
  process.env.ROOM_FACTORY_CAMPAIGN_FILE = file;
  let server: Awaited<ReturnType<typeof preview>> | undefined;
  try {
    const campaign = createCampaign();
    const keys: Record<string, string> = {};
    const tokens = Array.from({ length: 8 }, (_, i) => {
      const token = randomBytes(32).toString('base64url');
      const member = joinCampaign(campaign, 'member' + i, 'Завод ' + (i + 1), i >= 4 ? 'relay' : 'foundry', 'airframe');
      member.factory.isPaused = true;
      keys[createHash('sha256').update(token).digest('hex')] = member.id;
      return token;
    });
    warehouse(campaign, factoryId('member0')).stock = { steel: 8, airframe: 4 };
    campaign.startedAt = Date.now();
    await writeFile(file, JSON.stringify({ campaign, minuteMs: 60_000, keys }));
    server = await preview({ preview: { host: '127.0.0.1', port: 0 }, logLevel: 'silent' });
    const address = server.httpServer.address();
    if (!address || typeof address === 'string') throw new Error('Временный сервер не запустился.');
    const visit = async (index: number) => {
      const tab = index ? await context.newPage() : page;
      await tab.setViewportSize(size);
      await tab.addInitScript(token => sessionStorage.setItem('room-factory-campaign-key', token), tokens[index]!);
      await tab.goto(`http://127.0.0.1:${address.port}/room-factory-ar/?campaign=map`);
      await expect(tab.getByRole('link', { name: 'Голосования', exact: true })).toBeInViewport();
      return tab;
    };
    await visit(0);
    await page.getByRole('link', { name: 'Флот', exact: true }).click();
    await page.getByRole('link', { name: 'Составить план снабжения' }).click();
    const builder = page.locator('#supply-builder');
    await builder.getByRole('combobox', { name: 'Куда', exact: true }).selectOption(hubId('foundry'));
    await builder.getByLabel('Груз').selectOption('steel');
    await builder.getByLabel('Количество').fill('4');
    const add = builder.getByRole('button', { name: 'Добавить рейс' });
    await add.click();
    await builder.getByLabel('Груз').selectOption('airframe');
    await add.click();
    await builder.getByRole('button', { name: 'Убрать рейс 2' }).click();
    await add.click();
    await expect(builder.locator('li')).toHaveCount(2);
    await page.screenshot({ path: info.outputPath('builder.png'), scale: 'css' });
    await builder.getByRole('button', { name: 'Вынести план на голосование' }).click();
    await expect(page.locator('[data-faction-proposal]')).toContainText('Ваш голос · за');
    await expect(page.locator('#vote-shortcut b')).toHaveText('0');
    for (const index of [1, 2]) {
      const voter = await visit(index);
      const shortcut = voter.locator('#vote-shortcut');
      await expect(shortcut.locator('b')).toHaveText('1');
      await voter.locator('#campaign-nav').evaluate(nav => { nav.scrollLeft = nav.scrollWidth; });
      await expect(shortcut).toBeInViewport();
      if (index === 1) {
        await voter.getByRole('link', { name: 'Задачи', exact: true }).click();
        await voter.locator('#board-votes a').first().click();
        await expect(voter.locator('[data-faction-proposal]')).toBeFocused();
      } else await shortcut.click();
      const card = voter.locator('[data-faction-proposal]');
      await expect(card).toContainText(`За ${index} из 3`);
      await expect(card.locator('li')).toHaveCount(2);
      expect(await voter.evaluate(() => document.querySelector('.campaign')!.scrollWidth)).toBeLessThanOrEqual(size.width);
      if (index === 1) await voter.screenshot({ path: info.outputPath('votes.png'), scale: 'css' });
      await card.getByRole('button', { name: 'За', exact: true }).click();
      await expect(shortcut.locator('b')).toHaveText('0');
      await expect(card).toHaveAttribute('data-proposal-status', index === 1 ? 'pending' : 'executed');
      if (index === 2) {
        await expect(card).toContainText('В очереди');
        await card.getByRole('button', { name: 'Предложить отзыв плана' }).click();
        await expect(voter.locator('[data-proposal-status="pending"]')).toContainText('Отозвать план');
      }
    }
    const rival = await visit(4);
    await expect(rival.locator('#vote-shortcut b')).toHaveText('0');
    await rival.locator('#vote-shortcut').click();
    await expect(rival.locator('[data-faction-proposal]')).toHaveCount(0);
  } finally {
    await server?.close();
    if (previous === undefined) delete process.env.ROOM_FACTORY_CAMPAIGN_FILE;
    else process.env.ROOM_FACTORY_CAMPAIGN_FILE = previous;
    await rm(folder, { recursive: true, force: true });
  }
});
