import { describe, expect, it } from 'vitest';
import { parseCampaignCommand } from '../../server/campaign-validation';
import { advanceCampaign, applyCampaignCommand, campaignView, CampaignError, createCampaign, joinCampaign, warehouse } from '../../src/campaign/engine';
import { applyGovernedCampaignCommand, proposalTally, vehicleBallot, waitingVotes } from '../../src/campaign/governance';
import { factoryId, hubId, type CampaignCommand, type SupplyCommand, type SupplyLeg } from '../../src/campaign/model';
import { quoteLeg, supplyRoute } from '../../src/campaign/supply-plan';

function setup(members = 4) {
  const state = createCampaign();
  for (let i = 0; i < members; i++) joinCampaign(state, 'm' + i, 'Завод ' + i, 'foundry', 'airframe');
  for (let i = 0; i < 4; i++) joinCampaign(state, 'r' + i, 'Соперник ' + i, 'relay', 'battery');
  const player = (id = 'm0') => state.players.find(member => member.id === id)!;
  const apply = (command: CampaignCommand, id = 'm0') => applyGovernedCampaignCommand(state, player(id), command,
    1000 + state.minute, applyCampaignCommand, CampaignError);
  const advance = (minute: number) => advanceCampaign(state, 1000 + minute, 1);
  apply({ type: 'start' });
  for (const member of state.players) member.factory.isPaused = true;
  const store = (id = 'm0') => warehouse(state, factoryId(id));
  store().stock = { steel: 8, airframe: 4 };
  const leg = (index = 0): SupplyLeg => ({ drone: state.drones[index]!.id, from: store().id, to: hubId('foundry'),
    good: 'steel', quantity: 4, contract: null });
  const command = (legs = [leg(), leg(1)]): SupplyCommand => ({ type: 'supply-plan', deadline: 360, legs,
    budget: legs.reduce((total, item) => total + quoteLeg(state, 'foundry', 'm0', item).fee, 0) });
  const first = () => state.factionProposals![0]!;
  const vote = (id: string, approve = true, proposal = first().id) => apply({ type: 'vote', proposal, approve }, id);
  const approve = () => { apply(command()); vote('m1'); vote('m2'); };
  return { state, player, apply, advance, store, leg, command, first, vote, approve };
}

