import { describe, expect, it } from 'vitest';
import { transferCapturedSites } from '../../src/campaign/capture';
import { getResearch, type ResearchId } from '../../src/campaign/content';
import { applyCampaignCommand, warehouse } from '../../src/campaign/engine';
import { CYCLE_MINUTES, factoryId, hubId, operationWarehouse, type CampaignState } from '../../src/campaign/model';
import { advanceSoloCampaign, newSoloCampaign } from '../../src/campaign/solo';
import { rivalDecisionMinutes, rivalWorkshop, runSoloRivalTurn } from '../../src/campaign/solo-rival';

// Small focused fixtures only. scripts/solo-season.mjs runs the unmodified start.
function scenario(last: ResearchId) {
  const state = newSoloCampaign();
  applyCampaignCommand(state, state.players[0]!, { type:'start' }, 1000);
  const world = state.world!;
  const engineer = state.players.find(member => member.id === rivalWorkshop)!;
  const hub = warehouse(state, hubId('relay'));
  const own = warehouse(state, factoryId(rivalWorkshop));
  function unlock(id: ResearchId) {
    if (world.technologies.relay.includes(id)) return;
    for (const required of getResearch(id).requires) unlock(required as ResearchId);
    world.technologies.relay.push(id);
  }
  unlock(last);
  for (const sector of world.sectors.filter(entry => entry.kind === 'strategic').slice(0, 3)) {
    sector.owner = 'relay';
    sector.held = 2;
  }
  return { state, world, engineer, hub, own, unlock };
}

function next(state: CampaignState) {
  advanceSoloCampaign(state, state.startedAt! + (state.minute + rivalDecisionMinutes) * 1000, 1000, rivalDecisionMinutes);
}

describe('solo industrial planning', () => {
  it('retains the orbital samples and makes distinct navigation blocks for four satellites', () => {
    const { state, world, hub, own, engineer } = scenario('spaceflight');
    hub.stock.navigation = 4;
    Object.assign(own.stock, { relay:4, composite:4, server:4, powercell:4, controller:8, sensor:8, radio:8 });
    let minimum = 4;
    let maximum = 4;
    let reloaded: CampaignState | undefined;
    while (state.minute < 240 && !world.technologies.relay.includes('orbital-nav')) {
      next(state);
      if (state.minute === 36) reloaded = JSON.parse(JSON.stringify(state)) as CampaignState;
      else if (reloaded) next(reloaded);
      if (world.trials.some(trial => trial.technology === 'orbital-nav') || world.technologies.relay.includes('orbital-nav')) continue;
      const available = hub.stock.navigation ?? 0;
      expect(available).toBeGreaterThanOrEqual(minimum);
      minimum = available;
      maximum = Math.max(maximum, available);
      expect(state.drones.some(drone => drone.route?.from === hub.id && drone.route.cargo.navigation)).toBe(false);
    }
    expect(maximum).toBe(8);
    expect(world.technologies.relay).toContain('orbital-nav');
    expect(engineer.produced.navigation ?? 0).toBeGreaterThan(0);
    expect(hub.stock.satellite ?? 0).toBe(0);
    expect(JSON.stringify(reloaded)).toBe(JSON.stringify(state));
  });

  it('does not withdraw allocated samples or commission a second shipment while the rest is in transit', () => {
    const { state, hub, own, engineer } = scenario('spaceflight');
    hub.stock.navigation = 4;
    own.stock.navigation = 4;
    own.stock.relay = 4;
    const drone = state.drones.find(asset => asset.faction === 'relay')!;
    applyCampaignCommand(state, engineer, { type:'route', from:own.id, to:hub.id, drone:drone.id,
      cargo:{ navigation:4 }, contract:null, batteryBelow:null, repeat:false }, 1000);
    runSoloRivalTurn(state);
    expect(hub.stock.navigation).toBe(4);
    expect(state.drones.filter(asset => asset.route?.cargo.navigation)).toEqual([drone]);
    expect(engineer.rivalPlan?.goal).toBe('orbital-nav');
    expect(JSON.stringify(engineer.rivalPlan).length).toBeLessThan(160);
  });

  it('switches to a second controlled lithium source after the first depot changes hands', () => {
    const { state, hub, engineer, world, unlock } = scenario('grid');
    unlock('telemetry');
    hub.stock.transformer = 6;
    hub.stock.lithium = 0;
    warehouse(state, factoryId(rivalWorkshop)).stock.lithium = 0;
    const mines = world.sectors.filter(sector => sector.material === 'lithium' && sector.q >= 0);
    const first = mines[0]!, second = mines[1]!;
    for (const mine of [first, second]) {
      mine.owner = 'relay';
      mine.held = 2;
      applyCampaignCommand(state, engineer, { type:'world', command:{ action:'fortify', sector:mine.id } }, 1000);
    }
    applyCampaignCommand(state, engineer, { type:'world', command:{ action:'mine', sector:first.id, quantity:8 } }, 1000);
    const captured = warehouse(state, operationWarehouse('relay', first.id));
    first.owner = 'foundry';
    transferCapturedSites(state, first.id, 'foundry');
    const alternative = operationWarehouse('relay', second.id);
    let alternativeUsed = false;
    while (state.minute < 240 && !world.technologies.relay.includes('storage')) {
      next(state);
      if (state.drones.some(drone => drone.route?.from === alternative && drone.route.cargo.lithium)) alternativeUsed = true;
      expect(captured.stock.lithium).toBe(8);
    }
    expect(alternativeUsed).toBe(true);
    expect(world.technologies.relay).toContain('storage');
  });

  it('reconsiders the power cell recipe after a full cycle with no bauxite', () => {
    const { state, hub, own, engineer, world, unlock } = scenario('storage');
    unlock('telemetry');
    unlock('composites');
    hub.stock.bauxite = 0;
    hub.stock.radio = 8;
    Object.assign(own.stock, { transformer:5, battery:5, electrolyte:5 });
    state.minute = CYCLE_MINUTES;
    engineer.rivalPlan = { goal:'networks', since:0, deficit:11 };
    runSoloRivalTurn(state);
    expect(engineer.factory.buildings.some(machine => machine.enabled && machine.recipe === 'powercell')).toBe(true);
    expect(world.technologies.relay).not.toContain('networks');
  });
});
