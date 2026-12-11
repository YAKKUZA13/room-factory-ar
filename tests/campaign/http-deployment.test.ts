import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createCampaignHttpServer } from '../../server/campaign-http';
import { campaignApiPath } from '../../src/campaign/endpoint';
import { campaignCursorHeader, campaignSyncHeader } from '../../src/campaign/sync';
import { completedTrainingFixture } from '../training-fixture';

it('serves Pages requests with explicit CORS, registration and authenticated campaign deltas', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'room-factory-http-'));
  const origin = 'https://player.example';
  const api = createCampaignHttpServer({ file: join(directory, 'campaign.json'), minuteMs: 60_000, webOrigin: origin });
  try {
    api.listen(0, '127.0.0.1');
    await once(api, 'listening');
    const address = api.address();
    if (!address || typeof address === 'string') throw new Error('В тесте нет адреса API.');
    const base = `http://127.0.0.1:${address.port}`;
    const request = (path: string, init?: RequestInit) => fetch(base + campaignApiPath + path, init);
    const health = await request('status');
    expect(await health.json()).toMatchObject({ enabled: true });
    expect(health.headers.get('access-control-allow-origin')).toBeNull();
    expect((await fetch(base + '/campaign.json')).status).toBe(404);

    const preflight = await request('command', { method: 'OPTIONS', headers: {
      Origin: origin, 'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'Authorization, Content-Type, X-Campaign-Sync',
    } });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe(origin);
    expect(preflight.headers.get('access-control-allow-headers')).toBe(`authorization, content-type, ${campaignSyncHeader}`);
    const denied = await request('state', { headers: { Origin: 'https://player.example.other.example' } });
    expect(denied.status).toBe(403);
    expect(denied.headers.get('access-control-allow-origin')).toBeNull();
    const unauthorized = await request('state', { headers: { Origin: origin } });
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.headers.get('access-control-allow-origin')).toBe(origin);

    const password = 'campaign-local-test-password';
    const registered = await request('register', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ login: 'mechanic', password, confirmPassword: password }),
    });
    expect(registered.status).toBe(201);
    const account: { key: string } = await registered.json();
    const auth = { Origin: origin, Authorization: `Bearer ${account.key}` };
    const joined = await request('join', { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Механик', faction: 'foundry', role: 'airframe', training: completedTrainingFixture() }),
    });
    expect(joined.status).toBe(201);
    const initial = await request('state', { headers: { ...auth, [campaignSyncHeader]: 'full' } });
    expect(initial.status).toBe(200);
    expect(initial.headers.get('access-control-expose-headers')).toBe(campaignCursorHeader);
    expect(initial.headers.get('cache-control')).toBe('no-store');
    const snapshot = await initial.json();
    expect(snapshot).toMatchObject({ kind: 'snapshot', view: { player: { name: 'Механик' } } });
    const delta = await request('state', { headers: { ...auth, [campaignSyncHeader]: snapshot.cursor } });
    expect(await delta.json()).toMatchObject({ kind: 'delta', from: snapshot.cursor, changes: [] });
  } finally {
    await new Promise<void>((resolve, reject) => api.close(error => error ? reject(error) : resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});
