import { randomBytes } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, vi } from 'vitest';
import { openCampaign } from '../../server/campaign-server';
import { completedTrainingFixture } from '../training-fixture';
import { getResearch, PROJECTS, type ResearchId } from '../../src/campaign/content';
import { starterAssembly } from '../../src/campaign/factory';
import { CYCLE_MINUTES, FACTIONS, factoryId, hubId, operationWarehouse, type CampaignCommand,
  type CampaignView, type Faction, type Good, type Inventory } from '../../src/campaign/model';
import type { WorldCommand } from '../../src/campaign/world-model';
import { EXTRACTOR_CYCLE_SECONDS } from '../../src/core/constants';
import { RECIPES, recipeInputs } from '../../src/core/recipes';
import type { FactoryCommand, RawResource, RecipeId } from '../../src/core/types';

type Account = { name: string; key: string; id: string; view: CampaignView };
type Position = [number, number];
const world = (command: WorldCommand): CampaignCommand => ({ type: 'world', command });
const items = (stock: Inventory) => Object.entries(stock) as [Good, number][];
const roles = ['airframe', 'controller', 'battery', 'controller'] as const;

const interval = 720;
const minuteMs = 250;

export async function playSeason(mode: Faction | 'draw' | 'short' | 'medium') {
  const windowMinutes = mode === 'short' ? 90 : mode === 'medium' ? 240 : 360;
  const limited = windowMinutes < CYCLE_MINUTES;
  const started = performance.now();
  const directory = mkdtempSync(join(tmpdir(), 'rf19-'));
  const output = process.env.RF19_OUTPUT!;
  mkdirSync(output, { recursive: true });
  const journal = join(output, mode + '.jsonl');
  writeFileSync(journal, '');
  const aliases = new Map<string, string>();
  const commands: Record<string, number> = {};
  const windows = new Set<number>();
  const api = openCampaign(join(directory, 'campaign.json'), minuteMs);
  const server = createServer((req, res) => void api.handle(req.url!, req, res));
  const epoch = Date.UTC(2026, 11, 10, 12);
  let minute = 0;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => epoch + minute * minuteMs);
  const events: { minute: number; event: string; data: unknown }[] = [];
  function log(event: string, data?: unknown, milestone = false) {
    const row = { minute, event, data };
    const line = JSON.stringify(row).replace(/[0-9a-f]{16}/g, id => aliases.get(id) ?? id);
    appendFileSync(journal, line + '\n');
    if (milestone) events.push(row);
  }
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('Нет локального HTTP-сервера');
    const base = 'http://127.0.0.1:' + address.port + '/';
    async function request(path: string, body?: unknown, key?: string, status = 200) {
      const response = await fetch(base + path, { method: body ? 'POST' : 'GET',
        headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: 'Bearer ' + key } : {}) },
        body: body ? JSON.stringify(body) : undefined });
      const result = await response.json();
      if (response.status !== status) throw Error([minute, path, response.status, result.error].join(' '));
      return result;
    }
    function read(a: Account): Promise<CampaignView> {
      return request('state', undefined, a.key).then(v => a.view = v);
    }
    async function send(a: Account, input: CampaignCommand): Promise<CampaignView> {
      if (minute % interval >= windowMinutes) throw Error('Команда вне окна активности');
      windows.add(Math.floor(minute / interval));
      commands[a.name] = (commands[a.name] ?? 0) + 1;
      log(a.name, input);
      return a.view = await request('command', input, a.key);
    }
    const edit = (a: Account, command: FactoryCommand) => send(a, { type: 'edit', revision: a.view.player.revision, command });
    const vote = (a: Account, proposal: string) => send(a, { type: 'vote', proposal, approve: true });

    async function register(faction: Faction) {
      const team: Account[] = [];
      for (const [i, role] of roles.entries()) {
        const name = faction + '-' + i;
        const password = randomBytes(20).toString('hex');
        const { key } = await request('register', { login: name, password, confirmPassword: password }, undefined, 201);
        const join = { name, faction, role };
        await request('join', join, key, 403);
        await request('training', { training: completedTrainingFixture() }, key);
        const view: CampaignView = await request('join', join, key, 201);
        expect(view.player).toMatchObject({ faction, role, starterBlueprint: 'incomplete', produced: {} });
        aliases.set(view.player.id, name);
        team.push({ name, key, id: view.player.id, view });
        log('trained', join);
      }
      const [mechanic, electronics, battery, engineer] = team as [Account, Account, Account, Account];
      const hub = hubId(faction);
      const shop = factoryId(engineer.id);
      const metrics = { decisions: 0, flights: 0, arrivals: 0, mines: {} as Inventory };
      const sector = ([x, r]: Position) => {
        const q = faction === 'foundry' ? x : -x - r;
        return engineer.view.world!.sectors.find(s => s.q === q && s.r === r)!;
      };
      async function decide(input: CampaignCommand, author = mechanic) {
        const ballot = (await send(author, input)).factionProposals!.at(-1)!;
        expect(ballot.status).toBe('pending');
        const others = team.filter(a => a !== author);
        const pending = await vote(others[metrics.decisions % 3]!, ballot.id);
        expect(pending.factionProposals!.find(p => p.id === ballot.id)?.status).toBe('pending');
        const done = await vote(others[(metrics.decisions + 1) % 3]!, ballot.id);
        const result = done.factionProposals!.find(p => p.id === ballot.id);
        expect(result).toMatchObject({ status: 'executed', resultTally: { approval: 3, required: 3, total: 4 } });
        metrics.decisions++;
        return done;
      }
      const stock = (id = shop) => engineer.view.warehouses.find(store => store.id === id)!.stock;
      return { faction, team, mechanic, electronics, battery, engineer, hub, shop, metrics, sector, decide, stock };
    }
    type Side = Awaited<ReturnType<typeof register>>;
    const west = await register('foundry');
    const east = await register('relay');
    const sides = [west, east];
    async function both<T>(action: (s: Side) => Promise<T>) {
      return [await action(west), await action(east)];
    }
    const host = west.mechanic;
    const start = await send(host, { type: 'start' });
    expect(start.players).toHaveLength(8);
    const refresh = () => both(s => read(s.engineer));
    const deadline = new Error('Время сезона истекло');
    async function advance(target: number) {
      if (target < minute) throw Error('Время пошло назад');
      minute = target;
      // The production tick has a bounded catch-up batch. No save or state edits.
      const views = await both(async s => {
        let v = await read(s.engineer);
        while (!v.ended && v.minute < minute) {
          const prev = v.minute;
          v = await read(s.engineer);
          expect(v.minute).toBeGreaterThan(prev);
        }
        return v;
      });
      expect(views[1]!.minute).toBe(views[0]!.minute);
      log('tick', { server: views[0]!.minute, firstMine: west.sector([-2, 0]).owner, center: west.sector([0, 0]).owner, held: west.sector([0, 0]).held });
      if (limited && views[0]!.ended) throw deadline;
    }
    async function room(duration: number) {
      if (duration >= windowMinutes) throw Error('Слишком длинная операция');
      if (minute % interval + duration >= windowMinutes) {
        await advance(minute - minute % interval + interval);
        log('shift', sides.map(s => ({ faction: s.faction, treasury: s.engineer.view.world!.treasury[s.faction], stock: s.stock() })));
      }
    }
    const nextShift = () => advance(minute - minute % interval + interval);
    await refresh();
    await both(async s => {
      const rival = s === west ? east : west;
      const attempt = { type: 'contract', supplier: rival.mechanic.id, good: 'airframe', quantity: 1, price: 18, hours: 2 };
      const denied = await request('command', attempt, s.engineer.key, 400);
      expect(denied.error).toContain('своей фракции');
      expect(s.engineer.view.warehouses.some(w => w.faction !== s.faction)).toBe(false);
      const freight = await request('command', { type: 'route', drone: s.engineer.view.drones[0]!.id,
        from: s.hub, to: rival.hub, cargo: { lithium: 1 }, contract: null, repeat: false, batteryBelow: null }, s.engineer.key, 400);
      expect(freight.error).toContain('другой фракции');
      const unchanged = await read(s.engineer);
      expect(unchanged.contracts).toEqual([]);
      expect(unchanged.factionProposals ?? []).toEqual([]);
      expect(s.stock(s.hub).lithium).toBe(12);
      log('enemy-denied', { faction: s.faction, direct: denied.error, freight: freight.error });
      for (const a of [s.mechanic, s.electronics, s.battery]) {
        const placed = await edit(a, starterAssembly(a.view.player.role));
        await send(a, { type: 'port', building: placed.player.factory.buildings.at(-1)!.id, enabled: true });
      }
      // Convert the fourth incomplete line into a small configurable workshop.
      for (const b of s.engineer.view.player.factory.buildings) {
        if (b.type !== 'generator') await edit(s.engineer, { type: 'remove', id: b.id });
      }
    });
    const first: Record<string, number> = {};
    for (let t = 1; t <= 30; t++) {
      await advance(t);
      for (const s of sides) {
        for (const a of [s.mechanic, s.electronics, s.battery]) {
          if (s.stock(factoryId(a.id))[a.view.player.role]) first[a.name] ??= t;
        }
        if (!s.stock(factoryId(s.battery.id)).lithium) first[s.faction + '-lithium-empty'] ??= t;
      }
    }
    expect(Object.keys(first)).toHaveLength(8);
    log('start', first, true);
    type Shipment = { from: string; to: string; cargo: Inventory; author: Account; contract?: string };
    const free = (s: Side) => s.engineer.view.drones.find(d => d.phase === 'idle' && !d.route && d.vehicle === 'cargo');
    async function ship(plan: (s: Side) => Shipment) {
      await room(48);
      await refresh();
      for (let n = 0; sides.some(s => !free(s)) && n < 6; n++) await advance(minute + 5);
      const flights = await both(async s => {
        const { from, to, cargo, author, contract } = plan(s);
        const drone = free(s)!.id;
        const approved = await s.decide({ type: 'route', drone, from, to, cargo, contract: contract ?? null,
          repeat: false, batteryBelow: null }, author);
        const d = approved.drones.find(d => d.id === drone)!;
        expect(['pickup', 'outbound']).toContain(d.phase);
        s.metrics.flights++;
        return { side: s, drone, to, cargo, depart: minute };
      });
      await refresh();
      for (let phase = 0; phase < 3; phase++) {
        const moving = flights.map(f => f.side.engineer.view.drones.find(d => d.id === f.drone)!)
          .filter(d => d.phase === 'pickup' || d.phase === 'outbound');
        if (!moving.length) break;
        await advance(Math.max(...moving.map(d => d.until)));
      }
      for (const { side, drone, to, cargo, depart } of flights) {
        const receipt = side.engineer.view.drones.find(d => d.id === drone)!.lastUnload!;
        expect(receipt).toMatchObject({ warehouse: to, cargo, returning: false });
        expect(receipt.minute).toBeGreaterThan(depart);
        side.metrics.arrivals++;
        log('unload', { side: side.faction, drone, receipt });
      }
    }
    const income = await both(async s => {
      const before = (await read(s.mechanic)).player.factory.credits;
      const v = await send(s.mechanic, world({ action: 'municipal-order', season: 1, cycle: 0 }));
      expect(v.contracts.at(-1)).toMatchObject({ quantity: 4, accepted: 0, price: 18 });
      return before;
    });
    await ship(s => ({ from: factoryId(s.mechanic.id), to: s.hub, author: s.mechanic,
      cargo: { airframe: 4 }, contract: s.mechanic.view.contracts.at(-1)!.id }));
    for (const [i, s] of sides.entries()) {
      expect((await read(s.mechanic)).player.factory.credits).toBe(income[i]! + 72);
    }
    log('income', 72, true);
    await ship(s => ({ from: s.hub, to: factoryId(s.battery.id), cargo: { lithium: 12 }, author: s.battery }));
    log('lithium', 12, true);
    await room(48);
    await both(async s => {
      const order = await send(s.engineer, { type: 'contract', supplier: s.electronics.id, good: 'controller', quantity: 10, price: 18, hours: 2 });
      const contract = order.contracts.at(-1)!.id;
      await send(s.electronics, world({ action: 'reserve-contract', contract }));
    });
    await ship(s => ({ from: factoryId(s.electronics.id), to: s.shop, cargo: { controller: 10 },
      author: s.electronics, contract: s.electronics.view.contracts.at(-1)!.id }));
    for (const s of sides) expect(s.engineer.view.contracts.at(-1)).toMatchObject({ accepted: 10 });
    await both(async s => {
      const paid = await read(s.electronics);
      expect(paid.contracts.at(-1)!.collateral).toBe(18);
      expect(paid.player.factory.credits).toBe(900 - 18 + 180);
      expect(s.stock().controller).toBe(10);
    });
    log('direct', { paid: 180, collateral: 18 }, true);
    await ship(s => ({ from: factoryId(s.mechanic.id), to: s.shop, cargo: { airframe: 10 }, author: s.mechanic }));
    await advance(Math.max(minute, 100));
    await ship(s => ({ from: factoryId(s.battery.id), to: s.shop, cargo: { battery: 10 }, author: s.battery }));
    await both(async s => {
      await edit(s.battery, { type: 'pause', paused: true });
      await edit(s.mechanic, { type: 'pause', paused: true });
      const a = s.engineer;
      for (let i = 0; i < 6; i++) {
        const v = await edit(a, { type: 'place', buildingType: 'generator', level: 5, x: (i % 3) * 3, z: 2 + Math.floor(i / 3), rotation: 0 });
        await send(a, world({ action: 'factory', building: v.player.factory.buildings.at(-1)!.id, equipment: 'passive', speed: 1 }));
      }
    });
    async function fund() {
      await both(async s => {
        if (s.engineer.view.player.factory.credits < 300) {
          await s.decide(world({ action: 'funding', quantity: 600 }), s.engineer);
          await read(s.engineer);
        }
      });
    }
    // Size each batch so the final product crosses the port on a server tick.
    // The operator only uses the same speed, cooling and wear controls as a player.
    async function produce(good: Good, count: number, recipe?: RecipeId) {
      const seconds = recipe ? RECIPES[recipe].seconds : EXTRACTOR_CYCLE_SECONDS;
      // Use the inspector's 0.1 steps. Leave a simulation step for export
      // without producing the next unit of an unbounded raw resource.
      let speed = 2;
      let duration = Math.ceil((seconds * count / speed + 0.15) / 2);
      while (duration * 2 * speed >= seconds * (count + 1)) {
        speed = Math.round(speed * 10 - 1) / 10;
        if (speed < 0.5) throw Error('Нет подходящей скорости для партии ' + good);
        duration = Math.ceil((seconds * count / speed + 0.15) / 2);
      }
      await room(duration + 6);
      await fund();
      const before = await both(async s => {
        const a = s.engineer;
        const x = recipe ? 4 : 0;
        let b = a.view.player.factory.buildings.find(b => b.level === 5 && b.x === x && b.z === 0);
        const wear = b && a.view.player.policy?.machinery[b.id]?.wear;
        if (b && wear && wear + duration * 0.11 >= 100) {
          await edit(a, { type: 'remove', id: b.id });
          b = undefined;
        }
        const config = recipe ? { recipe } : { resource: good as RawResource };
        if (!b) {
          const v = await edit(a, { type: 'place', buildingType: recipe ? 'processor' : 'extractor', ...config, level: 5, x, z: 0, rotation: 0 });
          b = v.player.factory.buildings.at(-1)!;
          await send(a, { type: 'port', building: b.id, enabled: true });
          if (recipe) await send(a, world({ action: 'import', building: b.id, enabled: true }));
        } else {
          await edit(a, { type: 'configure', id: b.id, ...config });
          await edit(a, { type: 'toggle', id: b.id, enabled: true });
        }
        await send(a, world({ action: 'factory', building: b.id, equipment: 'standard', speed }));
        return { s, id: b.id, stock: s.stock()[good] ?? 0 };
      });
      const began = minute;
      await advance(minute + duration);
      for (let extra = 0; extra < 6 && (west.stock()[good] ?? 0) < before[0]!.stock + count; extra++) {
        await advance(minute + 1);
      }
      for (const { s, id, stock } of before) {
        const a = s.engineer;
        const b = a.view.player.factory.buildings.find(b => b.id === id)!;
        const made = (s.stock()[good] ?? 0) - stock;
        if (made !== count) throw Error(JSON.stringify({ minute, good, recipe, made, count, b, stock: s.stock(),
          status: a.view.player.policy?.status, machine: a.view.player.policy?.machinery[id] }));
        await edit(a, { type: 'toggle', id, enabled: false });
        for (const item of b.buffer) await send(a, world({ action: 'extract-cargo', building: id, item, slot: 'input' }));
      }
      log('batch', { good, count, recipe, speed, duration: minute - began, remaining: west.stock() });
    }

    await produce('drone', 10, 'drone-field');
    await ship(s => ({ from: s.shop, to: s.hub, cargo: { drone: 10 }, author: s.engineer }));
    log('drones', 10, true);

    const pad = (s: Side, pos: Position) => operationWarehouse(s.faction, s.sector(pos).id);
    async function open(pos: Position) {
      await both(async s => {
        const sector = s.sector(pos);
        expect(sector.owner).toBe(s.faction);
        if (!s.engineer.view.warehouses.some(w => w.id === pad(s, pos))) {
          await s.decide(world({ action: 'fortify', sector: sector.id }));
          await read(s.engineer);
        }
      });
    }
    async function stage(from: Position, targets: Position[]) {
      await open(from);
      await ship(s => ({ from: s.hub, to: pad(s, from), author: s.mechanic, cargo: { drone: targets.length } }));
      for (const pos of targets) await both(s => s.decide(world({ action: 'deploy-units', from: pad(s, from),
        sector: s.sector(pos).id, quantity: 1 })));
    }
    await stage([-3, 0], [[-2, 0], [-3, 1], [-3, -1]]);
    await nextShift();
    await open([-2, 0]);
    await both(async s => {
      const settled = await read(s.electronics);
      expect(settled.contracts.at(-1)!.collateral).toBe(0);
      expect(settled.player.factory.credits).toBe(1080);
    });
    log('capture', sides.map(s => s.sector([-2, 0]).name), true);
    await both(s => edit(s.electronics, { type: 'pause', paused: true }));
    await stage([-2, 0], [[-1, 0], [-2, -1], [-2, 1]]);
    await stage([-3, 1], [[-3, 2]]);
    await nextShift();
    await stage([-2, -1], [[-1, -2]]);
    await nextShift();
    const fields: Partial<Record<Good, Position>> = {
      coal: [-3, -1], bauxite: [-2, 0], rare: [-1, -2], lithium: [-2, 1], crude: [-3, 1],
    };
    for (const pos of Object.values(fields)) await open(pos);
    async function mine(good: Good, quantity: number, atBattery = false) {
      const pos = fields[good]!;
      await room(60);
      for (const s of sides) {
        const sector = s.sector(pos);
        expect(sector.material).toBe(good);
        const quota = s.engineer.view.world!.operations.find(o => o.sector === sector.id && o.faction === s.faction)!;
        if (quota.strength < quantity) { await nextShift(); break; }
      }
      await both(async s => {
        await s.decide(world({ action: 'mine', sector: s.sector(pos).id, quantity }), s.battery);
        s.metrics.mines[good] = (s.metrics.mines[good] ?? 0) + quantity;
      });
      await ship(s => ({ from: pad(s, pos), to: atBattery ? factoryId(s.battery.id) : s.shop,
        cargo: { [good]: quantity }, author: atBattery ? s.battery : s.engineer }));
    }
    async function recharge() {
      await mine('lithium', 32, true);
      await both(s => edit(s.battery, { type: 'pause', paused: false }));
    }
    await recharge();
    log('mines', fields, true);

    const alternatives: Partial<Record<Good, RecipeId>> = { radio: 'radio-analog', server: 'server-modular', gears: 'gears-cast' };
    const external = ['controller', 'airframe', 'battery'];
    async function supply(good: Good, count: number, reserved: Inventory = {}) {
      // Both strategies run in lockstep. Only plan from a common stock
      // level after checking each account's own private server snapshot.
      expect(east.stock()[good]).toBe(west.stock()[good]);
      const need = count + (reserved[good] ?? 0) - (west.stock()[good] ?? 0);
      if (need <= 0) return;
      await fund();
      if (fields[good]) {
        const batch = Math.max(need, good === 'coal' || good === 'bauxite' ? 24 : 12);
        const hub = west.stock(west.hub)[good] ?? 0;
        if (hub > 0) {
          const quantity = Math.min(hub, batch);
          await ship(s => ({ from: s.hub, to: s.shop, cargo: { [good]: quantity }, author: s.engineer }));
          if (quantity >= need) return;
        }
        await mine(good, batch);
        return;
      }
      if (external.includes(good)) {
        const ally = (s: Side) => s.team[roles.indexOf(good as typeof roles[number])]!;
        if (good === 'battery') {
          const inventory = () => west.stock(factoryId(west.battery.id));
          while ((inventory().battery ?? 0) < need) {
            if (!(inventory().lithium ?? 0)) await recharge();
            else await both(s => edit(s.battery, { type: 'pause', paused: false }));
            await room(60);
            await advance(minute + 60);
          }
          await both(s => edit(s.battery, { type: 'pause', paused: true }));
        }
        const quantity = good === 'airframe' ? need : Math.min(Math.max(need, 14), west.stock(factoryId(ally(west).id))[good]!);
        await ship(s => ({ from: factoryId(ally(s).id), to: s.shop, cargo: { [good]: quantity }, author: ally(s) }));
        return;
      }
      if (['ore', 'resin', 'sand', 'copper'].includes(good)) return produce(good, need);
      const recipe = alternatives[good] ?? good as RecipeId;
      const inputs = recipeInputs(RECIPES[recipe]);
      // Keep every sibling's bill protected even when a nested recipe also
      // uses that ingredient (e.g. power cells in both satellite and relay).
      const held = { ...reserved };
      for (const [ingredient, quantity] of inputs) {
        const amount = quantity * need;
        await supply(ingredient, amount, held);
        held[ingredient] = (held[ingredient] ?? 0) + amount;
      }
      await produce(good, need, recipe);
    }

    async function deliver(materials: Inventory, dest: (s: Side) => string) {
      for (const [good, count] of items(materials)) {
        const batch = good === 'server' ? 5 : good === 'satellite' ? 6 : ['powercell', 'relay', 'navigation', 'hydraulics'].includes(good) ? 10 : 16;
        for (let left = count; left > 0; left -= batch) {
          const quantity = Math.min(left, batch);
          await supply(good, quantity);
          await ship(s => ({ from: s.shop, to: dest(s), cargo: { [good]: quantity }, author: s.engineer }));
        }
      }
    }
    async function research(technology: ResearchId) {
      if (west.engineer.view.world!.technologies.foundry.includes(technology)) return;
      const tech = getResearch(technology);
      for (const parent of tech.requires) await research(parent as ResearchId);
      await deliver(tech.inputs, s => s.hub);
      await room(30);
      const votes = await both(s => s.decide(world({ action: 'research', technology }), s.electronics));
      const completion = votes[0]!.world!.trials.find(t => t.technology === technology)!.completion;
      await advance(completion);
      for (const s of sides) expect(s.engineer.view.world!.technologies[s.faction]).toContain(technology);
      log('research', technology, true);
      if (technology === 'orbital-nav') alternatives.satellite = 'satellite-cubesat';
    }
    const center: Position = [0, 0];
    await room(70);
    const bridge: Position = [-1, 0];
    await open(bridge);
    await ship(s => ({ from: s.hub, to: pad(s, bridge), author: s.mechanic, cargo: { drone: 2 } }));
    const group = (f: Faction) => mode === f ? 2 : 1;
    await both(s => s.decide(world({ action: 'deploy-units', from: pad(s, bridge),
      sector: s.sector(center).id, quantity: group(s.faction) })));
    await advance(minute + 20);
    const units = west.engineer.view.world!.front!.sectors[west.sector(center).id]!.units;
    for (const f of FACTIONS) expect(units[f]).toBe(group(f));
    log('contested', units, true);
    try {
      await research('alloying');
      await research('machine-tools');
      await research(PROJECTS.elevator[1]);
      await both(async s => {
        const sector = s.engineer.view.warehouses.find(w => w.id === s.hub)!.sector;
        await s.decide(world({ action: 'project-site', project: 'elevator', sector }));
      });
      const site = (s: Side) => s.engineer.view.world!.projectSites![s.faction].elevator!.warehouse;
      await refresh();
      for (const [module, bill] of PROJECTS.elevator[2].entries()) {
        await deliver(bill, site);
        await both(async s => {
          const v = await s.decide(world({ action: 'project', project: 'elevator', module }), s.team[module]!);
          expect(v.warehouses.find(w => w.id === site(s))!.projectModules).toContain(module);
        });
        log('module', module, true);
      }

      for (const s of sides) await edit(s.engineer, { type: 'pause', paused: true });
      while (!west.engineer.view.ended) {
        await advance((Math.floor(minute / CYCLE_MINUTES) + 1) * CYCLE_MINUTES);
        log('cycle', west.sector(center));
      }
    } catch (error) {
      if (error !== deadline) throw error;
      expect(west.engineer.view.world!.technologies.foundry).toContain('grid');
      log('deadline', { previous: events.at(-1), stock: west.stock() }, true);
    }
    const result = west.engineer.view;
    expect(result.ended).toBe(true);
    const winner = mode === 'draw' || limited ? null : mode;
    expect(result.winner).toBe(winner);
    expect(west.sector(center).owner).toBe(winner);
    if (!winner) expect(result.minute).toBe(start.world!.duration);
    const report = result.world!.report!.factions;
    const balance = await both(async s => {
      const v = s.engineer.view;
      expect(v.winner).toBe(winner);
      expect(report[s.faction].modules).toBe(limited ? events.filter(row => row.event === 'module').length : 4);
      expect(v.world!.report!.factions).toEqual(report);
      expect(v.drones.reduce((n, d) => n + d.trips, 0)).toBe(s.metrics.arrivals);
      const lost = s.metrics.flights - s.metrics.arrivals;
      expect(lost).toBe(0);
      expect(v.contracts.every(c => c.accepted === c.quantity)).toBe(true);
      const credits = [];
      for (const a of s.team) credits.push((await read(a)).player.factory.credits);
      return { faction: s.faction, treasury: v.world!.treasury[s.faction], credits, ...s.metrics, lost,
        votes: s.metrics.decisions * 3, report: report[s.faction] };
    });
    if (!winner) expect(balance[0]).toEqual({ ...balance[1], faction: 'foundry' });
    log('end', { winner, balance, commands: { ...commands }, windows: windows.size }, true);
    if (minute % interval >= windowMinutes) minute += interval - minute % interval;
    const ballot = (await send(east.mechanic, world({ action: 'next', weeks: 2 }))).factionProposals!.at(-1)!;
    for (const account of [...west.team.slice(1), east.electronics]) {
      const pending = await vote(account, ballot.id);
      expect(pending.world!.season).toBe(1);
      expect(pending.ended).toBe(true);
    }
    const reset = await vote(east.battery, ballot.id);
    expect(reset.world!.season).toBe(2);
    expect(reset.world!.archive[0]).toMatchObject({ winner, duration: result.minute, report: { factions: report } });
    expect(reset.world!.technologies).toEqual(start.world!.technologies);
    expect(reset.contracts).toEqual([]);
    expect(reset.startedAt).toBeNull();
    const restarted = await send(host, { type: 'start' });
    expect(restarted.startedAt).toBe(epoch + minute * minuteMs);
    for (const s of sides) for (const a of s.team) {
      const v = await read(a);
      expect(v).toMatchObject({ ended: false, minute: 0, player: { produced: {}, starterBlueprint: 'incomplete' }, world: { season: 2 } });
      expect(v.world!.projectSites).toBeUndefined();
      expect(v.world!.archive[0]?.winner).toBe(winner);
      expect(v.factionProposals ?? []).toEqual([]);
      expect(v.contracts).toEqual([]);
      expect(v.drones.every(d => d.trips === 0 && !d.route)).toBe(true);
    }
    log('restart', { season: 2, approvals: [3, 3] }, true);
    minute++;
    expect((await read(host)).minute).toBe(1);
    const seconds = (performance.now() - started) / 1000;
    writeFileSync(join(output, mode + '.json'), JSON.stringify({ mode, interval, windowMinutes, seconds, events }, null, 2));

  } finally {
    clock.mockRestore();
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(directory, { recursive: true, force: true });
  }
}
