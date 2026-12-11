import { describe, expect, it } from 'vitest';
import { advanceCampaign, applyCampaignCommand, campaignView, createCampaign, joinCampaign, warehouse } from '../../src/campaign/engine';
import { EQUIPMENT, MATERIALS, PROJECTS, RESEARCH, TRANSPORT, neighbors } from '../../src/campaign/content';
import { CYCLE_MINUTES, factoryId, hubId, operationWarehouse, type CampaignCommand, type Player } from '../../src/campaign/model';
import { RECIPES } from '../../src/core/recipes';
import { factoryPolicy } from '../../src/campaign/world-model';
import { flightEndpoints } from '../../src/campaign/flight';
import { parseCampaignCommand } from '../../server/campaign-validation';

function setup() {
  const state = createCampaign();
  const host = joinCampaign(state, 'host', 'Механик', 'foundry', 'airframe', 'complete');
  const vendor = joinCampaign(state, 'vendor', 'Электронщик', 'foundry', 'controller', 'complete');
  const rival = joinCampaign(state, 'rival', 'Соперник', 'relay', 'battery', 'complete');
  const start = Date.UTC(2026, 11, 10);
  const act = (player: Player, command: CampaignCommand) => applyCampaignCommand(state, player, command, start + state.minute * 1000);
  act(host, { type: 'start' });
  const advance = (minute: number) => advanceCampaign(state, start + minute * 1000, 1000);
  return { state, world: state.world!, host, vendor, rival, act, advance };
}

