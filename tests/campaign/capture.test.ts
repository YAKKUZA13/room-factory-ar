import { describe, expect, it } from 'vitest';
import { advanceCampaign, applyCampaignCommand, campaignView, createCampaign, joinCampaign, warehouse } from '../../src/campaign/engine';
import { CYCLE_MINUTES, factoryId, hubId, operationWarehouse } from '../../src/campaign/model';
import { reserveCargo } from '../../src/campaign/reservations';
import { assembleVehicle } from '../../src/campaign/world';

describe('territorial asset transfer', () => {
  it('moves an operational plant, locked stock and its depot to the winner and gives its owner a new site', () => {
    const state = createCampaign();
    const victor = joinCampaign(state, 'winner', 'Победитель', 'foundry', 'battery');
    joinCampaign(state, 'other', 'Организатор', 'relay', 'battery');
    const owner = joinCampaign(state, 'owner', 'Владелец', 'relay', 'airframe', 'complete');
    const world = state.world!;
    const original = warehouse(state, factoryId(owner.id));
    const sector = world.sectors[original.sector]!;
    expect(sector.kind).not.toBe('base');
    const attackingSector = world.sectors.find(site => site.r === 0 && site.q === 2)!;
    attackingSector.owner = victor.faction;
    original.stock.steel = 7;
    original.stock.coal = 2;
    reserveCargo(original, 'зарезервировано', { steel: 3 });
    const depot = state.warehouses.find(store => store.sector === sector.id && store.park === 0)!;
    depot.stock.plastic = 9;
    const parked = assembleVehicle(state, owner.faction, 'cargo', depot.id);

    applyCampaignCommand(state, victor, { type: 'start' }, 0);
    applyCampaignCommand(state, victor, { type: 'world', command: { action: 'fortify', sector: attackingSector.id } }, 0);
    const attackingStore = warehouse(state, operationWarehouse(victor.faction, attackingSector.id));
    attackingStore.stock.drone = 1;
    applyCampaignCommand(state, victor, { type: 'world', command: { action: 'deploy-units', from: attackingStore.id,
      sector: sector.id, quantity: 1 } }, 0);
    const ownHub = warehouse(state, hubId(owner.faction));
    const outbound = state.drones.find(drone => drone.home === ownHub.id)!;
    const captureAt = 2 * CYCLE_MINUTES;
    advanceCampaign(state, captureAt - 18, 1);
    applyCampaignCommand(state, owner, { type: 'route', drone: outbound.id, from: original.id, to: ownHub.id,
      cargo: { coal: 2 }, contract: null, batteryBelow: null, repeat: false }, 0);
    advanceCampaign(state, captureAt - 1, 1);
    expect(outbound.cargo.coal).toBe(2);
    expect(outbound.phase).toBe('outbound');
    parked.lastUnload = {minute:state.minute, warehouse:ownHub.id, contract:'private', cargo:{ore:2}, returning:false};
    depot.stock.composite = 5;
    world.regionalLines.push({ sector: sector.id, faction: owner.faction, recipe: 'plate', warehouse: depot.id });
    owner.factory.credits = 713;
    advanceCampaign(state, captureAt, 1);

    const newSite = warehouse(state, factoryId(owner.id));
    expect(sector.owner).toBe(victor.faction);
    expect(newSite.sector).not.toBe(sector.id);
    expect(owner.factory.credits).toBe(713);
    expect(owner.factory.buildings.some(building => building.recipe === owner.role)).toBe(false);
    expect(state.capturedPlants?.[original.id]?.factory.buildings.some(building => building.recipe === owner.role)).toBe(true);
    expect(original).toMatchObject({ faction: victor.faction, stock: { steel: 7 } });
    expect(depot).toMatchObject({ faction: victor.faction, stock: { plastic: 9, composite: 5 } });
    expect(world.regionalLines[0]).toMatchObject({ faction: victor.faction, warehouse: depot.id });
    expect(parked.faction).toBe(victor.faction);
    expect(parked.lastUnload).toBeUndefined();
    expect(outbound.route?.from).toBe(original.id);
    expect(campaignView(state, owner, 1).warehouses).not.toContain(original);
    expect(campaignView(state, victor, 1).warehouses).toContain(original);
    expect(campaignView(state, victor, 1)).not.toHaveProperty('capturedPlants');

    advanceCampaign(state, captureAt + 30, 1);
    expect(ownHub.stock.coal).toBe(26);
    expect(original.stock.steel).toBe(7);
    expect(original.stock.airframe ?? 0).toBeGreaterThan(0);
  });
});
