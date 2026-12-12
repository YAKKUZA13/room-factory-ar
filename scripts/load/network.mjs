// npm run test:network-load [-- --server-only]. No network target or save path is accepted.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build, createServer } from 'vite';

const out = process.env.RF20_OUTPUT ? resolve(process.env.RF20_OUTPUT) : mkdtempSync(join(tmpdir(), 'rf20-results-'));
mkdirSync(out, { recursive: true });
console.log('RF-20', out);
const temp = mkdtempSync(join(tmpdir(), 'rf20-data-'));
// Keep browser profiles and campaign files within the same private run.
// A cancelled benchmark must not leave the HTTP worker or its save behind.
process.env.TMPDIR = temp;
let worker;
const clean = () => rmSync(temp, { recursive: true, force: true });
process.once('exit', clean);
for (const [signal, status] of [['SIGINT', 130], ['SIGTERM', 143]]) {
  process.once(signal, () => {
    if (worker?.exitCode === null && worker.signalCode === null) {
      worker.once('exit', () => process.exit(status));
      worker.kill();
    } else process.exit(status);
  });
}
const serverOnly = process.argv.includes('--server-only');
const vite = await createServer({ configFile: false, envFile: false, logLevel: 'error',
  server: { middlewareMode: true, watch: null, ws: false }, optimizeDeps: { noDiscovery: true } });
const load = name => vite.ssrLoadModule('/src/campaign/' + name + '.ts');
const { campaignSyncHeader, campaignCursorHeader, applyCampaignDelta } = await load('sync');
const { estimateTrip } = await load('transport');
const { starterAssembly } = await load('factory');
const { factoryId, hubId, FACTIONS } = await load('model');
const { PLOTS_PER_PARK, parkIsOpen } = await load('factory-sites');
const { completedTrainingFixture } = await vite.ssrLoadModule('/tests/training-fixture.ts');
const token = () => randomBytes(16).toString('hex');
const sum = (list, select) => list.reduce((n, item) => n + select(item), 0);
const rounds = 12;
const elapsed = start => +(performance.now() - start).toFixed(2);
function stats(samples) {
  const sorted = samples.slice().sort((a,b) => a-b);
  const at = p => sorted[Math.ceil(sorted.length * p) - 1];
  return { n: samples.length, p50: at(.5), p95: at(.95), max: at(1) };
}

