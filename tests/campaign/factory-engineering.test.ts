import { describe, expect, it } from 'vitest';
import { parseCampaignCommand } from '../../server/campaign-validation';
import { applyCampaignCommand, createCampaign, joinCampaign, warehouse } from '../../src/campaign/engine';
import { factoryOutputInLastHour, runFactoryMinute } from '../../src/campaign/factory';
import { factoryId, warehouseLoad, type CampaignCommand } from '../../src/campaign/model';
import type { Building } from '../../src/core/types';

const now = Date.UTC(2026, 11, 12);

function module(id: string, type: Building['type'], x: number, overrides: Partial<Building> = {}): Building {
  return { id, type, x, z: 0, rotation: 1, progress: 0, enabled: true, buffer: [], purchaseSource: 'credits', ...overrides };
}

function fixture(...buildings: Building[]) {
  const state = createCampaign();
  const player = joinCampaign(state, 'mechanic', 'Завод', 'foundry', 'airframe');
  player.factory.buildings = buildings;
  player.ports = [];
  const store = warehouse(state, factoryId(player.id));
  const act = (command: CampaignCommand) => applyCampaignCommand(state, player, parseCampaignCommand(command), now);
  const minute = () => runFactoryMinute(player, store, '2026-12-12', state);
  return { state, player, store, act, minute };
}

describe('campaign factory engineering', () => {
  it('requires energy at minimum speed while a powered low-speed line still makes progress', () => {
    const { player, store, act, minute } = fixture(
      module('mine', 'extractor', 0, { resource: 'ore' }),
      module('metal', 'processor', 1, { recipe: 'plate', output: [] }),
    );
    player.ports = ['metal'];
    for (const id of ['mine', 'metal']) act({ type: 'world', command: { action: 'factory', building: id, equipment: 'standard', speed: 0.5 } });
    for (let minuteIndex = 0; minuteIndex < 10; minuteIndex++) minute();
    expect(player.policy?.status).toMatchObject({ supply: 0, demand: 4.5, brownout: true });
    expect(store.stock.plate ?? 0).toBe(0);
    player.factory.buildings.push(module('supply', 'generator', 9));
    for (let minuteIndex = 0; minuteIndex < 10; minuteIndex++) minute();
    expect(store.stock.plate).toBeGreaterThan(0);
  });

  it('wears only when a buffered station can work or a mine can run', () => {
    const { player, minute } = fixture(
      module('supply', 'generator', 9),
      module('mine', 'extractor', 0, { resource: 'ore', buffer: ['ore'] }),
      module('battery', 'processor', 4, { recipe: 'battery', output: [], buffer: ['cell'] }),
    );
    minute();
    expect(player.policy?.machinery.mine?.wear).toBe(0);
    expect(player.policy?.machinery.battery?.wear).toBe(0);
    player.factory.buildings.find(building => building.id === 'battery')!.buffer.push('cell', 'wire');
    minute();
    expect(player.policy?.machinery.battery?.wear).toBeCloseTo(0.025);
    minute();
    const completedWear = player.policy?.machinery.battery?.wear;
    minute();
    expect(player.policy?.machinery.battery?.wear).toBe(completedWear);
  });

  it('extracts an individual item and recovers cargo and worn equipment from demolition without exceeding the warehouse', () => {
    const { player, store, act } = fixture(
      module('metal', 'processor', 0, { rotation: 0, recipe: 'plate', buffer: ['ore'], output: ['plate'], progress: 0.5 }),
      module('battery', 'processor', 4, { recipe: 'battery', output: [] }),
      module('second', 'processor', 6, { rotation: 0, recipe: 'plate', output: [] }),
    );
    const install = (building: string) => act({ type: 'world', command: { action: 'factory', building, equipment: 'furnace', speed: 1 } });
    expect(() => install('battery')).toThrow(/не подходит/);
    install('metal');
    player.policy!.machinery.metal!.wear = 28;
    store.stock.ore = store.capacity;
    act({ type: 'world', command: { action: 'extract-cargo', building: 'metal', slot: 'input', item: 'ore' } });
    expect(player.factory.buildings[0]).toMatchObject({ buffer: [], output: ['plate'], progress: 0 });
    expect(player.policy?.salvage?.cargo).toEqual({ ore: 1 });
    expect(() => act({ type: 'world', command: { action: 'extract-cargo', building: 'metal', slot: 'input', item: 'ore' } })).toThrow(/больше нет/);
    expect(() => act({ type: 'world', command: { action: 'claim-salvage' } })).toThrow(/нет свободного места/);

    act({ type: 'edit', revision: player.revision, command: { type: 'remove', id: 'metal' } });
    expect(warehouseLoad(store)).toBe(store.capacity);
    expect(player.policy?.salvage).toEqual({ cargo: { ore: 1, plate: 1 }, equipment: { furnace: [28] } });
    const credits = player.factory.credits;
    install('second');
    expect(player.factory.credits).toBe(credits);
    expect(player.policy?.machinery.second).toMatchObject({ equipment: 'furnace', wear: 28 });
    expect(player.policy?.salvage?.equipment.furnace).toEqual([]);
    store.stock.ore -= 2;
    act({ type: 'world', command: { action: 'claim-salvage' } });
    expect(store.stock).toEqual({ ore: store.capacity - 1, plate: 1 });
    expect(player.policy?.salvage?.cargo).toEqual({});
  });

  it('keeps powered parts of the line running when selected machines yield power', () => {
    const { player, act, minute } = fixture(
      module('supply', 'generator', 9),
      module('routine', 'extractor', 0, { resource: 'ore' }),
      module('critical', 'processor', 1, { recipe: 'plate', output: [], buffer: ['ore'] }),
      module('idle', 'processor', 4, { recipe: 'plate', output: [], buffer: ['ore'] }),
    );
    act({ type: 'world', command: { action: 'power-priority', building: 'idle', interruptible: true } });
    minute();
    expect(player.policy?.status).toMatchObject({ supply: 10, demand: 9, brownout: false, shed: ['idle'] });
    expect(player.factory.buildings.find(building => building.id === 'critical')!.progress).toBeGreaterThan(0);
    expect(player.factory.buildings.find(building => building.id === 'idle')!.progress).toBe(0);
    expect(player.policy?.machinery.idle?.wear).toBe(0);
  });

  it('resumes after the 24-hour offline limit without losing buffers and drops expired output from the HUD', () => {
    const { state, player, store, minute } = fixture(
      module('supply', 'generator', 9),
      module('mine', 'extractor', 0, { resource: 'ore', buffer: ['ore'] }),
    );
    player.ports = ['mine'];
    player.lastActiveMinute = 20;
    state.minute = 1461;
    minute();
    expect(player.factory.buildings.at(-1)?.buffer).toEqual(['ore']);
    expect(store.stock.ore).toBeUndefined();
    player.lastActiveMinute = 1461;
    state.minute = 1462;
    minute();
    expect(store.stock.ore).toBe(1);
    expect(factoryOutputInLastHour(player.policy, 1521)).toBe(1);
    expect(factoryOutputInLastHour(player.policy, 1522)).toBe(0);
  });
});
