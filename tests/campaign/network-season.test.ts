import { seasonProgress } from '../../src/campaign/strategy';
import { seasonPanel } from '../../src/campaign/strategy-ui';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'vite';
import { expect, it, vi } from 'vitest';
import { campaignServer } from '../../server/campaign-server';
import { getResearch, PROJECTS, type ResearchId } from '../../src/campaign/content';
import { createCampaign } from '../../src/campaign/engine';
import {
  CYCLE_MINUTES, FACTIONS, cargoSize, factoryId, hubId, operationWarehouse,
  type CampaignCommand, type CampaignView, type Faction, type Good, type Inventory, type Role,
} from '../../src/campaign/model';
import type { WorldCommand } from '../../src/campaign/world-model';
import type { FactoryCommand } from '../../src/core/types';
import { completedTrainingFixture } from '../training-fixture';

const password = 'season-account-passphrase';
const minuteMs = 250;
const roles: Role[] = ['airframe', 'controller', 'battery', 'controller'];
type Account = { key: string; id: string };
type Team = [Account, Account, Account, Account];
type Place = readonly [q: number, r: number];

function stock(view: CampaignView, warehouse: string, good: Good): number {
  return view.warehouses.find(store => store.id === warehouse)?.stock[good] ?? 0;
}

function sectorAt(view: CampaignView, [q, r]: Place) {
  const sector = view.world!.sectors.find(entry => entry.q === q && entry.r === r);
  if (!sector) throw new Error(`Нет сектора ${q}, ${r}`);
  return sector;
}

function addMaterials(stock: Inventory, materials: Inventory): void {
  for (const [good, quantity] of Object.entries(materials) as [Good, number][]) {
    stock[good] = (stock[good] ?? 0) + quantity;
  }
}

