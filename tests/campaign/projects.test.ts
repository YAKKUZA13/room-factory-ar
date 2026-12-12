import { describe, expect, it } from 'vitest';
import { transferCapturedSites } from '../../src/campaign/capture';
import { PROJECTS } from '../../src/campaign/content';
import { advanceCampaign, applyCampaignCommand, CampaignError, createCampaign, joinCampaign, warehouse } from '../../src/campaign/engine';
import { applyGovernedCampaignCommand } from '../../src/campaign/governance';
import { factoryId, hubId, type CampaignCommand, type Inventory } from '../../src/campaign/model';
import { hasProject, installedProjectModules, projectWarehouse } from '../../src/campaign/projects';
import { estimateTrip } from '../../src/campaign/transport';
import { TERRITORY_INCOME } from '../../src/campaign/strategy';
import type { WorldCommand } from '../../src/campaign/world-model';

function prepare() {
  const state = createCampaign();
  for (const [id, faction] of [['buyer', 'foundry'], ['supplier', 'foundry'], ['rival', 'relay']] as const) {
    joinCampaign(state, id, id, faction, 'battery');
  }
  const start = 80_000;
  const now = () => start + state.minute * 1000;
  const player = (id: string) => state.players.find(member => member.id === id)!;
  const apply = (id: string, command: CampaignCommand) =>
    applyGovernedCampaignCommand(state, player(id), command, now(), applyCampaignCommand, CampaignError);
  const buyerAction = (command: WorldCommand) => apply('buyer', { type: 'world', command });
  const approve = () => apply('supplier', { type: 'vote', proposal: state.factionProposals!.at(-1)!.id, approve: true });
  const advance = (minute: number) => advanceCampaign(state, start + minute * 1000, 1000);
  apply('buyer', { type: 'start' });
  state.players.forEach(member => { member.factory.isPaused = true; });
  const world = state.world!;
  const sector = world.sectors.find(entry => entry.owner === 'foundry' && entry.kind !== 'base')!;
  const site = () => projectWarehouse(state, 'foundry', 'mobile');
  const open = () => {
    buyerAction({ action: 'project-site', project: 'mobile', sector: sector.id });
    approve();
    return site()!;
  };
  const supplierStock = () => warehouse(state, factoryId('supplier'));
  const route = (target: string, cargo: Inventory, contract: string | null = null) => {
    const drone = state.drones.find(asset => asset.faction === 'foundry' && asset.phase === 'idle')!;
    const from = supplierStock().id;
    apply('supplier', { type: 'route', drone: drone.id, from, to: target, cargo, repeat: false, batteryBelow: null, contract });
    apply('buyer', { type: 'vote', proposal: state.factionProposals!.at(-1)!.id, approve: true });
    return state.drones.find(asset => asset.id === drone.id)!;
  };
  return { state, player, sector, apply, buyerAction, approve, advance, site, open, supplierStock, route };
}

