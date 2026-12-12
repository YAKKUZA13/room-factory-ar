import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { build, preview } from 'vite';

export async function checkMap(leaders, api, temp, out, stats, plotsPerPark) {
  // Always build a local client. Neither the published API nor a developer's
  // persistent save is part of this test.
  process.env.VITE_CAMPAIGN_API_ORIGIN = '';
  process.env.VITE_BASE_PATH = '/room-factory-ar/';
  const buildOptions = { outDir: join(temp, 'client') };
  await build({ logLevel: 'error', envFile:false, build: buildOptions });
  const app = await preview({ configFile: false, envFile: false, base: '/room-factory-ar/',
    logLevel: 'error', build: buildOptions, preview: { host: '127.0.0.1', port: 0 } });
  let browser;
  try {
    browser = await chromium.launch({ executablePath: process.env.RF20_CHROMIUM || undefined });
    const origin = 'http://127.0.0.1:' + app.httpServer.address().port;
    const cases = [];
    for (const host of leaders) for (const [width, height] of [[390,844],[1440,900]]) {
      const touch = width === 390;
      const page = await browser.newPage({ viewport: { width, height }, hasTouch: touch, isMobile: touch, serviceWorkers: 'block' });
      const errors = [];
      page.on('pageerror', e => errors.push(e.name));
      await page.addInitScript(() => sessionStorage.setItem('room-factory-campaign-key', 'local-map-only'));
      await page.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort();
        if (!url.pathname.includes('/api/campaign/')) return route.continue();
        const path = url.pathname.split('/').at(-1);
        if (!['state','status','lobby','account'].includes(path) || route.request().method() !== 'GET') return route.abort();
        const cursor = route.request().headers()['x-campaign-sync'];
        const result = await fetch(api + path, { headers: { Authorization: 'Bearer ' + host.key,
          ...(cursor ? { 'x-campaign-sync':cursor } : {}) } });
        await route.fulfill({ status: result.status, contentType: 'application/json', body: await result.text() });
      });
      const hit = async selector => {
        const target = page.locator(selector).first();
        if (touch) await target.tap({ timeout: 5000 });
        else await target.click({ timeout: 5000 });
      };
      const shot = name => page.screenshot({ path: join(out, name + '-' + host.faction + '-' + width + '.png') });
      await page.goto(origin + '/room-factory-ar/?campaign=map');
      const scene = page.locator('.frontier-scene');
      await scene.waitFor({timeout:8000});
      const clusters = page.locator('[data-cluster^="sector-"]');
      await clusters.first().waitFor({timeout:5000});
      for (const side of ['sector','rival']) {
        const counts = await page.locator('[data-cluster^="' + side + '-"] text').allTextContents();
        assert.deepEqual(counts, ['12','12']);
      }
      await shot('continent');
      const parks = host.view.warehouses.filter(w => w.park !== undefined);
      const sites = host.view.warehouses.filter(w => w.plot !== undefined);
      assert.equal(parks.length, 8);
      const visited = new Set();
      for (const park of parks) {
        await hit('[data-map-zoom="reset"]');
        await hit('[data-cluster="sector-' + park.sector + '"]');
        const cluster = '[data-cluster="' + park.id + '"]';
        assert.equal(await page.locator(cluster + ' text').textContent({timeout:3000}), '3');
        await hit(cluster);
        assert.equal(await scene.getAttribute('data-detail'), 'site');
        const positions = new Set();
        for (const w of sites.filter(w => w.sector === park.sector && Math.floor(w.plot / plotsPerPark) === park.park)) {
          const site = page.locator('.frontier-factory-site[data-depot="' + w.id + '"]');
          assert.ok(await site.isVisible());
          positions.add(await site.getAttribute('transform'));
          visited.add(w.id);
        }
        assert.equal(positions.size, 3);
      }
      assert.equal(visited.size, 24);
      await hit('[data-map-zoom="factory"]');
      const own = page.locator('.frontier-factory-site[data-personal="true"]');
      assert.equal(await own.getAttribute('data-depot'), 'factory-' + host.id);
      assert.ok(await own.evaluate(node => {
        const r = node.getBoundingClientRect();
        return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight;
      }));
      await shot('park');
      const samples = await scene.evaluate(async svg => {
        const frames = [];
        const handlers = [];
        let last = await new Promise(resolve => requestAnimationFrame(resolve));
        for (let i=0; i<65; i++) {
          const t = performance.now();
          svg.dispatchEvent(new KeyboardEvent('keydown', { bubbles:true, key:i%2 ? 'ArrowLeft':'ArrowRight' }));
          const cost = performance.now() - t;
          const frame = await new Promise(resolve => requestAnimationFrame(resolve));
          if (i>=5) { frames.push(+(frame-last).toFixed(2)); handlers.push(+cost.toFixed(2)); }
          last = frame;
        }
        return { frames, handlers };
      });
      assert.deepEqual(errors, []);
      cases.push({ faction:host.faction, width, height, parks:parks.length, sites:visited.size, frameMs: stats(samples.frames),
        over50ms:samples.frames.filter(ms=>ms>50).length, inputHandlerMs:stats(samples.handlers) });
      await page.close();
    }
    writeFileSync(join(out,'map.json'), JSON.stringify({ chromium: browser.version(), cases },null,2));
  } finally {
    await browser?.close();
    await app.close();
  }
}
