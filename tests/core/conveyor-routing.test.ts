import { describe, expect, it } from 'vitest';
import { applyCommand } from '../../src/core/commands';
import { CONVEYOR_MOVE_SECONDS } from '../../src/core/constants';
import { createInitialFactoryState } from '../../src/core/initial-world';
import { deserializeFactory, serializeFactory } from '../../src/core/serialization';
import { simulateStep } from '../../src/core/simulation';
import type { Building, ItemType } from '../../src/core/types';

const conveyor = (id: string, x: number, z: number, overrides: Partial<Building> = {}): Building => ({
  id, type: 'conveyor', x, z, rotation: 1, progress: 0, buffer: [], enabled: true, purchaseSource: 'starter', ...overrides,
});

function junction(routing: Building['conveyorRouting'], item: ItemType) {
  const state = createInitialFactoryState();
  state.buildings = [
    conveyor('junction', 4, 4, { conveyorRouting: routing, buffer: [item], progress: CONVEYOR_MOVE_SECONDS }),
    conveyor('forward', 5, 4),
    conveyor('branch', 4, 3, { rotation: 2 }),
  ];
  return state;
}

describe('conveyor routing', () => {
  it('alternates between available outlets, including after saving', () => {
    let result = simulateStep(junction({ mode: 'split', side: 'right' }, 'ore'), 0.1).state;
    expect(result.buildings.find(building => building.id === 'forward')?.buffer).toEqual(['ore']);
    const roundtrip = deserializeFactory(serializeFactory(result));
    expect(roundtrip.ok).toBe(true);
    if (!roundtrip.ok) throw new Error(roundtrip.error.message);
    result = roundtrip.value;
    const feed = result.buildings.find(building => building.id === 'junction')!;
    expect(feed.nextSplitSide).toBe(true);
    feed.buffer.push('copper');
    feed.progress = CONVEYOR_MOVE_SECONDS;
    const next = simulateStep(result, 0.1).state;
    expect(next.buildings.find(building => building.id === 'branch')?.buffer).toEqual(['copper']);
    expect(next.buildings.find(building => building.id === 'junction')?.nextSplitSide).toBe(false);
  });

  it('sends matching cargo sideways and holds it when that outlet is occupied', () => {
    const state = junction({ mode: 'filter', side: 'right', item: 'copper' }, 'copper');
    state.buildings.at(-1)!.buffer.push('ore');
    const blocked = simulateStep(state, 0.1).state;
    expect(blocked.buildings[0]?.buffer).toEqual(['copper']);
    expect(blocked.buildings[1]?.buffer).toEqual([]);
    blocked.buildings[0]!.buffer = ['ore'];
    const matchingOther = simulateStep(blocked, 0.1).state;
    expect(matchingOther.buildings[1]?.buffer).toEqual(['ore']);
  });

  it('uses the priority side first and falls back when it cannot receive', () => {
    const sideFirst = junction({ mode: 'priority', side: 'right' }, 'copper');
    expect(simulateStep(sideFirst, 0.1).state.buildings[2]?.buffer).toEqual(['copper']);
    sideFirst.buildings[2]!.enabled = false;
    expect(simulateStep(sideFirst, 0.1).state.buildings[1]?.buffer).toEqual(['copper']);
  });

  it('preserves the head of a four-slot buffer as new items arrive and drains in order', () => {
    const state = createInitialFactoryState();
    state.buildings = [
      conveyor('in', 1, 2, { buffer: ['sand'], progress: CONVEYOR_MOVE_SECONDS }),
      conveyor('buffer', 2, 2, { conveyorRouting: { mode: 'buffer' }, buffer: ['ore', 'copper', 'resin'], progress: 0.2 }),
    ];
    const filled = simulateStep(state, 0.1).state;
    expect(filled.buildings[1]?.buffer).toEqual(['ore', 'copper', 'resin', 'sand']);
    expect(filled.buildings[1]?.progress).toBeCloseTo(0.3);
    expect(applyCommand(filled, { type: 'configure', id: 'buffer', conveyorRouting: { mode: 'straight' } }).ok).toBe(false);
    expect(deserializeFactory(serializeFactory(filled)).ok).toBe(true);
    filled.buildings.push(conveyor('out', 3, 2));
    const drained = simulateStep(filled, 0.5).state;
    expect(drained.buildings[1]?.buffer).toEqual(['copper', 'resin', 'sand']);
    expect(drained.buildings[2]?.buffer).toEqual(['ore']);
  });
});