describe('bounded faction supply plans', () => {
  it.each([[1, 1], [4, 3], [12, 7], [24, 13]] as const)('uses the entire roster of %i', (count, threshold) => {
    const { state, command, player, first, vote, apply, store, advance } = setup(count);
    const plan = command();
    apply(plan);
    expect(proposalTally(first(), state.players).required).toBe(threshold);
    expect(waitingVotes(state, player())).toHaveLength(0);
    for (let i = 1; i < threshold; i++) {
      expect(first().status).toBe('pending');
      expect(waitingVotes(state, player('m' + i))).toHaveLength(1);
      expect(player().factory.credits).toBe(900);
      expect(store().stock.steel).toBe(8);
      vote('m' + i);
      vote('m' + i);
    }
    expect(first().plan?.phase).toBe('queued');
    expect(first().votes).toHaveLength(threshold);
    expect(campaignView(state, player('r0'), 1).factionProposals).toEqual([]);
    expect(() => vote('r1')).toThrow(/не найдено/);
    advance(1);
    expect(store().stock.steel).toBe(4);
    expect(state.drones[1]?.route).toBeNull();
    expect(() => apply(supplyRoute(plan.legs[1]!))).toThrow(/в плане/);
    advance(13);
    expect(first().plan).toMatchObject({ delivered: 1, phase: 'flying', spent: plan.budget });
    advance(25);
    expect(first().plan).toMatchObject({ delivered: 2, phase: 'completed', spent: plan.budget });
    expect(player().factory.credits).toBe(900 - plan.budget);
  });

  it('waits for the same aircraft and runs an ordinary ballot after completion', () => {
    const { apply, command, leg, vote, advance, first, state, store } = setup();
    const plan = command([leg(), leg()]);
    apply(plan);
    apply(plan);
    plan.legs[1]!.quantity = 1;
    vote('m1');
    vote('m2');
    advance(14);
    expect(first().plan).toMatchObject({ delivered: 1, phase: 'queued' });
    advance(90);
    expect(first().plan?.phase).toBe('completed');
    expect(store().stock.steel ?? 0).toBe(0);
    expect(state.drones[0]?.trips).toBe(2);
    apply(supplyRoute({ ...leg(), good: 'airframe' }));
    expect(state.factionProposals).toHaveLength(2);
    const next = state.factionProposals![1]!.id;
    vote('m1', true, next);
    vote('m2', true, next);
    expect(state.drones[0]?.phase).toBe('pickup');
  });

  it('validates the manifest, stock, price ceiling, deadline, private stores and boundaries', () => {
    const { apply, command, state, store, player } = setup();
    const plan = command();
    expect(() => applyCampaignCommand(state, player(), plan, 1000)).toThrow(/сервером/);
    expect(() => parseCampaignCommand({ ...plan, legs: Array(7).fill(plan.legs[0]) })).toThrow();
    expect(() => parseCampaignCommand({ ...plan, legs: [plan.legs[0], { ...plan.legs[0], quantity: -2 }] })).toThrow();
    expect(parseCampaignCommand({ ...plan, plan: { phase: 'completed' }, author: 'm1' })).toEqual(plan);
    expect(() => apply({ ...plan, deadline: 361 })).toThrow(/цикла/);
    expect(() => apply({ ...plan, deadline: 25 })).toThrow(/срока/);
    expect(() => apply({ ...plan, budget: plan.budget - 1 })).toThrow(/лимит/);
    store().stock.steel = 7;
    expect(() => apply(plan)).toThrow(/всю серию/);
    store('m1').stock.steel = 10;
    plan.legs[0]!.from = store('m1').id;
    expect(() => apply(plan)).toThrow(/личного/);
    plan.legs[0]!.from = store('r0').id;
    expect(() => apply(plan)).toThrow(/недоступен/);
    expect(state.factionProposals ?? []).toHaveLength(0);
  });

  it.each([true, false])('requires explicit personal payment consent on a direct order (%s)', consent => {
    const { state, apply, command, vote, store, player, first, advance, leg } = setup();
    apply({ type: 'contract', supplier: 'm0', good: 'steel', price: 4, quantity: 4, hours: 6 }, 'm3');
    const contract = state.contracts[0]!.id;
    apply({ type: 'world', command: { action: 'reserve-contract', contract } });
    const plan = command([{ ...leg(), to: store('m3').id, contract }, leg(1)]);
    const before = player('m3').factory.credits;
    apply(plan);
    vote('m1');
    vote('m2');
    advance(5);
    expect(first().status).toBe('pending');
    expect(player('m3').factory.credits).toBe(before);
    vote('m3', consent);
    advance(80);
    expect(first().status).toBe(consent ? 'executed' : 'declined');
    expect(player('m3').factory.credits).toBe(before - (consent ? first().plan!.quotes[0]!.fee : 0));
    expect(state.contracts[0]?.accepted).toBe(consent ? 4 : 0);
  });

  it.each(['credits', 'stock', 'members', 'base', 'capacity'])('stops without a second debit on change of %s', reason => {
    const { state, approve, first, player, store, advance } = setup();
    approve();
    advance(10);
    if (reason === 'credits') player().factory.credits = 0;
    if (reason === 'stock') store().stock.steel = 0;
    if (reason === 'members') for (let i = 4; i < 6; i++) joinCampaign(state, 'm'+i, 'М'+i, 'foundry', 'controller');
    if (reason === 'base') state.drones[1]!.home = store('m2').id;
    if (reason === 'capacity') warehouse(state, hubId('foundry')).capacity = 0;
    const before = player().factory.credits;
    advance(365);
    expect(first().plan).toMatchObject({ phase: 'stopped', spent: first().plan!.quotes[0]!.fee });
    expect(first().reason).toBeTruthy();
    expect(state.drones[1]!.trips).toBe(0);
    expect(player().factory.credits).toBe(before);
    expect(vehicleBallot(state, state.drones[1]!.id, 'foundry')).toBeUndefined();
  });

  it('checks changing membership before approval and rechecks the full manifest', () => {
    const { state, apply, command, first, vote, store } = setup();
    apply(command());
    vote('m1');
    for (let i = 4; i < 6; i++) joinCampaign(state, 'm'+i, 'М'+i, 'foundry', 'controller');
    vote('m2');
    expect(first().status).toBe('pending');
    store().stock.steel = 4;
    vote('m3');
    expect(first().status).toBe('failed');
    expect(state.drones[0]!.route).toBeNull();
  });

  it('stops the queue when the active flight is recalled and never mistakes the return for a receipt', () => {
    const { state, approve, advance, first, apply, vote, store } = setup();
    approve();
    advance(8);
    apply({ type: 'world', command: { action: 'recall', vehicle: state.drones[0]!.id } });
    const id = state.factionProposals!.at(-1)!.id;
    vote('m2', true, id);
    vote('m3', true, id);
    advance(60);
    expect(first().plan).toMatchObject({ phase: 'stopped', delivered: 0 });
    expect(store().stock.steel).toBe(8);
    expect(state.drones[1]!.trips).toBe(0);
  });

  it('binds a municipal job to the approved vehicle and spends its allowance once', () => {
    const { state, command, leg, apply, vote, advance, player, first } = setup();
    apply({ type: 'world', command: { action: 'municipal-order', season: 1, cycle: 0 } });
    const shipment = { ...leg(), good: 'airframe', contract: state.contracts[0]!.id } as const;
    const plan = command([shipment, leg()]);
    apply(plan);
    expect(() => apply(supplyRoute({ ...shipment, drone: leg(1).drone }))).toThrow(/заказу/);
    vote('m1');
    vote('m2');
    advance(80);
    expect(first().plan?.phase).toBe('completed');
    expect(state.contracts[0]?.municipal?.freightSpent).toBe(first().plan!.quotes[0]!.fee);
    expect(player().factory.credits).toBe(900 + 72 - first().plan!.quotes[1]!.fee);
    expect(() => apply(plan)).toThrow(/утверждён/);
  });

  it('releases pending assignments when the approved quote becomes invalid', () => {
    const { state, command, apply, advance, first, store } = setup();
    apply(command());
    store().stock.steel = 3;
    advance(1);
    expect(first().status).toBe('failed');
    expect(vehicleBallot(state, state.drones[0]!.id, 'foundry')).toBeUndefined();
  });

  it('revokes future flights only by a new majority', () => {
    const { state, approve, advance, first, apply, vote, store } = setup();
    approve();
    advance(8);
    const recall = { type: 'stop-plan', proposal: first().id } as const;
    expect(() => apply(recall, 'r2')).toThrow(/вашей фракции/);
    apply(recall, 'm1');
    const id = state.factionProposals!.at(-1)!.id;
    vote('m2', true, id);
    expect(first().plan?.phase).toBe('flying');
    vote('m3', true, id);
    expect(first().plan?.phase).toBe('stopped');
    advance(100);
    expect(first().plan).toMatchObject({ phase: 'stopped', delivered: 1 });
    expect(state.drones[0]!.trips).toBe(1);
    expect(state.drones[1]!.trips).toBe(0);
    expect(store().stock.steel).toBe(4);
  });
});
