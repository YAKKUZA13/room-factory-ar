import { expect, it } from 'vitest';
import { FIXED_DT } from '../../src/core/constants';
import { createDroneDemo } from '../../src/core/drone-demo';
import { factoryStepper, simulateStep } from '../../src/core/simulation';
import { campaignView, createCampaign, joinCampaign } from '../../src/campaign/engine';
import { applyCampaignDelta, diffCampaignView } from '../../src/campaign/sync';

it('reuses layout only within a fixed draft and matches individual simulation steps', () => {
  const draft = createDroneDemo();
  const day = '2026-12-12';
  let reference = structuredClone(draft);
  for (let minute = 0; minute < 12; minute++) {
    // Include a load shed, a brownout and a different insertion order.
    draft.buildings.reverse();
    reference.buildings.reverse();
    const conditions = { brownout: minute === 4, rates: { b1: 1.5 },
      unpowered: minute === 7 ? new Set(['b2']) : undefined };
    const step = factoryStepper(draft, day, conditions);
    for (let i = 0; i < Math.round(2 / FIXED_DT); i++) {
      const expected = simulateStep(reference, FIXED_DT, day, conditions);
      expect(step().events).toEqual(expected.events);
      reference = expected.state;
    }
    expect(draft).toEqual(reference);
  }
});

it('preserves public outpost presence without revealing an enemy mine balance through a snapshot or delta', () => {
  const state = createCampaign();
  const ally = joinCampaign(state, 'mine', 'Союзник', 'foundry', 'battery');
  const rival = joinCampaign(state, 'other', 'Соперник', 'relay', 'airframe');
  const sector = state.world!.sectors.find(s => s.kind === 'mine')!.id;
  const operation = { faction: ally.faction, sector, strength: 65 };
  state.world!.operations.push(operation);
  const mine = campaignView(state, ally, 1000);
  const before = campaignView(state, rival, 1000);
  expect(mine.world!.operations[0]!.strength).toBe(65);
  expect(before.world!.operations).toEqual([{ faction: 'foundry', sector, strength: 0 }]);
  operation.strength -= 17;
  const after = campaignView(state, rival, 1000);
  const delta = diffCampaignView(before, after);
  expect(delta).toEqual([]);
  expect(applyCampaignDelta(before, delta)).toEqual(after);
  expect(campaignView(state, ally, 1000).world!.operations[0]!.strength).toBe(48);
});