it('checks 4v4 HTTP protocol through victory and reset with pre-stocked drone, research and elevator materials', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'room-factory-network-season-'));
  const file = join(directory, 'campaign.json');
  const campaign = createCampaign();
  const researchOrder = new Set<ResearchId>();
  const prerequisite = (technology: ResearchId): void => {
    if (researchOrder.has(technology)) return;
    for (const required of getResearch(technology).requires) prerequisite(required as ResearchId);
    researchOrder.add(technology);
  };
  prerequisite(PROJECTS.elevator[1]);
  // The scenario starts with material procurement complete at the hubs.
  // Players still manufacture field drones, carry all freight and build all modules.
  for (const faction of FACTIONS) {
    const hub = campaign.warehouses.find(warehouse => warehouse.id === hubId(faction))!;
    addMaterials(hub.stock, { airframe: 12, avionics: 12 });
    if (faction === 'foundry') {
      for (const technology of researchOrder) {
        if (!campaign.world!.technologies[faction].includes(technology)) addMaterials(hub.stock, getResearch(technology).inputs);
      }
      for (const module of PROJECTS.elevator[2]) addMaterials(hub.stock, module);
    }
  }
  await writeFile(file, JSON.stringify({ campaign, minuteMs, keys: {} }));
  vi.stubEnv('ROOM_FACTORY_CAMPAIGN_FILE', file);
  vi.stubEnv('ROOM_FACTORY_MINUTE_MS', String(minuteMs));
  const epoch = Date.UTC(2026, 11, 10, 12);
  let now = epoch;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
  let server: Awaited<ReturnType<typeof createServer>> | undefined;
  try {
    async function listen(): Promise<string> {
      server = await createServer({ configFile: false, logLevel: 'silent', plugins: [campaignServer('/')],
        server: { host: '127.0.0.1', port: 0, watch: null, ws: false } });
      await server.listen();
      const address = server.httpServer?.address();
      if (!address || typeof address === 'string') throw new Error('Веб-сервер кампании не запустился.');
      return `http://127.0.0.1:${address.port}/api/campaign/`;
    }

    let base = await listen();

    function request(path: string, data?: unknown, account?: Account): Promise<Response> {
      const headers = new Headers();
      if (account) headers.set('Authorization', `Bearer ${account.key}`);
      if (data !== undefined) headers.set('Content-Type', 'application/json');
      return fetch(base + path, { method: data === undefined ? 'GET' : 'POST', headers,
        body: data === undefined ? undefined : JSON.stringify(data) });
    }

    async function read(account: Account): Promise<CampaignView> {
      const response = await request('state', undefined, account);
      expect(response.status).toBe(200);
      return response.json();
    }

    async function command(account: Account, input: CampaignCommand): Promise<CampaignView> {
      const response = await request('command', input, account);
      const result = await response.json();
      expect(response.status, JSON.stringify({ input, error: result.error })).toBe(200);
      return result;
    }

    const training = completedTrainingFixture();
    async function register(faction: Faction): Promise<Team> {
      const accounts: Account[] = [];
      for (const [index, role] of roles.entries()) {
        const login = `${faction}-${index + 1}`;
        const registered = await request('register', { login, password, confirmPassword: password });
        expect(registered.status).toBe(201);
        const { key } = await registered.json() as { key: string };
        const response = await request('join', { name: login, faction, role, training }, { key, id: '' });
        expect(response.status).toBe(201);
        const view = await response.json() as CampaignView;
        expect(view.player).toMatchObject({ faction, role, starterBlueprint: 'incomplete' });
        accounts.push({ key, id: view.player.id });
      }
      return accounts as Team;
    }

    const foundry = await register('foundry');
    const relay = await register('relay');
    const host = foundry[0];
    expect((await request('command', { type: 'start' }, relay[0])).status).toBe(400);
    const started = await command(host, { type: 'start' });
    expect(started.players).toHaveLength(8);
    expect(started.startedAt).toBe(epoch);

    async function advance(target: number): Promise<CampaignView> {
      now = Math.max(now, epoch + target * minuteMs);
      let view = await read(host);
      while (view.minute < target && !view.ended) {
        const previous = view.minute;
        view = await read(host);
        expect(view.minute).toBeGreaterThan(previous);
      }
      return view;
    }
    const currentMinute = () => (now - epoch) / minuteMs;
    const nextCycle = () => (Math.floor(currentMinute() / CYCLE_MINUTES) + 1) * CYCLE_MINUTES;
    const worldCommand = (input: WorldCommand): CampaignCommand => ({ type: 'world', command: input });
    const vote = (account: Account, proposal: string, approve = true) => command(account, { type: 'vote', proposal, approve });
    let turn = 0;

    async function decide(team: Team, input: CampaignCommand, author = team[0]): Promise<CampaignView> {
      const proposal = (await command(author, input)).factionProposals?.at(-1);
      expect(proposal?.status).toBe('pending');
      const voters = team.filter(account => account !== author);
      const first = voters[turn % voters.length]!;
      const second = voters[(turn + 1) % voters.length]!;
      turn++;
      const id = proposal!.id;
      const stillPending = (await vote(first, id)).factionProposals?.find(entry => entry.id === id);
      expect(stillPending?.status).toBe('pending');
      const approved = await vote(second, id);
      expect(approved.factionProposals?.find(entry => entry.id === id)).toMatchObject({
        status: 'executed', resultTally: { approval: 3, required: 3, total: 4 },
      });
      return approved;
    }

    async function edit(account: Account, input: FactoryCommand): Promise<CampaignView> {
      const { player } = await read(account);
      return command(account, { type: 'edit', revision: player.revision, command: input });
    }

    async function ship(team: Team, from: string, to: string, cargo: Inventory, operator = team[0], contract: string | null = null) {
      const before = await read(operator);
      const freighter = before.drones.find(vehicle => vehicle.phase === 'idle' && !vehicle.route);
      expect(freighter, 'Свободный борт для рейса').toBeDefined();
      expect(cargoSize(cargo)).toBeLessThanOrEqual(32);
      const approved = await decide(team, { type: 'route', drone: freighter!.id, from, to, cargo, contract,
        repeat: false, batteryBelow: null }, operator);
      let vehicle = approved.drones.find(asset => asset.id === freighter!.id)!;
      expect(['pickup', 'outbound']).toContain(vehicle.phase);
      for (let stop = 0; stop < 6 && vehicle.phase !== 'idle'; stop++) {
        expect(['blocked', 'return-blocked']).not.toContain(vehicle.phase);
        await advance(Math.max(currentMinute() + 1, vehicle.until));
        vehicle = (await read(operator)).drones.find(asset => asset.id === freighter!.id)!;
      }
      expect(vehicle).toMatchObject({ phase: 'idle', trips: freighter!.trips + 1, route: null });
      const delivered = await read(operator);
      for (const [good, quantity] of Object.entries(cargo) as [Good, number][]) {
        expect(stock(delivered, to, good)).toBeGreaterThanOrEqual(stock(before, to, good) + quantity);
      }
      return delivered;
    }

    async function buildDrones(team: Team, faction: Faction): Promise<void> {
      const operator = team[0];
      const warehouse = factoryId(operator.id);
      const ready = await ship(team, hubId(faction), warehouse, { airframe: 12, avionics: 12 });
      expect(stock(ready, warehouse, 'drone')).toBe(0);
      await edit(operator, { type: 'place', buildingType: 'generator', level: 5, x: 2, z: 2, rotation: 0 });
      const built = await edit(operator, { type: 'place', buildingType: 'processor', recipe: 'drone', level: 5, x: 3, z: 3, rotation: 0 });
      const station = built.player.factory.buildings.find(building => building.level === 5 && building.recipe === 'drone')!;
      await command(operator, worldCommand({ action: 'import', building: station.id, enabled: true }));
      await command(operator, { type: 'port', building: station.id, enabled: true });
      await advance(currentMinute() + 80);
      const produced = await read(operator);
      expect(produced.player.produced.drone).toBe(12);
      expect(stock(produced, warehouse, 'drone')).toBe(12);
      await ship(team, warehouse, hubId(faction), { drone: 12 });
      await edit(operator, { type: 'pause', paused: true });
    }

    for (const account of [...foundry.slice(1), ...relay.slice(1)]) {
      await edit(account, { type: 'pause', paused: true });
    }
    await buildDrones(foundry, 'foundry');
    await buildDrones(relay, 'relay');

    const capital = hubId('foundry');
    for (const technology of researchOrder) {
      const before = await read(host);
      if (before.world!.technologies.foundry.includes(technology)) continue;
      const approved = await decide(foundry, worldCommand({ action: 'research', technology }), foundry[1]);
      const trial = approved.world!.trials.find(trial => trial.technology === technology && trial.faction === 'foundry');
      expect(trial).toBeDefined();
      expect(approved.world!.technologies.foundry).not.toContain(technology);
      expect((await advance(trial!.completion)).world!.technologies.foundry).toContain(technology);
    }

    const capitalSector = (await read(host)).warehouses.find(store => store.id === capital)!.sector;
    const opened = await decide(foundry, worldCommand({ action: 'project-site', project: 'elevator', sector: capitalSector }));
    const site = opened.world!.projectSites!.foundry.elevator!.warehouse;
    expect(opened.warehouses.find(store => store.id === site)).toMatchObject({ project: 'elevator', projectModules: [], stock: {} });

    const vendor = foundry[3];
    const vendorStore = factoryId(vendor.id);
    const titanium = PROJECTS.elevator[2][0].titanium;
    await ship(foundry, capital, vendorStore, { titanium });
    const purchase = await decide(foundry, worldCommand({ action: 'project-contract', project: 'elevator', good: 'titanium',
      quantity: titanium, price: 4, hours: 2, factionFunds: true }));
    const contract = purchase.contracts.find(entry => entry.project === 'elevator')!;
    expect(contract).toMatchObject({ to: site, accepted: 0, factionFunds: true });
    const reserved = await command(vendor, worldCommand({ action: 'reserve-contract', contract: contract.id }));
    expect(reserved.warehouses.find(store => store.id === vendorStore)?.reservations?.[contract.id]).toEqual({ titanium });
    const delivered = await ship(foundry, vendorStore, site, { titanium }, vendor, contract.id);
    expect(delivered.contracts.find(entry => entry.id === contract.id)?.accepted).toBe(titanium);

    for (const [module, materials] of PROJECTS.elevator[2].entries()) {
      const install = worldCommand({ action: 'project', project: 'elevator', module });
      expect((await request('command', install, host)).status).toBe(400);
      for (const [good, quantity] of Object.entries(materials) as [Good, number][]) {
        const gap = quantity - stock(await read(host), site, good);
        for (let remaining = gap; remaining > 0; remaining -= 32) {
          await ship(foundry, capital, site, { [good]: Math.min(32, remaining) });
        }
      }
      const installed = await decide(foundry, install);
      expect(installed.warehouses.find(store => store.id === site)?.projectModules).toEqual(
        Array.from({ length: module + 1 }, (_entry, index) => index),
      );
    }
    expect((await read(host)).world!.achievements[host.id]).toContain('Отец отечественной промышленности');
    expect((await read(host)).winner).toBeNull();

    // Both sides advance along the central corridor. Two separate western
    // branches give Foundry its other strategic sites.
    async function stage(team: Team, faction: Faction, origin: Place, quantity: number): Promise<string> {
      const view = await read(team[0]);
      const sector = sectorAt(view, origin);
      expect(sector.owner).toBe(faction);
      const pad = operationWarehouse(faction, sector.id);
      if (!view.warehouses.some(store => store.id === pad)) {
        await decide(team, worldCommand({ action: 'fortify', sector: sector.id }));
      }
      await ship(team, hubId(faction), pad, { drone: quantity });
      return pad;
    }

    async function deploy(team: Team, from: string, target: Place, quantity: number): Promise<number> {
      const before = await read(team[0]);
      const sector = sectorAt(before, target).id;
      const approved = await decide(team, worldCommand({ action: 'deploy-units', from, sector, quantity }));
      expect(stock(approved, from, 'drone')).toBe(stock(before, from, 'drone') - quantity);
      return sector;
    }

    const western = await stage(foundry, 'foundry', [-3, 0], 2);
    const eastern = await stage(relay, 'relay', [3, 0], 1);
    await deploy(foundry, western, [-2, 0], 1);
    await deploy(foundry, western, [-3, 1], 1);
    await deploy(relay, eastern, [2, 0], 1);
    const tooEarly = await advance(nextCycle());
    expect(sectorAt(tooEarly, [-2, 0]).owner).toBeNull();
    const firstCapture = await advance(nextCycle() + CYCLE_MINUTES);
    expect(sectorAt(firstCapture, [-2, 0]).owner).toBe('foundry');
    expect(sectorAt(firstCapture, [-3, 1]).owner).toBe('foundry');
    expect(sectorAt(firstCapture, [2, 0]).owner).toBe('relay');

    const westBridge = await stage(foundry, 'foundry', [-2, 0], 2);
    const westObject = await stage(foundry, 'foundry', [-3, 1], 1);
    const eastBridge = await stage(relay, 'relay', [2, 0], 1);
    await deploy(foundry, westBridge, [-1, 0], 1);
    await deploy(foundry, westBridge, [-2, -1], 1);
    await deploy(foundry, westObject, [-3, 2], 1);
    await deploy(relay, eastBridge, [1, 0], 1);
    const secondCapture = await advance(nextCycle() + CYCLE_MINUTES * 2);
    const strategic: Place[] = [[-2, -1], [-3, 2], [0, 0]];
    for (const position of strategic.slice(0, 2)) {
      expect(sectorAt(secondCapture, position)).toMatchObject({ kind: 'strategic', owner: 'foundry' });
    }
    expect(secondCapture.winner).toBeNull();

    const westCore = await stage(foundry, 'foundry', [-1, 0], 2);
    const eastCore = await stage(relay, 'relay', [1, 0], 1);
    await advance(nextCycle());
    const center = await deploy(foundry, westCore, [0, 0], 2);
    await deploy(relay, eastCore, [0, 0], 1);
    const contested = await advance(currentMinute() + 20);
    expect(contested.world!.front?.sectors[center]?.units).toMatchObject({ foundry: 2, relay: 1 });
    await server!.close();
    base = await listen();
    const restored = await read(relay[0]);
    expect(restored.minute).toBe(contested.minute);
    expect(restored.world!.front?.sectors[center]?.units).toEqual(contested.world!.front?.sectors[center]?.units);
    const aftermath = await advance(nextCycle());
    expect(sectorAt(aftermath, [0, 0]).owner).toBeNull();
    expect(aftermath.winner).toBeNull();
    const captured = await advance(nextCycle());
    expect(sectorAt(captured, [0, 0])).toMatchObject({ owner: 'foundry', held: 1 });
    expect(captured.ended).toBe(false);
    expect(seasonProgress(captured,'foundry')).toMatchObject({held:2,eligible:false});
    expect(seasonPanel(captured)).toContain('2/3');
    const won = await advance(nextCycle());
    expect(won).toMatchObject({ ended: true, winner: 'foundry' });
    expect(seasonProgress(won,'foundry')).toMatchObject({held:3,eligible:true});
    expect(seasonPanel(won)).toContain('3/3');
    for (const position of strategic) {
      const sector = sectorAt(won, position);
      expect(sector.owner).toBe('foundry');
      expect(sector.held).toBeGreaterThanOrEqual(2);
    }
    const rivalResult = await read(relay[0]);
    expect(rivalResult).toMatchObject({ ended: true, winner: 'foundry' });
    expect(rivalResult.warehouses.some(store => store.id === site)).toBe(false);
    const report = won.world!.report!;
    const projectCargo = PROJECTS.elevator[2].reduce((total, materials) => total + cargoSize(materials), 0);
    expect(report.factions).toEqual({
      foundry: { produced: 12, delivered: 24 + 12 + titanium + projectCargo + 7, orders: 1, modules: 4 },
      relay: { produced: 12, delivered: 24 + 12 + 3, orders: 0, modules: 0 },
    });
    expect(report.personal).toEqual({
      [host.id]: { produced: 12, delivered: 24 + 12 + projectCargo + 7, orders: 0, modules: 4 },
    });
    expect(rivalResult.world!.report?.personal).toEqual({ [relay[0].id]: report.factions.relay });
    expect((await read(vendor)).world!.report?.personal).toEqual({
      [vendor.id]: { produced: 0, delivered: titanium, orders: 1, modules: 0 },
    });

    const next = worldCommand({ action: 'next', weeks: 2 });
    const ballot = (await command(relay[0], next)).factionProposals!.at(-1)!;
    expect((await request('command', next, host)).status).toBe(400);
    expect(ballot.status).toBe('pending');
    for (const account of [foundry[1], foundry[2], foundry[3], relay[1]]) {
      const waiting = await vote(account, ballot.id);
      expect(waiting).toMatchObject({ ended: true, winner: 'foundry', minute: won.minute });
      expect(waiting.world!.season).toBe(1);
      expect(sectorAt(waiting, [0, 0]).owner).toBe('foundry');
    }
    const reset = await vote(relay[2], ballot.id);
    expect(reset).toMatchObject({ minute: 0, startedAt: null, ended: false, winner: null });
    expect(reset.world).toMatchObject({ season: 2, duration: 14 * 24 * 60, archive: [{ season: 1, winner: 'foundry', duration: won.minute }] });
    expect(reset.world!.projectSites).toBeUndefined();
    expect(reset.world!.report).toBeUndefined();
    expect(reset.world!.archive[0]?.report?.factions).toEqual(report.factions);
    expect(Object.keys(reset.world!.archive[0]!.report!.personal)).toEqual([relay[2].id]);
    expect(reset.world!.technologies.relay).toEqual(campaign.world!.technologies.relay);
    expect(reset.world!.technologies.foundry).toEqual(campaign.world!.technologies.foundry);
    expect(reset.world!.front?.sectors ?? {}).toEqual({});
    expect(reset.warehouses.some(store => store.id === site)).toBe(false);
    expect(reset.contracts).toEqual([]);
    expect(sectorAt(reset, [0, 0]).owner).toBeNull();
    const switched = await command(host, worldCommand({ action: 'switch-faction', faction: 'relay' }));
    expect(switched.player).toMatchObject({ id: host.id, faction: 'relay', produced: {}, starterBlueprint: 'incomplete' });
    expect(switched.world!.achievements[host.id]).toContain('Отец отечественной промышленности');
    expect(switched.world!.archive[0]?.report).toEqual(report);
    expect((await read(foundry[1])).players.filter(member => member.faction === 'relay')).toHaveLength(5);
  } finally {
    try {
      await server?.close();
    } finally {
      clock.mockRestore();
      vi.unstubAllEnvs();
      await rm(directory, { recursive: true, force: true });
    }
  }
}, 60_000);
