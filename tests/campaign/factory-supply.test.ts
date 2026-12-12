import { returnRows, returnPoint } from '../../src/campaign/return-summary';
import { describe, expect, it } from 'vitest';
import { advanceCampaign, applyCampaignCommand, campaignView, createCampaign, joinCampaign, warehouse } from '../../src/campaign/engine';
import { applyGovernedCampaignCommand } from '../../src/campaign/governance';
import { CampaignError } from '../../src/campaign/engine';
import { factoryFlow, flowAlert, lineStatus } from '../../src/campaign/factory-flow';
import { supplyOptions } from '../../src/campaign/factory-supply';
import { reserveCargo } from '../../src/campaign/reservations';
import { starterAssembly } from '../../src/campaign/factory';
import { FACTIONS, factoryId, hubId, warehouseLoad, type CampaignCommand, type Role } from '../../src/campaign/model';

function start() {
  const state = createCampaign();
  const player = (role: Role = 'battery') => state.players.find(member => member.id === 'foundry-' + role)!;
  const store = (role: Role = 'battery') => warehouse(state, factoryId(player(role).id));
  const act = (command: CampaignCommand) => applyCampaignCommand(state, player(), command, 1000 + state.minute);
  const advance = (minute: number) => advanceCampaign(state, 1000 + minute, 1);
  const view = () => campaignView(state, player(), 1);
  for (const faction of FACTIONS) {
    for (const [index, role] of (['airframe','battery','controller','airframe'] as const).entries()) {
      const id = faction + '-' + (index === 3 ? 'spare' : role);
      const member = joinCampaign(state, id, id, faction, role);
      member.lastActiveMinute = 0;
      applyCampaignCommand(state, member, { type: 'edit', revision: member.revision, command: starterAssembly(role) }, 1000);
      applyCampaignCommand(state, member, { type: 'port', building: member.factory.buildings.at(-1)!.id, enabled: true }, 1000);
    }
  }
  applyCampaignCommand(state, player('airframe'), { type: 'start' }, 1000);
  return { state, player, store, act, advance, view, hub: () => warehouse(state, hubId('foundry')) };
}