describe('industrial campaign', () => {
  it('ships the industrial catalog and gives every industrial recipe a defined technology', () => {
    expect(MATERIALS).toHaveLength(50);
    expect(Object.keys(RECIPES).length).toBeGreaterThanOrEqual(80);
    expect(Object.keys(EQUIPMENT)).toHaveLength(29);
    expect(Object.keys(RESEARCH)).toHaveLength(34);
    expect(Object.keys(TRANSPORT)).toHaveLength(11);
    expect(Object.keys(PROJECTS)).toHaveLength(6);
    for (const recipe of Object.values(RECIPES)) {
      if (recipe.research) expect(Object.hasOwn(RESEARCH, recipe.research)).toBe(true);
    }
    const { world } = setup();
    expect(world.sectors).toHaveLength(61);
    expect(world.duration).toBe(21 * 24 * 60);
  });

  it('keeps orders in escrow, settles the shipment asynchronously and delivers backhaul', () => {
    const { state, world, host, vendor, act, advance } = setup();
    const vendorStore = warehouse(state, factoryId(vendor.id));
    vendorStore.stock.steel = 8;
    act(vendor, { type: 'world', command: { action: 'order', side: 'ask', good: 'steel', quantity: 8, price: 10 } });
    act(host, { type: 'world', command: { action: 'order', side: 'bid', good: 'steel', quantity: 6, price: 12 } });
    expect(vendorStore.stock.steel).toBe(0);
    expect(host.factory.credits).toBe(840);
    expect(vendor.factory.credits).toBe(960);
    expect(world.orders[0]?.amount).toBe(2);

    const hub = warehouse(state, hubId('foundry'));
    expect(hub.stock.steel).toBeUndefined();
    advance(20);
    const drone = state.drones[0]!;
    expect(hub.stock.steel).toBe(6);
    act(vendor, { type: 'route', drone: drone.id, from: hub.id, to: vendorStore.id, cargo: { steel: 6 },
      repeat: false, batteryBelow: null, contract: null, backhaul: { controller: 2 } });
    expect(drone.until - state.minute).toBe(12);
    expect(flightEndpoints(drone, state.minute + 6)).toEqual({ from: hub.id, to: vendorStore.id, progress: .5 });
    advance(drone.until);
    expect(vendorStore.stock.steel).toBe(6);
    expect(drone.cargo.controller).toBe(2);
    advance(drone.until);
    expect(hub.stock.controller).toBe(2);
    expect(world.trades[0]).toMatchObject({ good: 'steel', amount: 6, price: 10 });
  });

  it('gates recipes on shared trials and enforces physical equipment footprints', () => {
    const { state, world, host, vendor, act, advance } = setup();
    const hub = warehouse(state, hubId('foundry'));
    hub.stock.steel = 8;
    hub.stock.battery = 6;
    const machinery = (id: string) => host.factory.buildings.find(building => building.id === id);
    const place = (x: number, z: number, recipe: 'steel-electric' | 'plate') => act(host, { type: 'edit', revision: host.revision,
      command: { type: 'place', buildingType: 'processor', recipe, level: 4, x, z, rotation: 0 } });
    expect(() => place(0, 0, 'steel-electric')).toThrow(/не исследован/);
    act(vendor, { type: 'world', command: { action: 'research', technology: 'grid' } });
    expect(hub.stock.steel).toBe(0);
    advance(30);
    expect(world.technologies.foundry).toContain('grid');
    place(0, 0, 'steel-electric');
    const station = host.factory.buildings.at(-1)!;
    act(host, { type: 'world', command: { action: 'factory', building: station.id, equipment: 'arc', speed: 1.5 } });
    expect(() => place(1, 0, 'plate')).toThrow(/пересекает/);
    expect(machinery(station.id)?.recipe).toBe('steel-electric');

    expect(factoryPolicy(host).machinery[station.id]).toMatchObject({ equipment: 'arc', speed: 1.5 });
    act(host, { type: 'world', command: { action: 'import', building: station.id, enabled: true } });
    expect(factoryPolicy(host).imports).toContain(station.id);
  });

  it('requires a full uncontested cycle and carries the standings into the next season', () => {
    const { state, world, host, act, advance } = setup();
    for (const player of state.players) player.factory.isPaused = true;
    const source = warehouse(state, hubId(host.faction));
    const neighbor = world.sectors.find(sector => sector.owner === null && neighbors(world.sectors[source.sector]!, sector) === 1)!;
    act(host, { type: 'world', command: { action: 'operation', sector: neighbor.id } });
    const store = warehouse(state, operationWarehouse('foundry', neighbor.id));
    store.stock = { steel: 20, battery: 20 };
    source.stock.drone = 1;
    act(host, { type: 'world', command: { action: 'deploy-units', from: source.id, sector: neighbor.id, quantity: 1 } });
    advance(CYCLE_MINUTES);
    expect(store.stock).toEqual({ steel: 20, battery: 20 });
    expect(neighbor.owner).toBeNull();
    expect(world.front?.sectors[neighbor.id]?.units.foundry).toBe(1);
    advance(2 * CYCLE_MINUTES);
    expect(neighbor.owner).toBe('foundry');
    expect(neighbor.held).toBe(1);
    const otherSites = world.sectors.filter(sector => sector.kind === 'strategic' && sector.id !== neighbor.id).slice(0, 3);
    for (const sector of otherSites) {
      sector.owner = 'foundry';
    }
    world.projects.foundry.elevator = [0, 1, 2, 3];
    advance(4 * CYCLE_MINUTES);
    expect(state.winner).toBe('foundry');
    act(host, { type: 'world', command: { action: 'next', weeks: 4 } });
    expect(state.world?.season).toBe(2);
    expect(state.world?.duration).toBe(28 * 24 * 60);
    expect(state.world?.archive[0]?.winner).toBe('foundry');
    expect(state.world?.archive[0]?.report?.personal[host.id]).toBeDefined();
    expect(state.players[0]?.id).toBe(host.id);
    expect(state.players[0]?.faction).toBe('foundry');
    expect(state.startedAt).toBeNull();
  });

  it('uses a completed mobile complex to run a regional line from delivered inputs', () => {
    const { state, world, host, act, advance } = setup();
    const site = world.sectors.find(sector => sector.owner === 'foundry' && sector.kind !== 'base')!;
    act(host, { type: 'world', command: { action: 'fortify', sector: site.id } });
    const store = warehouse(state, operationWarehouse('foundry', site.id));
    store.stock = { steel: 8, controller: 2, powercell: 2, plate: 2, coal: 2 };
    expect(() => act(host, { type: 'world', command: { action: 'regional-line', sector: site.id, recipe: 'steel' } })).toThrow(/комплекс/);
    world.projects.foundry.mobile = [0, 1, 2];
    act(host, { type: 'world', command: { action: 'regional-line', sector: site.id, recipe: 'steel' } });
    advance(16);
    expect(store.stock.steel).toBe(2);
    expect(store.stock.coal).toBe(0);
    site.owner = 'relay';
    store.stock.coal = 1;
    store.stock.plate = 1;
    advance(24);
    expect(store.stock.steel).toBe(2);
  });

  it('wipes seasonal assets, restores starter supplies and allows a new faction before launch', () => {
    const { state, host, rival, act } = setup();
    expect(() => act(rival, { type: 'world', command: { action: 'switch-faction', faction: 'foundry' } })).toThrow(/лобби/);
    const original = warehouse(state, factoryId(rival.id));
    original.capacity += 128;
    original.stock.lithium = 1;
    original.reservations = { 'Старый рейс': { battery: 10 } };
    rival.factory.buildings = [];
    rival.factory.credits = 777;
    state.world!.achievements[rival.id] = ['Энергетик сезона'];
    state.ended = true;
    act(host, { type: 'world', command: { action: 'next', weeks: 2 } });
    expect(warehouse(state, factoryId(rival.id))).toMatchObject({ capacity: 144, stock: { lithium: 10 } });
    expect(warehouse(state, factoryId(rival.id)).reservations).toBeUndefined();
    expect(warehouse(state, hubId('relay')).stock).toMatchObject({ lithium: 12, coal: 24 });
    expect(rival.factory.credits).toBe(900);
    expect(rival.factory.buildings.length).toBeGreaterThan(0);
    act(rival, { type: 'world', command: { action: 'switch-faction', faction: 'foundry' } });
    expect(rival.faction).toBe('foundry');
    expect(warehouse(state, factoryId(rival.id)).faction).toBe('foundry');
    expect(state.world?.achievements[rival.id]).toEqual(['Энергетик сезона']);
  });

  it('releases pending direct orders at the season deadline even when their due date is later', () => {
    const { state, world, host, vendor, act, advance } = setup();
    world.duration = 20;
    const store = warehouse(state, factoryId(vendor.id));
    store.stock.steel = 3;
    act(host, { type: 'contract', supplier: vendor.id, good: 'steel', quantity: 3, price: 10, hours: 2 });
    const contract = state.contracts[0]!;
    act(vendor, { type: 'world', command: { action: 'reserve-contract', contract: contract.id } });
    expect(store.reservations?.[contract.id]?.steel).toBe(3);
    advance(20);
    expect(state.ended).toBe(true);
    expect(contract.deadline).toBe(state.minute);
    expect(host.factory.credits).toBe(900);
    expect(store.stock.steel).toBe(3);
    expect(store.reservations?.[contract.id]).toBeUndefined();
  });

  it('reserves and settles a futures delivery with collateral', () => {
    const { state, host, vendor, act, advance } = setup();
    act(host, { type: 'contract', good: 'controller', quantity: 3, price: 10, hours: 1 });
    const contract = state.contracts[0]!;
    act(vendor, { type: 'world', command: { action: 'reserve-contract', contract: contract.id } });
    expect(vendor.factory.credits).toBe(897);
    advance(30);
    const drone = state.drones[0]!;
    act(vendor, { type: 'route', drone: drone.id, from: factoryId(vendor.id), to: hubId(vendor.faction),
      cargo: { controller: 3 }, contract: contract.id, repeat: false, batteryBelow: null });
    advance(60);
    expect(contract.accepted).toBe(3);
    expect(contract.collateral).toBe(0);
    expect(vendor.factory.credits).toBe(926);
  });

  it('mirrors strategic distances and checks deposits before insuring a contract', () => {
    const { state, world, host, vendor, act, advance } = setup();
    const distances = (faction: 'foundry' | 'relay') => {
      const capital = world.sectors.find(site => site.kind === 'base' && site.owner === faction)!;
      return world.sectors.filter(site => site.kind === 'strategic' || !site.q && !site.r).map(site => neighbors(capital, site)).sort();
    };
    expect(distances('foundry')).toEqual(distances('relay'));
    act(host, { type: 'contract', good: 'controller', quantity: 10, price: 10, hours: 1 });
    const contract = state.contracts[0]!;
    const insure = () => act(host, { type: 'world', command: { action: 'insurance', contract: contract.id } });
    expect(insure).toThrow(/залогом/);
    act(vendor, { type: 'world', command: { action: 'reserve-contract', contract: contract.id } });
    insure();
    advance(60);
    expect(host.factory.credits + vendor.factory.credits).toBeLessThan(1800);
    expect(world.policies).toHaveLength(0);
  });

  it('reports the missing stock and keeps an assigned vehicle reserved', () => {
    const { state, host, vendor, act } = setup();
    const drone = state.drones[0]!;
    const from = warehouse(state, factoryId(host.id));
    const to = warehouse(state, hubId(host.faction));
    const route = { type: 'route', drone: drone.id, from: from.id, to: to.id, cargo: { airframe: 4 },
      repeat: false, batteryBelow: null, contract: null } as const;
    act(host, route);
    expect(drone.phase).toBe('idle');
    expect(campaignView(state, host, 1000).drones[0]?.waitingFor).toMatch(/Силовая рама: 0 из 4/);
    expect(() => act(vendor, route)).toThrow(/уже есть назначенный маршрут/);
    expect(drone.route?.operator).toBe(host.id);
  });

  it('rejects removed programming commands and invalid commands', () => {
    expect(() => parseCampaignCommand({ type: 'world', command: { action: 'automation', source: '' } })).toThrow();
    expect(() => parseCampaignCommand({ type: 'world', command: { action: 'publish-script', name: 'x', price: 2 } })).toThrow();
    expect(() => parseCampaignCommand({ type: 'world', command: { action: 'research', technology: '__proto__' } })).toThrow();
    expect(() => parseCampaignCommand({ type: 'world', command: { action: 'next', weeks: 52 } })).toThrow();
  });
});