async function run(size) {
  const started = performance.now();
  const file = join(temp, size + '.json');
  const log = [];
  const memory = [];
  let address, now = Date.UTC(2026, 11, 12);
  async function handshake() {
    const sample = await new Promise((resolve, reject) => {
      const fail = () => reject(Error('Процесс API остановился во время проверки'));
      worker.once('exit', fail);
      worker.once('message', data => {
        worker.off('exit', fail);
        resolve(data);
      });
    });
    memory.push(sample);
    return sample;
  }
  async function start() {
    worker = fork(join(temp, 'worker.mjs'), [file, String(now)], { execArgv: [] });
    const sample = await handshake();
    address = 'http://127.0.0.1:' + sample.port + '/api/campaign/';
  }
  async function stop() {
    if (!worker?.connected) return;
    const exited = once(worker, 'exit');
    worker.disconnect();
    const [code] = await exited;
    assert.equal(code, 0);
  }
  async function setTime(value) {
    now = value;
    worker.send(now);
    await handshake();
  }
  async function http(path, player, body, cursor, valid = [200]) {
    const t = performance.now();
    const response = await fetch(address + path, { method: body ? 'POST' : 'GET',
      headers: { Origin: 'https://load.invalid', ...(player ? { Authorization: 'Bearer ' + player.key } : {}),
        ...(cursor ? { [campaignSyncHeader]: cursor } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body && JSON.stringify(body), signal: AbortSignal.timeout(120000) });
    const bytes = await response.arrayBuffer();
    const ms = elapsed(t);
    const data = JSON.parse(new TextDecoder().decode(bytes));
    const status = response.status;
    log.push({ path, status, ms, bytes: bytes.byteLength, kind: data.kind === 'delta' && !data.changes.length ? 'idle' : data.kind });
    assert.ok(valid.includes(status), path + ' HTTP ' + status + ' ' + (data.error ?? ''));
    return { data, status, cursor: response.headers.get(campaignCursorHeader) };
  }
  function check(p, view) {
    assert.equal(view.player.id, p.id);
    assert.equal(view.player.faction, p.faction);
    const enemy = FACTIONS.find(f => f !== p.faction);
    assert.equal(view.world.treasury[enemy], 0);
    for (const list of [view.warehouses, view.drones, view.world.orders, view.world.trades,
      view.contracts, view.factionProposals ?? [], view.world.trials, view.world.regionalLines]) {
      assert.ok(list.every(v => v.faction === p.faction));
    }
    assert.ok(view.events.every(e => !e.faction || e.faction === p.faction));
    assert.ok(view.purchases.every(order => order.to === hubId(p.faction)));
    assert.ok(view.players.every(m => !m.factory && !m.policy && !m.commandReceipt));
    assert.ok(view.world.operations.every(op => op.faction === p.faction || !op.strength));
    assert.ok(!view.accounts && !view.keys && !view.sessions);
  }
  async function poll(p, mode = 'sync') {
    const since = mode === 'full' || !p.cursor ? 'full' : p.cursor;
    const { data } = await http('state', p, undefined, since);
    if (data.kind === 'delta') assert.equal(data.from, p.cursor);
    else assert.equal(data.kind, 'snapshot');
    const view = data.kind === 'delta' ? applyCampaignDelta(p.view, data.changes) : data.view;
    check(p, view);
    if (mode === 'drop') return data.kind;
    if (mode === 'full') assert.deepEqual(view, p.view);
    p.cursor = data.cursor;
    p.view = view;
    return data.kind;
  }
  const intent = (p, cmd) => ({ ...cmd, intent: { player: p.id, faction: p.faction, season: 1,
    serial: (p.view.player.commandReceipt?.serial ?? 0) + 1, id: token() } });
  function accept(p, response) {
    assert.ok(response.cursor);
    check(p, response.data);
    p.cursor = response.cursor;
    p.view = response.data;
  }
  async function send(p, cmd) {
    const input = intent(p, cmd);
    const response = await http('command', p, input, 'full');
    assert.equal(response.data.player.commandReceipt.id, input.intent.id);
    accept(p, response);
    return input;
  }
  const players = [];
  const all = fn => Promise.all(players.map(fn));
  const team = f => players.filter(p => p.faction === f);
  const leaders = () => FACTIONS.map(f => team(f)[0]);
  const sync = () => all(p => poll(p));
  const store = p => p.view.warehouses.find(w => w.id === factoryId(p.id));
  const goods = (cargo, good) => cargo[good] ?? 0;
  function verifyEconomy(expected) {
    return leaders().map(({ faction, view }) => {
      const members = team(faction);
      const treasury = view.world.treasury[faction];
      const cash = sum(members, p => p.view.player.factory.credits);
      assert.equal(cash + treasury, expected);
      assert.equal(view.world.orders.length, 0);
      const output = {};
      for (const good of ['airframe', 'controller']) {
        const produced = sum(members, p => goods(p.view.player.produced, good));
        const stored = sum(view.warehouses, w => goods(w.stock, good)
          + sum(Object.values(w.reservations ?? {}), lot => goods(lot, good)));
        const moving = sum(view.drones, d => goods(d.cargo, good))
          + sum(view.purchases, order => order.good === good ? order.quantity : 0);
        assert.equal(stored + moving, produced);
        assert.ok(produced > 0);
        output[good] = { produced, stored, moving };
      }
      return { faction, cash, treasury, output };
    });
  }
  try {
    await start();
    // Registration is staged separately. At most two password jobs at a time,
    // a fresh 15-minute window after eight registrations on this one IP.
    for (let index = 0; index <= size; index++) {
      if (index && index % 4 === 0) await setTime(now + 901000);
      if (index === size && size !== 24) break;
      const pair = await Promise.all(FACTIONS.map(async faction => {
        const name = faction + '-' + index;
        const password = token();
        const { data: { key } } = await http('register', null, { login: name, password, confirmPassword: password }, undefined, [201]);
        const role = index % 2 ? 'controller' : 'airframe';
        const { data: view } = await http('join', { key }, { faction, role, name, training: completedTrainingFixture() },
          undefined, index === size ? [400] : [201]);
        if (index === size) { assert.match(view.error, /заняты все места/); return; }
        return { index, faction, role, key, view, id: view.player.id };
      }));
      if (index < size) players.push(...pair);
    }
    assert.equal(new Set(players.map(p => p.id)).size, 2 * size);
    const host = players.find(p => p.view.host === p.id);
    await send(host, { type: 'start' });
    const epoch = now;
    const jump = minute => setTime(epoch + minute * 1000);
    await sync();
    const plots = new Set();
    for (const p of players) {
      const w = store(p);
      const plot = w.sector + '/' + w.plot;
      assert.ok(!plots.has(plot));
      plots.add(plot);
      const park = p.view.warehouses.find(a => a.sector === w.sector && a.park === Math.floor(w.plot / PLOTS_PER_PARK));
      assert.ok(park && parkIsOpen(p.view, park, p.faction));
      p.park = park.id;
      assert.equal(sum(Object.values(p.view.rivalFactories), n => n), size);
    }
    const baseCash = size * 900 + 1600;
    // Two tabs at the same revision. Only the authoritative response updates a client.
    await all(async p => {
      const cmd = { type: 'edit', revision: p.view.player.revision, command: starterAssembly(p.role) };
      const pair = await Promise.all([0,1].map(() => http('command', p, intent(p, cmd), 'full', [200,409])));
      assert.deepEqual(pair.map(r => r.status).sort(), [200,409]);
      accept(p, pair.find(r => r.status === 200));
      assert.equal(p.view.player.revision, 1);
    });
    await all(p => send(p, { type: 'port', building: p.view.player.factory.buildings.at(-1).id, enabled: true }));
    await sync();
    await all(p => poll(p, 'full'));
    const tickMs = [];
    const tickLag = [];
    for (let i = 1; i <= rounds; i++) {
      const t = performance.now();
      await jump(i * 2);
      const requests = players.map(p => poll(p, i === 6 && p.index % 4 === 0 ? 'drop' : 'sync'));
      await Promise.race(requests.filter((_, n) => players[n].index === 1));
      tickMs.push(elapsed(t));
      const firstConfirmed = Math.max(...players.map(p => p.view.minute));
      tickLag.push(i * 2 - firstConfirmed);
      assert.equal(firstConfirmed, i * 2);
      const kinds = await Promise.all(requests);
      assert.ok(kinds.every(k => k === 'delta'));
      assert.ok(players.every(p => p.view.minute === i * 2 || i === 6 && p.view.minute === 10));
      if (i === 7) await all(p => poll(p, 'full'));
      await sync();
    }
    const opening = verifyEconomy(baseCash);
    // Drop the reply to a paid operation. Redelivery with the same receipt
    // must not buy a second lot, including after process replacement.
    await all(async p => {
      p.order = intent(p, { type: 'world', command: { action: 'order', side: p.index % 2 ? 'bid' : 'ask',
        good: 'airframe', price: 18, quantity: 2 } });
      await http('command', p, p.order, 'full');
    });
    await all(async p => accept(p, await http('command', p, p.order, 'full')));
    for (const p of players) {
      assert.equal(p.view.player.factory.credits, 900 + (p.index % 2 ? -36 : 36));
      assert.equal(p.view.world.trades.length, size / 2);
    }
    verifyEconomy(baseCash);
    const quorum = Math.ceil(size * .51);
    await Promise.all(leaders().map(async p => {
      const drone = p.view.drones[0].id;
      p.fee = estimateTrip(p.view, p.view.drones[0], store(p), p.view.warehouses.find(w => w.id === p.park)).fee;
      await send(p, { type: 'route', drone, from: store(p).id, to: p.park, cargo: { airframe: 1 },
        contract: null, repeat: false, batteryBelow: null });
      const proposal = p.view.factionProposals.at(-1).id;
      const voters = team(p.faction).slice(1, quorum);
      const vote = { type: 'vote', proposal, approve: true };
      await Promise.all(voters.slice(0,-1).map(v => send(v, vote)));
      await poll(p);
      assert.equal(p.view.factionProposals.at(-1).status, 'pending');
      assert.equal(p.view.drones[0].phase, 'idle');
      await send(voters.at(-1), vote);
      await poll(p);
      assert.equal(p.view.factionProposals.at(-1).resultTally.approval, quorum);
      assert.equal(p.view.drones[0].phase, 'pickup');
      assert.equal(p.view.player.factory.credits, 936 - p.fee);
    }));
    // A quarter of clients go offline. Restart with both consignments in transit.
    await jump(31);
    await Promise.all(players.filter(p => p.index % 4 !== 3).map(p => poll(p)));
    const online = leaders().map(p => p.view);
    for (const v of online) assert.equal(v.drones[0].cargo.airframe, 1);
    const restartAt = performance.now();
    await stop();
    await start();
    const bootMs = elapsed(restartAt);
    assert.ok((await sync()).every(kind => kind === 'snapshot'));
    const recoveryMs = elapsed(restartAt);
    leaders().forEach((p, i) => assert.deepEqual(p.view, online[i]));
    const transit = verifyEconomy(baseCash);
    await Promise.all(players.filter(p => p.index >= quorum).map(async p => {
      const before = p.view.player.factory.credits;
      accept(p, await http('command', p, p.order, 'full'));
      assert.equal(p.view.player.factory.credits, before);
    }));
    await jump(60);
    await sync();
    for (const p of leaders()) {
      assert.equal(p.view.warehouses.find(w => w.id === p.park).stock.airframe, 1);
      assert.equal(p.view.warehouses.find(w => w.id === hubId(p.faction)).stock.airframe, size);
      assert.equal(p.view.drones[0].trips, 1);
    }
    const delivered = verifyEconomy(baseCash);
    // Model a missed 260-minute polling interval. The first request can
    // advance at most 240 ticks. A denied command must leave its serial free.
    const lagStart = performance.now();
    await jump(320);
    const denied = intent(host, { type: 'world', command: { action: 'investment', quantity: 1 } });
    const busy = await http('command', host, denied, 'full', [503]);
    assert.equal(busy.data.code, 'refresh-required');
    const batchMs = elapsed(lagStart);
    await sync();
    const catchUpMs = elapsed(lagStart);
    assert.ok(players.every(p => p.view.minute === 320 && !p.view.catchUpTo));
    await all(p => poll(p, 'full'));
    const final = verifyEconomy(baseCash);
    for (const p of players) {
      assert.equal(p.view.player.factory.credits, 900 + (p.index % 2 ? -36 : 36) - (p.fee ?? 0));
      assert.equal(p.view.player.revision, 1);
    }
    await all(p => send(p, { type: 'world', command: { action: 'investment', quantity: 1 } }));
    await sync();
    verifyEconomy(baseCash);
    for (const p of leaders()) assert.equal(p.view.world.treasury[p.faction], delivered.find(b => b.faction === p.faction).treasury + size);
    await jump(320);
    const select = filter => log.filter(filter);
    const reads = select(r => r.path === 'state');
    const measure = rows => ({ ms: stats(rows.map(r => r.ms)), bytes: stats(rows.map(r => r.bytes)) });
    const report = { size, players: players.length, plots: plots.size, parks: new Set(players.map(p => p.park)).size,
      quorum, minuteMs: 1000, rounds, requests: log.length, seconds: elapsed(started)/1000,
      statuses: Object.fromEntries([...new Set(log.map(r => r.status))].map(s => [s, select(r => r.status === s).length])),
      unexpected: 0, reads: measure(reads), commands: measure(select(r => r.path === 'command' && r.status === 200)),
      snapshot: measure(reads.filter(r => r.kind === 'snapshot')), changed: measure(reads.filter(r => r.kind === 'delta')),
      idle: measure(reads.filter(r => r.kind === 'idle')), tickMs: stats(tickMs),
      tickLag: stats(tickLag), bootMs, recoveryMs, batchMs, catchUpMs, peakRssMiB: Math.max(...memory.map(m => m.peakKB))/1024,
      peakSampledHeapMiB: Math.max(...memory.map(m => m.heapUsed))/1048576,
      opening, transit, delivered, final };
    console.log(size, report.requests, report.reads.ms, report.commands.ms, report.catchUpMs);
    writeFileSync(join(out, size + '.json'), JSON.stringify(report,null,2));
    if (size === 24 && !serverOnly) {
      const { checkMap } = await import('./map.mjs');
      await checkMap(leaders(), address, temp, out, stats, PLOTS_PER_PARK);
    }
  } finally { await stop(); }
}

try {
  await build({ configFile:false, envFile:false, publicDir:false, logLevel:'error', build: {
    ssr:'scripts/load/worker.mjs', target:'node22', outDir:temp, rolldownOptions:{ output:{entryFileNames:'worker.mjs'} },
  } });
  for (const size of [4,24]) await run(size);
} finally {
  await vite.close();
  clean();
  process.off('exit', clean);
}
