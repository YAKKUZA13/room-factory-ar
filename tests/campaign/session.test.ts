import { createHash, randomBytes, scryptSync } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type ViteDevServer } from 'vite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { campaignServer } from '../../server/campaign-server';
import { createCampaign, joinCampaign } from '../../src/campaign/engine';
import { applyCampaignDelta, campaignCursorHeader, campaignSyncHeader, type CampaignSync } from '../../src/campaign/sync';
import type { CampaignView } from '../../src/campaign/model';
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
