import { describe, expect, it } from 'vitest';
import { advanceCampaign, applyCampaignCommand, createCampaign, joinCampaign, warehouse } from '../../src/campaign/engine';
import { CYCLE_MINUTES, factoryId, hubId, operationWarehouse, type Faction, type Player } from '../../src/campaign/model';
import { FRONT_TRAVEL_MINUTES } from '../../src/campaign/front';
import type { WorldCommand } from '../../src/campaign/world-model';

function setup() {
  const state = createCampaign();
  const foundry = joinCampaign(state, 'foundry', 'Механик', 'foundry', 'airframe');
  const relay = joinCampaign(state, 'relay', 'Энергетик', 'relay', 'battery');
  const teammate = joinCampaign(state, 'teammate', 'Электронщик', 'foundry', 'controller');
  const world = state.world!;
  const sector = (q: number) => world.sectors.find(entry => entry.q === q && entry.r === 0)!;
  const apply = (player: Player, command: WorldCommand) => applyCampaignCommand(state, player, { type: 'world', command }, state.minute);
  const advance = (minute: number) => advanceCampaign(state, minute, 1);
  const stage = (player: Player, at: number, drones: number) => {
    apply(player, { action: 'fortify', sector: at });
    const store = warehouse(state, operationWarehouse(player.faction, at));
    store.stock.drone = drones;
    return store.id;
  };
  const units = (at: number, faction: Faction) => world.front?.sectors[at]?.units[faction] ?? 0;
  applyCampaignCommand(state, foundry, { type: 'start' }, 0);
  return { state, foundry, relay, teammate, world, sector, apply, advance, stage, units };
}

describe('frontline control', () => {
  it('uses accessible physical stock and takes a full uncontested cycle after arrival', () => {
    const { state, foundry, relay, teammate, sector, apply, advance, units } = setup();
    const target = sector(-2);
    const personal = warehouse(state, factoryId(foundry.id));
    const from = personal.id;
    const command = { action: 'deploy-units', from, sector: target.id, quantity: 1 } as const;
    personal.stock.drone = 2;
    expect(() => apply(foundry, command)).toThrow(/соседнем/);
    apply(foundry, { ...command, sector: sector(-3).id });
    expect(() => apply(relay, command)).toThrow(/доступный склад/);
    const close = warehouse(state, factoryId(teammate.id));
    close.stock.drone = 3;
    expect(() => apply(foundry, { ...command, from: close.id })).toThrow(/доступный склад/);
    expect(() => apply(teammate, { ...command, from: close.id, quantity: 4 })).toThrow(/не хватает/);
    apply(teammate, { ...command, from: close.id, quantity: 2 });
    expect(close.stock.drone).toBe(1);
    expect(units(target.id, 'foundry')).toBe(0);
    advance(FRONT_TRAVEL_MINUTES);
    expect(units(target.id, 'foundry')).toBe(2);
    advance(CYCLE_MINUTES);
    expect(target.owner).toBeNull();
    expect(() => apply(foundry, { action: 'recover-units', sector: target.id, to: hubId(foundry.faction), quantity: 1 })).toThrow(/подконтрольном/);
    advance(2 * CYCLE_MINUTES);
    expect(target).toMatchObject({ owner: 'foundry', held: 1 });
    apply(foundry, { action: 'fortify', sector: target.id });
    const depot = warehouse(state, operationWarehouse(foundry.faction, target.id));
    apply(foundry, { action: 'recover-units', to: depot.id, sector: target.id, quantity: 2 });
    expect(units(target.id, 'foundry')).toBe(0);
    expect(depot.stock.drone).toBe(2);
  });

  it('breaks a claim on enemy arrival and starts a fresh claim after the collision clears', () => {
    const { foundry, relay, world, sector, apply, advance, stage, units } = setup();
    sector(-1).owner = 'foundry';
    sector(1).owner = 'relay';
    const target = sector(0);
    const west = stage(foundry, sector(-1).id, 3);
    const east = stage(relay, sector(1).id, 2);
    apply(foundry, { action: 'deploy-units', from: west, sector: target.id, quantity: 3 });
    advance(CYCLE_MINUTES - FRONT_TRAVEL_MINUTES - 5);
    apply(relay, { action: 'deploy-units', from: east, sector: target.id, quantity: 2 });
    advance(CYCLE_MINUTES - 1);
    expect(world.front?.sectors[target.id]?.claim).toBeUndefined();
    expect(units(target.id, 'relay')).toBe(2);
    advance(CYCLE_MINUTES);
    expect(target.owner).toBeNull();
    expect(units(target.id, 'relay')).toBe(0);
    expect(units(target.id, 'foundry')).toBe(1);
    expect(world.front?.sectors[target.id]?.claim).toEqual({ faction: 'foundry', since: CYCLE_MINUTES });
    advance(2 * CYCLE_MINUTES);
    expect(target).toMatchObject({ owner: 'foundry', held: 1 });
  });
});