describe('shared construction sites', () => {
  it('votes on a controlled site and assembles a module only after materials arrive by freight', () => {
    const { state, player, sector, buyerAction, approve, advance, site, supplierStock, route } = prepare();
    const siteCommand = { action: 'project-site', project: 'mobile', sector: sector.id } as const;
    expect(() => buyerAction(siteCommand)).toThrow('Откройте технологию');
    state.world!.technologies.foundry.push('mobile-plants');
    const rivalSector = state.world!.sectors.find(entry => entry.owner === 'relay')!;
    expect(() => buyerAction({ ...siteCommand, sector: rivalSector.id })).toThrow('подконтрольном секторе');
    buyerAction(siteCommand);
    expect(state.factionProposals!.at(-1)!.status).toBe('pending');
    expect(site()).toBeUndefined();
    approve();
    expect(site()).toMatchObject({ faction: 'foundry', sector: sector.id, stock: {} });

    const materials = PROJECTS.mobile[2][1];
    warehouse(state, hubId('foundry')).stock = { ...materials };
    supplierStock().stock = { ...materials };
    const install = { action: 'project', project: 'mobile', module: 1 } as const;
    expect(() => buyerAction(install)).toThrow('Доставьте материалы');
    const vehicle = route(site()!.id, materials);
    expect(vehicle.phase).toBe('pickup');
    expect(supplierStock().reservations?.[vehicle.id]).toEqual(materials);
    advance(vehicle.pickupAt!);
    expect(vehicle.cargo).toEqual(materials);
    expect(site()!.stock).toEqual({});
    advance(vehicle.until);
    expect(site()!.stock).toEqual(materials);

    buyerAction(install);
    expect(installedProjectModules(state, 'foundry', 'mobile')).toEqual([]);
    expect(site()!.stock).toEqual(materials);
    approve();
    expect(installedProjectModules(state, 'foundry', 'mobile')).toEqual([1]);
    expect(site()!.stock).toEqual({ relay: 0, controller: 0 });
    expect(warehouse(state, hubId('foundry')).stock).toEqual(materials);
    expect(player('buyer').contribution?.total.modules).toBe(1);
    expect(player('buyer').contribution?.recent).toMatchObject([{kind:'module',project:'mobile',module:1}]);
    expect(player('supplier').contribution?.recent).toMatchObject([{kind:'delivery',project:'mobile',units:20}]);
    expect(() => buyerAction(install)).toThrow('не установленный модуль');
  });

  it('escrows project orders, reserves the supplier stock and charges their requester for freight', () => {
    const { state, player, apply, buyerAction, approve, advance, open, supplierStock, route } = prepare();
    state.world!.technologies.foundry.push('mobile-plants');
    const destination = open();
    const order = { action: 'project-contract', project: 'mobile', good: 'controller', quantity: 12, price: 5, hours: 2, factionFunds: true } as const;
    expect(() => buyerAction({ ...order, good: 'lithium' })).toThrow('незавершённого модуля');
    const treasury = state.world!.treasury.foundry;
    const requesterCredits = player('buyer').factory.credits;
    buyerAction(order);
    expect(state.contracts).toEqual([]);
    expect(state.world!.treasury.foundry).toBe(treasury);
    approve();
    const contract = state.contracts[0]!;
    expect(contract).toMatchObject({ buyer: 'buyer', project: 'mobile', to: destination.id, factionFunds: true });
    expect(state.world!.treasury.foundry).toBe(treasury - 60);
    expect(player('buyer').factory.credits).toBe(requesterCredits);

    const accept = { type: 'world', command: { action: 'reserve-contract', contract: contract.id } } as const;
    expect(() => apply('rival', accept)).toThrow('обязательство');
    expect(() => apply('supplier', accept)).toThrow('вся партия');
    supplierStock().stock = { controller: 12 };
    apply('supplier', accept);
    expect(supplierStock().reservations?.[contract.id]).toEqual({ controller: 12 });
    player('supplier').factory.credits = 0;
    const vehicle = route(destination.id, { controller: 12 }, contract.id);
    const active = state.contracts.find(entry => entry.id === contract.id)!;
    const fee = estimateTrip(state, vehicle, supplierStock(), destination).fee;
    expect(fee).toBeGreaterThan(0);
    expect(player('buyer').factory.credits).toBe(requesterCredits - fee);
    expect(player('supplier').factory.credits).toBe(0);
    advance(vehicle.pickupAt!);
    expect(active.accepted).toBe(0);
    advance(vehicle.until);
    expect(active.accepted).toBe(12);
    expect(player('supplier').factory.credits).toBe(60);
    expect(warehouse(state, destination.id).stock.controller).toBe(12);
    expect(installedProjectModules(state, 'foundry', 'mobile')).toEqual([]);
  });

  it('settles an approved public order exactly once when a real cycle transfers the site', () => {
    const { state, sector, buyerAction, approve, advance, open, site } = prepare();
    const world = state.world!;
    world.technologies.foundry.push('mobile-plants');
    const id = open().id;
    const treasury = state.world!.treasury.foundry;
    buyerAction({action:'project-contract',project:'mobile',good:'steel',quantity:19,price:12,hours:24,factionFunds:true});
    expect(state.contracts).toHaveLength(0);
    approve();
    expect(state.world!.treasury.foundry).toBe(treasury-228);
    const store = warehouse(state,id);
    store.stock = {steel:3};
    store.projectModules = [2];
    state.world!.sectors.find(s=>s.q===-2 && s.r===0)!.owner='relay';
    state.world!.front={sectors:{[sector.id]:{units:{relay:1},claim:{faction:'relay',since:0}}},marches:[]};
    state.minute=359;
    advance(360);
    expect(site()).toBeUndefined();
    expect(warehouse(state,id)).toMatchObject({faction:'relay',stock:{steel:3},projectModules:[2]});
    expect(state.contracts[0]!.deadline).toBe(360);
    const after = treasury + TERRITORY_INCOME * state.world!.sectors.filter(s=>s.owner==='foundry').length;
    expect(state.world!.treasury.foundry).toBe(after);
    advance(361);
    expect(state.world!.treasury.foundry).toBe(after);
  });

  it('returns reserved freight when control is lost and leaves installed modules at the captured site', () => {
    const { state, player, sector, apply, buyerAction, approve, advance, site, open, supplierStock } = prepare();
    state.world!.technologies.foundry.push('mobile-plants');
    const warehouseId = open().id;
    warehouse(state, warehouseId).projectModules = [0];
    warehouse(state, warehouseId).stock = { relay: 6 };
    buyerAction({ action: 'project-contract', project: 'mobile', good: 'controller', quantity: 12, price: 5, hours: 2, factionFunds: false });
    const contract = state.contracts[0]!;
    supplierStock().stock = { controller: 12 };
    apply('supplier', { type: 'world', command: { action: 'reserve-contract', contract: contract.id } });
    state.world!.sectors[sector.id]!.owner = 'relay';
    warehouse(state, warehouseId).faction = 'relay';
    expect(site()).toBeUndefined();
    expect(() => buyerAction({ action: 'project', project: 'mobile', module: 1 })).toThrow('действующей стройплощадке');
    advance(1);
    expect(contract.deadline).toBe(1);
    expect(contract.collateral).toBe(0);
    expect(supplierStock().stock.controller).toBe(12);
    expect(supplierStock().reservations?.[contract.id]).toBeUndefined();
    expect(player('buyer').factory.credits).toBe(900);
    expect(player('supplier').factory.credits).toBe(900);

    const home = state.world!.sectors.find(entry => entry.owner === 'foundry' && entry.kind === 'base')!;
    buyerAction({ action: 'project-site', project: 'mobile', sector: home.id });
    approve();
    expect(site()!.id).not.toBe(warehouseId);
    expect(site()!.stock).toEqual({});
    expect(warehouse(state, warehouseId)).toMatchObject({ faction: 'relay', stock: { relay: 6 }, projectModules: [0] });
    expect(installedProjectModules(state, 'foundry', 'mobile')).toEqual([]);

    state.world!.technologies.foundry.push('rail');
    state.world!.projects.foundry.rail = [0, 1, 2];
    expect(hasProject(state, 'foundry', 'rail')).toBe(true);
    expect(() => buyerAction({ action: 'project-site', project: 'rail', sector: home.id })).toThrow('уже завершён');
  });

  it('changes the actual logistics bonus after capture and lets the new owner adopt its physical modules', () => {
    const { state, apply, buyerAction, approve, supplierStock } = prepare();
    const world = state.world!;
    const sector = world.sectors.find(entry => entry.q === -2 && entry.r === 0)!;
    sector.owner = 'foundry';
    world.technologies.foundry.push('stratosphere');
    buyerAction({ action: 'project-site', project: 'hub', sector: sector.id });
    approve();
    const hub = projectWarehouse(state, 'foundry', 'hub')!;
    hub.projectModules = [0, 1, 2];
    const loadedTrip = () => estimateTrip(state, state.drones.find(drone => drone.faction === 'foundry')!, supplierStock(), hub).loaded.minutes;
    const fast = loadedTrip();
    expect(hasProject(state, 'foundry', 'hub')).toBe(true);

    state.world!.sectors[sector.id]!.owner = 'relay';
    transferCapturedSites(state, sector.id, 'relay');
    expect(hasProject(state, 'foundry', 'hub')).toBe(false);
    expect(hasProject(state, 'relay', 'hub')).toBe(false);
    expect(loadedTrip()).toBeGreaterThan(fast);
    const adopt = { type: 'world', command: { action: 'project-site', project: 'hub', sector: sector.id } } as const;
    expect(() => apply('rival', adopt)).toThrow('Откройте технологию');
    state.world!.technologies.relay.push('stratosphere');
    apply('rival', adopt);
    expect(projectWarehouse(state, 'relay', 'hub')?.id).toBe(hub.id);
    expect(hasProject(state, 'relay', 'hub')).toBe(true);
    expect(hasProject(state, 'foundry', 'hub')).toBe(false);
  });
});
