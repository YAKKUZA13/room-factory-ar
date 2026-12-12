import { createHash, randomBytes, scryptSync } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type ViteDevServer } from 'vite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { campaignServer } from '../../server/campaign-server';
import { createCampaign, joinCampaign, warehouse } from '../../src/campaign/engine';
import { applyCampaignDelta, campaignCursorHeader, campaignSyncHeader, type CampaignSync } from '../../src/campaign/sync';
import { estimateTrip } from '../../src/campaign/transport';
import { factoryId, hubId, type CampaignView } from '../../src/campaign/model';
import { municipalJob } from '../../src/campaign/municipal';
import { completedTrainingFixture, trainingWithLine } from '../training-fixture';

const password = 'Ремонтный-ключ-2026';
let folder: string | undefined;
let server: ViteDevServer | undefined;

async function prepareSave(): Promise<string> {
  folder = await mkdtemp(join(tmpdir(), 'room-factory-session-'));
  const file = join(folder, 'campaign.json');
  vi.stubEnv('ROOM_FACTORY_CAMPAIGN_FILE', file);
  vi.stubEnv('ROOM_FACTORY_MINUTE_MS', '60000');
  return file;
}

async function listen() {
  server = await createServer({ configFile: false, logLevel: 'silent', plugins: [campaignServer('/')],
    server: { host: '127.0.0.1', port: 0, watch: null, ws: false } });
  await server.listen();
  const address = server.httpServer?.address();
  if (!address || typeof address === 'string') throw new Error('Веб-сервер тестовой кампании не запустился.');
  return (path: string, key?: string, data?: unknown, cursor?: string) => {
    const headers: Record<string, string> = {};
    if (key) headers.Authorization = `Bearer ${key}`;
    if (data !== undefined) headers['Content-Type'] = 'application/json';
    if (cursor) headers[campaignSyncHeader] = cursor;
    return fetch(`http://127.0.0.1:${address.port}/api/campaign/${path}`, {
      headers, method: data === undefined ? 'GET' : 'POST', body: data === undefined ? undefined : JSON.stringify(data),
    });
  };
}

afterEach(async () => {
  await server?.close();
  if (folder) await rm(folder, { recursive: true, force: true });
  vi.unstubAllEnvs();
  server = undefined;
  folder = undefined;
});