describe('factory supply', () => {
  it('measures a 4v4 launch with no resupply or visits', () => {
    const { state, advance, store, player, view } = start();
    const flow = () => factoryFlow(view())!;
    const startPoint=returnPoint(view());
    expect(flow().lines[0]!.limit).toMatchObject({ units: 5, product: 'battery' });
    expect(flow().lines[0]!.minutes).toBeUndefined();
    expect(lineStatus(flow().lines[0]!)).toMatch(/истории/);
    advance(10);
    expect(flow().lines[0]).toMatchObject({ stock: 5, minutes: 10, buffered: 1, limit: { units: 4 } });
    expect(flowAlert(flow())).toContain('исчерпания');
    for (const [minute, frames, batteries, controllers] of [
      [20, 4, 4, 4], [60, 20, 5, 19], [360, 135, 5, 135], [384, 144, 5, 144], [1440, 144, 5, 144], [1441, 144, 5, 144],
    ] as const) {
      advance(minute);
      const stocks = [warehouseLoad(store('airframe')), warehouseLoad(store()), warehouseLoad(store('controller'))];
      const seconds = Math.round(player().factory.simulationTimeSeconds);
      console.log(JSON.stringify({ minute, frames: stocks[0], batteries: stocks[1], controllers: stocks[2],
        lithium: store().stock.lithium, simulatedSeconds: seconds }));
      expect(stocks).toEqual([frames, batteries, controllers]);
      expect(store().stock.lithium).toBe(0);
      expect(seconds).toBe(2 * Math.min(minute, 1440));
      const rows=returnRows(view(),startPoint).map(item=>item.label);
      if (minute>=360) {
        expect(rows.join(' ')).toContain('Выпуск '+batteries);
        expect(rows.join(' ')).toContain('Не хватает сырья');
      }
      expect(rows.some(label=>label.includes('Предел автономности'))).toBe(minute>1440);
      if (minute===1441) expect(player().offline).toEqual({through:1441,skipped:1});
      if (minute === 20) expect(flow().lines[0]!).toMatchObject({ buffered: 1, limit: { units: 1 } });
      if (minute === 360) {
        const beforeFull = factoryFlow(campaignView(state, player('airframe'), 1))!;
        expect(beforeFull.fill).toBeGreaterThan(0);
        expect(beforeFull.fill).toBeLessThan(30);
      }
      if (minute === 384) {
        const full = campaignView(state, player('controller'), 1);
        expect(factoryFlow(full)?.fill).toBe(0);
        expect(supplyOptions(full, factoryFlow(full)!)).toContainEqual(expect.objectContaining({ kind: 'export', good: 'controller', amount: 32 }));
      }
    }
    expect(lineStatus(flow().lines[0]!)).toMatch(/24 ч/);
    player().lastActiveMinute = state.minute;
    advance(1442);
    expect(player().factory.simulationTimeSeconds).toBeCloseTo(2882);
    expect(flow().history).toBe(1);
    expect(state.players).toHaveLength(8);
  }, 45000);

  it('resumes with 12 units after a real hub flight approved by three out of four', () => {
    const { player, advance, store, state, view, hub } = start();
    advance(60);
    const flow = () => factoryFlow(view())!;
    const beforeDelivery=returnPoint(view());
    expect(player().produced.battery).toBe(5);
    const offer = supplyOptions(view(), flow()).find(item => item.kind === 'freight')!;
    expect(offer).toMatchObject({ id: hub().id, available: 12, amount: 12, route: { from: hub().id, to: store().id, cargo: { lithium: 12 } } });
    const submit = (role: Role, command: CampaignCommand) => applyGovernedCampaignCommand(state, player(role), command,
      1000 + state.minute, applyCampaignCommand, CampaignError);
    const before = player().factory.credits;
    submit('battery', offer.route!);
    const vote = { type: 'vote', proposal: state.factionProposals![0]!.id, approve: true } as const;
    submit('airframe', vote);
    expect(hub().stock.lithium).toBe(12);
    expect(flow().lines[0]?.inbound).toBe(0);
    submit('controller', vote);
    expect(flow().loads[0]).toMatchObject({ stage: 'Загружено', cargo: { lithium: 12 } });
    expect(flow().lines[0]).toMatchObject({ inbound: 12, stock: 0 });
    expect(player().factory.credits).toBe(before - offer.fee!);
    advance(60 + offer.minutes!);
    expect(flow().loads).toEqual([]);
    expect(store().stock.lithium).toBe(12);
    expect(player().policy?.receipts?.[0]?.cargo).toEqual({ lithium: 12 });
    advance(120);
    expect(player().produced.battery).toBe(11);
    expect(returnRows(view(),beforeDelivery).find(row=>row.label.startsWith('Разгружено'))?.label).toContain('× 12');
    expect(store().stock.lithium).toBe(0);
    expect(hub().stock.lithium ?? 0).toBe(0);
    expect(view().supplyNeeds).toContainEqual({ good: 'lithium', quantity: 1 });
    expect(campaignView(state, player('airframe'), 1).supplyNeeds).toEqual(view().supplyNeeds);
    expect(campaignView(state, state.players[4]!, 1).supplyNeeds).toEqual([]);
    expect(supplyOptions(view(), flow())).toEqual([]);
  });

  it('uses only free inventory, respects private stock and never offers external purchases', () => {
    const { state, player, act, hub, store, view } = start();
    reserveCargo(store(), 'partial', { lithium: 4 });
    reserveCargo(hub(), 'another', { lithium: 9 });
    store('airframe').stock.lithium = 5;
    warehouse(state, hubId('relay')).stock.lithium = 90;
    state.world!.orders.push({ id: 'foreign', faction: 'relay', member: 'relay-battery', side: 'ask', good: 'lithium', amount: 50, price: 1 },
      { id: 'ally', faction: 'foundry', member: player('controller').id, side: 'ask', good: 'lithium', price: 3, amount: 9 });
    const flow = factoryFlow(view())!;
    expect(flow).toMatchObject({ room: 134, lines: [{ stock: 6, reserved: 4, limit: { units: 3 } }] });
    const offers = supplyOptions(view(), flow);
    expect(offers.map(item => [item.kind, item.amount])).toEqual([['freight', 3], ['direct', 5], ['market', 9]]);
    expect(offers[1]!.route).toBeUndefined();
    expect(() => act({ type: 'lithium', quantity: 3 })).toThrow(/отключена/);
    expect(() => act({ type: 'contract', supplier: 'relay-battery', good: 'lithium', price: 1, quantity: 4, hours: 2 })).toThrow(/фракции/);
  });

  it('tracks a reserved direct order, pickup, loading and receipt without counting twice', () => {
    const { state, player, act, advance, store, view } = start();
    const supplier = player('controller');
    store('controller').stock.lithium = 8;
    act({ type: 'contract', supplier: supplier.id, good: 'lithium', quantity: 4, price: 2, hours: 6 });
    const flow = () => factoryFlow(view())!;
    const contract = state.contracts[0]!.id;
    const drone = state.drones[0]!;
    expect(flow().lines[0]?.inbound).toBe(0);
    applyCampaignCommand(state, supplier, { type: 'world', command: { action: 'reserve-contract', contract } }, 1000);
    expect(flow().loads[0]).toMatchObject({ id: contract, stage: 'Зарезервировано' });
    applyCampaignCommand(state, supplier, { type: 'route', from: store('controller').id, to: store().id,
      drone: drone.id, contract, cargo: { lithium: 2 }, repeat: false, batteryBelow: null }, 1000);
    expect(flow().loads).toHaveLength(2);
    expect(flow().lines[0]?.inbound).toBe(4);
    advance(drone.pickupAt!);
    expect(flow().loads[0]?.stage).toBe('Загружено');
    expect(flow().lines[0]?.inbound).toBe(4);
    advance(drone.until);
    expect(player().policy?.receipts?.[0]?.cargo).toEqual({ lithium: 2 });
    expect(flow().lines[0]?.inbound).toBe(2);
  });

  it('offers real demand and only the missing project materials on a full warehouse', () => {
    const { state, player, act, store, view } = start();
    const world = state.world!;
    const sector = world.sectors.find(entry => entry.owner === 'foundry' && entry.kind !== 'base')!;
    world.technologies.foundry.push('mobile-plants');
    act({ type: 'world', command: { action: 'project-site', project: 'mobile', sector: sector.id } });
    const site = state.warehouses.find(entry => entry.project === 'mobile')!;
    site.stock.controller = 5;
    store().stock = { controller: store().capacity };
    world.orders.push({ id: 'bid', member: player('controller').id, faction: 'foundry', side: 'bid',
      good: 'controller', amount: 3, price: 7 });
    const options = () => supplyOptions(view(), factoryFlow(view())!);
    expect(options()).toContainEqual(expect.objectContaining({ kind: 'sell', amount: 3, price: 7 }));
    expect(options().find(item => item.kind === 'project')).toMatchObject({
      amount: 7, route: { from: store().id, to: site.id, cargo: { controller: 7 } },
    });
    site.projectModules = [1];
    site.stock = {};
    world.orders = [];
    expect(options().map(item => item.kind)).toEqual(['export']);
  });

  it('uses the installed recipe, rejects stale rates and distinguishes stopped equipment', () => {
    const { player, act, advance, view } = start();
    advance(10);
    const flow = () => factoryFlow(view())!;
    const machine = flow().lines[0]!.machine;
    player().policy!.flow!.forEach(sample => { sample.taken = sample.minute < 5 ? { lithium: 1 } : {}; });
    expect(flow().lines[0]?.minutes).toBeUndefined();
    expect(flow().lines[0]?.uncertain).toMatch(/нестабилен/);
    act({ type: 'edit', revision: player().revision, command: { type: 'toggle', id: machine.id, enabled: false } });
    expect(flow().lines[0]?.stopped).toMatch(/выключена/);
    expect(supplyOptions(view(), flow())).toHaveLength(0);
    const current = player().factory.buildings.find(item => item.id === machine.id)!;
    current.enabled = true;
    current.recipe = 'battery-rebuilt';
    expect(flow().lines).toHaveLength(0);
    act({ type: 'world', command: { action: 'import', building: current.id, enabled: true } });
    expect(flow().lines.map(line => line.good).sort()).toEqual(['powercell','wire']);
    expect(flow().history).toBe(0);
    player().policy!.machinery[machine.id]!.wear = 100;
    expect(flow().lines[0]?.stopped).toMatch(/ремонт/);
  });
});
