// Reproduce the passive-director audit without an account, browser or server.
// npm run test:solo-season [-- --reload]   (the second form reloads on day 10)
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'vite';

const app = await createServer({ configFile: false, server: { middlewareMode: true, watch: null, ws: false }, logLevel: 'error' });
try {
  const load = name => app.ssrLoadModule('/src/campaign/' + name + '.ts');
  const { applyCampaignCommand } = await load('engine');
  const { newSoloCampaign, advanceSoloCampaign } = await load('solo');
  const { rivalWorkshop, rivalDecisionMinutes } = await load('solo-rival');
  const { installedProjectModules, projectWarehouse } = await load('projects');
  const { factoryId, hubId, CYCLE_MINUTES } = await load('model');
  const { PROJECTS, getResearch } = await load('content');
  const start = Date.UTC(2026, 11, 12);
  const day = 1440;
  let state = newSoloCampaign();
  applyCampaignCommand(state, state.players[0], { type:'start' }, start);
  assert.equal(state.world.duration, 21 * day);
  assert.equal(rivalDecisionMinutes, 6);
  const installed = () => installedProjectModules(state, 'relay', 'elevator');
  const objectives = () => state.world.sectors.filter(s => s.owner === 'relay' && s.held >= 2
    && (s.kind === 'strategic' || s.q === 0 && s.r === 0)).length;
  const report = (event, data) => console.log(JSON.stringify({ event, minute:state.minute, ...data }));
  const previous = new Map();
  const ledger = createHash('sha256');
  const trials = new Set(state.world.technologies.relay);
  const workshop = factoryId(rivalWorkshop);
  const hub = hubId('relay');
  let assignments = 0, late = 0, loop = 0, actions = 0;
  const milestones = [];
  while (!state.ended && state.minute < state.world.duration) {
    const next = state.minute + rivalDecisionMinutes;
    const before = installed().length;
    advanceSoloCampaign(state, start + next * 1000, 1000, rivalDecisionMinutes);
    assert.equal(state.minute, next);
    actions++;
    for (const trial of state.world.trials.filter(entry => entry.faction === 'relay')) {
      assert(getResearch(trial.technology).requires.every(id => state.world.technologies.relay.includes(id)));
      trials.add(trial.technology);
    }
    for (const id of state.world.technologies.relay) assert(trials.has(id), 'Missing trial for ' + id);
    for (const drone of state.drones.filter(d => d.faction === 'relay')) {
      const route = drone.route;
      if (route && previous.get(drone.id) !== route) {
        assignments++;
        ledger.update(JSON.stringify([next, drone.id, route.from, route.to, route.cargo]));
        if (next > 10 * day) {
          late++;
          if (route.cargo.navigation === 4 && Object.keys(route.cargo).length === 1
            && (route.from === hub && route.to === workshop || route.from === workshop && route.to === hub)) loop++;
        }
      }
      previous.set(drone.id, route);
    }
    if (installed().length > before) {
      assert(projectWarehouse(state, 'relay', 'elevator'));
      assert(state.world.technologies.relay.includes(PROJECTS.elevator[1]));
      milestones.push(next);
      report('module', { modules:installed() });
    }
    if (next % day === 0 || state.ended) {
      const maker = state.players.find(member => member.id === rivalWorkshop);
      report('checkpoint', { day:next / day, held:objectives(), tech:state.world.technologies.relay.length,
        modules:installed(), trips:state.drones.filter(drone => drone.faction === 'relay').reduce((n,d) => n + d.trips, 0),
        assignments, credits:maker.factory.credits, treasury:state.world.treasury.relay, plan:maker.rivalPlan, winner:state.winner });
    }
    if (next === 10 * day && process.argv.includes('--reload')) {
      state = JSON.parse(JSON.stringify(state));
      for (const drone of state.drones) previous.set(drone.id, drone.route);
      report('reload', {});
    }
  }
  report('result', { steps:actions, milestones, assignments, late, loop, held:objectives(), winner:state.winner,
    routes:ledger.digest('hex'), state:createHash('sha256').update(JSON.stringify(state)).digest('hex') });
  assert.equal(state.winner, 'relay');
  assert(state.ended && objectives() >= 3);
  assert.equal(state.minute % CYCLE_MINUTES, 0);
  assert.equal(milestones.length, PROJECTS.elevator[2].length);
  assert.deepEqual(installed(), PROJECTS.elevator[2].map((_, index) => index));
  assert.equal(loop, 0);
} finally {
  await app.close();
}