describe('campaign sessions and synchronization', () => {
  it('registers the first account before training, admits it afterwards and stores only salted hashes', async () => {
    const file = await prepareSave();
    const request = await listen();
    const identity = { login: 'Энергетик', password };
    expect((await request('register', undefined, identity)).status).toBe(400);
    expect((await request('register', undefined, { ...identity, confirmPassword: 'Совсем-другой-пароль' })).status).toBe(400);
    const registered = await request('register', undefined, { ...identity, confirmPassword: password });
    expect(registered.status).toBe(201);
    const { key } = await registered.json() as { key: string };
    expect((await request('state', key)).status).toBe(409);
    expect((await request('lobby')).status).toBe(401);
    expect((await request('lobby', key, {})).status).toBe(404);
    expect((await request('command', key, { type: 'start' })).status).toBe(409);
    const pending = await request('login', undefined, identity);
    expect(pending.status).toBe(200);
    expect((await pending.json()).view).toBeNull();
    const factory = { name: 'Энергетик', faction: 'foundry', role: 'battery' };
    expect((await request('join', undefined, factory)).status).toBe(401);
    expect((await request('join', key, { ...factory, training: { completed: true } })).status).toBe(403);
    expect((await request('join', key, { ...factory, training: trainingWithLine().proof() })).status).toBe(403);
    const joined = await request('join', key, { ...factory, training: completedTrainingFixture() });
    expect(joined.status).toBe(201);
    const view = await joined.json() as CampaignView;
    expect(view.host).toBe(view.player.id);
    expect((await request('join', key, factory)).status).toBe(409);
    expect(await (await request('identity', key)).json()).toEqual({ login: 'энергетик' });
    const saved = await readFile(file, 'utf8');
    expect(saved).not.toContain(password);
    expect(saved).not.toContain(key);
    const second = await request('register', undefined, { login: 'second', password, confirmPassword: password });
    expect(second.status).toBe(201);
    const lobby = await request('lobby', (await second.json()).key);
    expect(await lobby.json()).toEqual({
      season: 1, started: false, ended: false,
      teams: {
        foundry: { members: 1, free: 23, roles: { airframe: 0, battery: 1, controller: 0 } },
        relay: { members: 0, free: 24, roles: { airframe: 0, battery: 0, controller: 0 } },
      },
    });
    const { accounts } = JSON.parse(await readFile(file, 'utf8'));
    expect(accounts[0]).toMatchObject({ kdf: 'scrypt-v2', salt: expect.any(String), hash: expect.any(String) });
    expect(accounts[0].salt).not.toBe(accounts[1].salt);
    expect(accounts[0].hash).not.toBe(accounts[1].hash);
    expect((await request('login', undefined, { login: 'энергетик', password: 'Чужой-пароль' })).status).toBe(401);
    const entered = await request('login', undefined, { login: 'ЭНЕРГЕТИК', password });
    expect(entered.status).toBe(200);
    const reentered = await entered.json() as { key: string; view: CampaignView };
    expect(reentered.view.player.id).toBe(view.player.id);
    expect(reentered.key).not.toBe(key);
    expect((await request('logout', key, {})).status).toBe(200);
    expect((await request('state', key)).status).toBe(401);
    expect((await request('state', reentered.key)).status).toBe(200);
  });

  it('saves a verified lesson once for the signed-in account before enrollment, including across restart', async () => {
    const file = await prepareSave();
    const request = await listen();
    const account = { login: 'learn-from-home', password, confirmPassword: password };
    const { key } = await (await request('register', undefined, account)).json();
    const other = await (await request('register', undefined, { ...account, login: 'other-learner' })).json();
    const training = completedTrainingFixture();
    expect((await request('training', undefined, { training })).status).toBe(401);
    expect((await request('training', key, { completed: true })).status).toBe(403);
    expect((await request('training', key, { training: trainingWithLine().proof() })).status).toBe(403);
    expect(await (await request('training', key)).json()).toEqual({ completed: false });
    const results = await Promise.all([request('training', key, { training }), request('training', key, { training })]);
    expect(results.map(response => response.status)).toEqual([200, 200]);
    const once = await readFile(file, 'utf8');
    const saved = JSON.parse(once);
    expect(saved.accounts[0].trainingCompletedAt).toBeGreaterThan(0);
    expect(saved.accounts[0].training).toBeUndefined();
    expect(saved.campaign.players).toHaveLength(0);
    expect((await request('training', key, { training })).status).toBe(200);
    expect(await readFile(file, 'utf8')).toEqual(once);
    expect(await (await request('training', other.key)).json()).toEqual({ completed: false });
    const factory = { name: 'Завод', faction: 'relay', role: 'battery' };
    expect((await request('join', other.key, { ...factory, trainingCompletedAt: Date.now() })).status).toBe(403);
    await server!.close();
    const restarted = await listen();
    const signedIn = await (await restarted('login', undefined, account)).json();
    expect(signedIn.view).toBeNull();
    expect(await (await restarted('training', signedIn.key)).json()).toEqual({ completed: true });
    expect((await restarted('join', signedIn.key, factory)).status).toBe(201);
    expect((await restarted('join', signedIn.key, factory)).status).toBe(409);
  });

  it('attaches credentials to a legacy factory and retires its previous key', async () => {
    const file = await prepareSave();
    const campaign = createCampaign();
    const player = joinCampaign(campaign, 'legacy', 'Старый завод', 'foundry', 'airframe');
    const legacy = randomBytes(32).toString('base64url');
    const digest = createHash('sha256').update(legacy).digest('hex');
    await writeFile(file, JSON.stringify({ campaign, minuteMs: 60_000, keys: { [digest]: player.id } }));
    const request = await listen();
    expect(await (await request('identity', legacy)).json()).toEqual({ login: null });
    const claim = await request('credentials', legacy, { login: 'old-factory', password, confirmPassword: password });
    expect(claim.status).toBe(200);
    expect((await request('state', legacy)).status).toBe(401);
    expect((await request('state', (await claim.json()).key)).status).toBe(200);
    const restored = await (await request('login', undefined, { login: 'old-factory', password })).json();
    expect(restored.view.player.id).toBe(player.id);
  });

  it('upgrades an existing password hash when its owner signs in', async () => {
    const file = await prepareSave();
    const campaign = createCampaign();
    const player = joinCampaign(campaign, 'old', 'Старый завод', 'foundry', 'airframe');
    const oldPassword = 'old-pass-11';
    const salt = randomBytes(24);
    const hash = scryptSync(oldPassword, salt, 32, { N: 32_768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    await writeFile(file, JSON.stringify({ campaign, minuteMs: 60_000, keys: {},
      accounts: [{ id: player.id, login: 'old-account', salt: salt.toString('base64url'), hash: hash.toString('base64url') }] }));
    const request = await listen();
    const response = await request('login', undefined, { login: 'old-account', password: oldPassword });
    expect(response.status).toBe(200);
    expect((await response.json()).view.player.id).toBe(player.id);
    const { accounts } = JSON.parse(await readFile(file, 'utf8'));
    expect(accounts[0].kdf).toBe('scrypt-v2');
    expect(accounts[0].salt).not.toBe(salt.toString('base64url'));
    expect((await request('login', undefined, { login: 'old-account', password: oldPassword })).status).toBe(200);
  });

  it('resumes a 4v4 approved plan mid-flight across HTTP server restarts without a second debit', async () => {
    const file = await prepareSave();
    const campaign = createCampaign();
    const keys: Record<string, string> = {};
    const tokens = Array.from({ length: 8 }, (_, i) => {
      const token = randomBytes(32).toString('base64url');
      const player = joinCampaign(campaign, 'member' + i, 'Завод ' + i, i >= 4 ? 'relay' : 'foundry', 'airframe');
      player.factory.isPaused = true;
      keys[createHash('sha256').update(token).digest('hex')] = player.id;
      return token;
    });
    const from = warehouse(campaign, factoryId('member0'));
    const to = warehouse(campaign, hubId('foundry'));
    const initial = to.stock.steel ?? 0;
    from.stock.steel = 8;
    const drone = campaign.drones[0]!;
    const fare = estimateTrip(campaign, drone, from, to).fee;
    const leg = { drone: drone.id, from: from.id, to: to.id, good: 'steel', quantity: 4, contract: null };
    const plan = { type: 'supply-plan', legs: [leg, leg], budget: 2 * fare, deadline: 360 };
    const start = Date.now();
    campaign.startedAt = start;
    await writeFile(file, JSON.stringify({ campaign, minuteMs: 60_000, keys }));
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
    try {
      let api = await listen();
      const read = async (i = 0): Promise<CampaignView> => (await api('state', tokens[i])).json();
      expect((await api('command', tokens[0], plan)).status).toBe(200);
      const proposal = (await read()).factionProposals![0]!.id;
      const vote = (i: number) => api('command', tokens[i], { type: 'vote', proposal, approve: true });
      expect((await vote(4)).status).toBe(400);
      expect((await read(4)).factionProposals).toEqual([]);
      expect((await vote(1)).ok).toBe(true);
      const pending = await read();
      expect(pending.player.factory.credits).toBe(900);
      expect(pending.warehouses.find(store => store.id === from.id)?.stock.steel).toBe(8);
      expect((await vote(2)).ok).toBe(true);
      const snapshot: CampaignSync = await (await api('state', tokens[0], undefined, 'new')).json();
      if (snapshot.kind !== 'snapshot') throw new Error('Expected initial snapshot');
      expect(snapshot.view.factionProposals![0]!.plan?.phase).toBe('queued');
      clock.mockReturnValue(start + 8 * 60_000);
      const delta: CampaignSync = await (await api('state', tokens[0], undefined, snapshot.cursor)).json();
      if (delta.kind !== 'delta') throw new Error('Expected delta');
      const flying = applyCampaignDelta(snapshot.view, delta.changes);
      expect(flying.factionProposals![0]!.plan?.phase).toBe('flying');
      expect(flying.drones[0]?.cargo.steel).toBe(4);
      expect(flying.player.factory.credits).toBe(900 - fare);
      await server!.close();
      api = await listen();
      expect((await vote(2)).ok).toBe(true);
      clock.mockReturnValue(start + 100 * 60_000);
      expect((await read()).factionProposals![0]!.plan).toMatchObject({ phase: 'completed', delivered: 2, spent: 2 * fare });
      await server!.close();
      api = await listen();
      const final = await read();
      expect(final.player.factory.credits).toBe(900 - 2 * fare);
      expect(final.drones[0]?.trips).toBe(2);
      expect(final.warehouses.find(store => store.id === to.id)?.stock.steel).toBe(initial + 8);
      expect(final.events.filter(event => event.message.includes('оплатил'))).toHaveLength(2);
    } finally { clock.mockRestore(); }
  });

  it('persists one concurrent municipal acceptance and needs a faction majority to fly', async () => {
    const file = await prepareSave();
    const campaign = createCampaign();
    const keys: Record<string, string> = {};
    const tokens = Array.from({ length: 5 }, (_, i) => {
      const token = randomBytes(32).toString('base64url');
      const player = joinCampaign(campaign, 'member' + i, 'Завод ' + i, i === 4 ? 'relay' : 'foundry', 'airframe');
      player.factory.isPaused = true;
      keys[createHash('sha256').update(token).digest('hex')] = player.id;
      return token;
    });
    campaign.warehouses.find(store => store.id === factoryId('member0'))!.stock.airframe = 20;
    campaign.startedAt = Date.now();
    await writeFile(file, JSON.stringify({ campaign, minuteMs: 60_000, keys }));
    const first = await listen();
    const accept = () => first('command', tokens[0], { type: 'world', command: { action: 'municipal-order', season: 1, cycle: 0 } });
    expect((await Promise.all([accept(), accept()])).map(r => r.status).sort()).toEqual([200, 400]);
    await server!.close();
    const api = await listen();
    const read = async (i = 0): Promise<CampaignView> => (await api('state', tokens[i])).json();
    const view = await read();
    expect(view.contracts).toHaveLength(1);
    const job = municipalJob(view);
    expect(job).toMatchObject({ reserved: 4, offer: { supply: 16, remaining: 288 } });
    const drone = job.choices[0]!.drone;
    const route = { type: 'route', drone: drone.id, from: job.source!.id, to: job.hub!.id, cargo: job.cargo,
      contract: job.order!.id, repeat: false, batteryBelow: null };
    expect((await api('command', tokens[0], route)).ok).toBe(true);
    expect((await api('command', tokens[0], route)).ok).toBe(true);
    const alternate = job.choices[1]!.drone;
    expect((await api('command', tokens[0], { ...route, drone: alternate.id })).ok).toBe(false);
    const pending = await read();
    expect(pending.factionProposals).toHaveLength(1);
    const ballot = municipalJob(pending).vote!;
    expect(ballot.expiresMinute).toBe(job.order!.deadline - job.choices[0]!.trip.minutes);
    const proposal = ballot.id;
    const vote = (i: number) => api('command', tokens[i], { type: 'vote', proposal, approve: true });
    expect((await read(4)).contracts).toEqual([]);
    expect((await read(4)).factionProposals).toEqual([]);
    expect((await vote(4)).ok).toBe(false);
    expect((await vote(1)).ok).toBe(true);
    expect(municipalJob(await read())).toMatchObject({ reserved: 4, pickup: 0, vote: { status: 'pending' } });
    expect((await vote(2)).ok).toBe(true);
    expect((await vote(2)).ok).toBe(true);
    const flying = municipalJob(await read());
    expect(flying).toMatchObject({ reserved: 0, pickup: 4, offer: { supply: 16 } });
    expect(flying.vehicles).toHaveLength(1);
    expect(flying.vehicles[0]?.phase).toBe('pickup');
  });

  it('sends changes relative to a private view and returns a snapshot after a restart', async () => {
    await prepareSave();
    const request = await listen();
    const training = completedTrainingFixture();
    const foundry = await (await request('register', undefined, { login: 'first', password, confirmPassword: password })).json();
    const relay = await (await request('register', undefined, { login: 'second', password, confirmPassword: password })).json();
    expect((await request('join', foundry.key, { name: 'Первый завод', faction: 'foundry', role: 'airframe', training })).status).toBe(201);
    const relayJoin = await request('join', relay.key, { name: 'Второй завод', faction: 'relay', role: 'battery', training });
    expect(relayJoin.status).toBe(201);
    const relayView: CampaignView = await relayJoin.json();
    const initial: CampaignSync = await (await request('state', foundry.key, undefined, 'full')).json();
    if (initial.kind !== 'snapshot') throw new Error('Ожидался полный снимок.');
    const unchanged: CampaignSync = await (await request('state', foundry.key, undefined, initial.cursor)).json();
    expect(unchanged).toEqual({ kind: 'delta', from: initial.cursor, cursor: initial.cursor, changes: [] });
    const rival: CampaignSync = await (await request('state', relay.key, undefined, initial.cursor)).json();
    expect(rival).toMatchObject({ kind: 'snapshot', view: { player: { id: relayView.player.id } } });

    const changed = await request('command', foundry.key, { type: 'edit', revision: initial.view.player.revision,
      command: { type: 'pause', paused: true } }, 'full');
    expect(changed.status).toBe(200);
    const next = await changed.json() as CampaignView;
    expect(next.player.factory.isPaused).toBe(true);
    const acknowledgedAt = changed.headers.get(campaignCursorHeader);
    expect(acknowledgedAt).toBeTruthy();
    const delta: CampaignSync = await (await request('state', foundry.key, undefined, initial.cursor)).json();
    if (delta.kind !== 'delta') throw new Error('Ожидалась дельта изменений.');
    expect(delta.cursor).toBe(acknowledgedAt);
    expect(applyCampaignDelta(initial.view, delta.changes)).toEqual(next);
    expect(JSON.stringify(delta).length).toBeLessThan(JSON.stringify(next).length);
    expect(initial.view.player.factory.isPaused).toBe(false);
    await server!.close();
    const restarted = await listen();
    const fallback: CampaignSync = await (await restarted('state', foundry.key, undefined, delta.cursor)).json();
    expect(fallback).toMatchObject({ kind: 'snapshot', view: next });
    expect(fallback.cursor).not.toBe(delta.cursor);
  });
});

it('reports catch-up and deduplicates an ambiguous debit across tabs and a restart', async () => {
  const file=await prepareSave();
  const campaign=createCampaign();
  const owner=joinCampaign(campaign,'owner','Владелец','foundry','airframe');
  const rival=joinCampaign(campaign,'rival','Вторая сторона','relay','battery');
  owner.factory.isPaused=rival.factory.isPaused=true;
  const token=randomBytes(32).toString('base64url');
  const keys={[createHash('sha256').update(token).digest('hex')]:owner.id};
  campaign.startedAt=Date.now()-960*60000;
  await writeFile(file,JSON.stringify({campaign,minuteMs:60000,keys}));
  let api=await listen();
  const read=async ():Promise<CampaignView>=>(await api('state',token)).json();
  const first=await read();
  expect(first.catchUpTo).toBe(960);
  expect(first.minute).toBeLessThan(960);
  const intent={serial:1,player:owner.id,id:'a'.repeat(32),season:1};
  const command={type:'contract',good:'steel',quantity:4,price:15,hours:6,intent};
  expect((await api('command',token,command)).status).toBe(503);
  for(let i=0;i<4;i++) if (!(await read()).catchUpTo) break;
  const ready=await read();
  expect(ready.catchUpTo).toBeUndefined();
  expect(ready.player.factory.credits).toBe(900);
  const responses=await Promise.all([api('command',token,command),api('command',token,command)]);
  expect(responses.map(r=>r.status)).toEqual([200,200]);
  expect((await api('command',token,{...command,price:16})).status).toBe(409);
  expect((await api('command',token,{...command,intent:{...intent,id:'b'.repeat(32)}})).status).toBe(409);
  await server!.close();
  api=await listen();
  const restored=await (await api('command',token,command)).json();
  expect(restored.player.factory.credits).toBe(840);
  expect(restored.player.commandReceipt).toMatchObject({serial:1,id:intent.id});
  expect(restored.contracts).toHaveLength(1);
  expect((await api('command',token,{...command,intent:{...intent,serial:2,season:0}})).status).toBe(409);
  expect((await read()).player.factory.credits).toBe(840);
});
