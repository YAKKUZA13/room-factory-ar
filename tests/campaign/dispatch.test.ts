import { describe, expect, it } from 'vitest';
import { advanceCampaign, applyCampaignCommand, CampaignError, createCampaign, joinCampaign, warehouse } from '../../src/campaign/engine';
import { applyGovernedCampaignCommand, proposalStatus } from '../../src/campaign/governance';
import { CYCLE_MINUTES, factoryId, hubId, type CampaignCommand } from '../../src/campaign/model';
import { estimateTrip } from '../../src/campaign/transport';

function setup() {
  const state = createCampaign();
  for (const id of ['sender', 'second', 'buyer', 'fourth', 'other']) joinCampaign(state, id, id, id === 'other' ? 'relay' : 'foundry', 'airframe');
  const player = (id: string) => state.players.find(member => member.id === id)!;
  const apply = (id: string, command: CampaignCommand) =>
    applyGovernedCampaignCommand(state, player(id), command, 1000 + state.minute, applyCampaignCommand, CampaignError);
  const advance = (minute: number) => advanceCampaign(state, 1000 + minute, 1);
  apply('sender', { type: 'start' });
  for (const member of state.players) member.factory.isPaused = true;
  const from = (id = 'sender') => warehouse(state, factoryId(id));
  from().stock = { steel: 8 };
  from('second').stock = { steel: 8 };
  const to = () => warehouse(state, hubId('foundry'));
  const drone = (index = 0) => state.drones[index]!;
  const route = (id = 'sender', index = 0) => ({ type: 'route', drone: drone(index).id, from: from(id).id, to: to().id,
    cargo: { steel: 4 }, contract: null, repeat: false, batteryBelow: null } as const);
  const latest = () => state.factionProposals!.at(-1)!;
  const vote = (id: string, proposal = latest().id, approve = true) => apply(id, { type: 'vote', proposal, approve });
  const credit = (id = 'sender') => player(id).factory.credits;
  const contract = () => {
    apply('buyer', { type: 'contract', good: 'steel', quantity: 4, price: 10, hours: 6 });
    return { ...route(), contract: state.contracts[0]!.id };
  };
  return { state, player, apply, advance, from, to, drone, route, latest, vote, credit, contract };
}

describe('dispatch deadlines and fleet contention', () => {
  it.each([20, 330, 347, 348, 350, 361])('checks the last approval on minute %i against exclusive minute 360', minute => {
    const { state, apply, advance, from, to, drone, latest, vote, credit, contract } = setup();
    const shipment = contract();
    const trip = estimateTrip(state, drone(), from(), to());
    expect(trip.minutes).toBe(12);
    const stock = to().stock.steel ?? 0;
    const control = structuredClone(state);
    apply('sender', shipment);
    vote('buyer');
    expect(from().stock.steel).toBe(8);
    expect(credit()).toBe(900);
    advance(minute);
    if (minute >= 348) {
      expect(() => vote('second')).toThrow(/347|срок/i);
      expect(proposalStatus(latest(), state)).not.toBe('pending');
      expect(drone()).toMatchObject({ phase: 'idle', route: null, cargo: {} });
      expect(credit()).toBe(900);
      advanceCampaign(control, 1000 + minute, 1);
      expect(state.world!.treasury.foundry).toBe(control.world!.treasury.foundry);
      expect(from().stock.steel).toBe(8);
      expect(from().reservations?.[drone().id]).toBeUndefined();
      expect(state.events.some(event => event.message.includes('347'))).toBe(true);
      advance(365);
      expect(credit('buyer')).toBe(900);
      expect(state.contracts[0]!.accepted).toBe(0);
      return;
    }
    vote('second');
    expect(drone()).toMatchObject({ phase: 'pickup', pickupAt: minute + 6, until: minute + 12 });
    expect(from().reservations?.[drone().id]).toEqual({ steel: 4 });
    expect(from().stock.steel).toBe(4);
    expect(credit()).toBe(900 - trip.fee);
    advance(minute + 6);
    expect(drone().cargo.steel).toBe(4);
    expect(from().reservations?.[drone().id]).toBeUndefined();
    advance(minute + 12);
    expect(state.contracts[0]?.accepted).toBe(4);
    expect(to().stock.steel).toBe(stock + 4);
    expect(credit()).toBe(940 - trip.fee);
    expect(state.events.filter(event => event.message.includes('выплачено 40'))).toHaveLength(1);
    advance(370);
    expect(credit('buyer')).toBe(860);
    expect(credit()).toBe(940 - trip.fee);
  });

  it('reserves one ballot per vehicle, allows a different vehicle and releases on rejection', () => {
    const { apply, from, latest, vote, route, drone, state } = setup();
    apply('sender', route());
    const first = latest().id;
    expect(() => apply('second', route('second'))).toThrow(/голосован/);
    expect(state.factionProposals).toHaveLength(1);
    expect(from('second').stock.steel).toBe(8);
    apply('second', route('second', 1));
    expect(latest().votes).toHaveLength(1);
    vote('buyer', first, false);
    vote('fourth', first, false);
    apply('second', route('second'));
    vote('buyer');
    vote('fourth');
    expect(drone().phase).toBe('pickup');
    expect(() => apply('sender', route())).toThrow(/свободному борту/);
  });

  it.each(['stock', 'full', 'lost', 'fare', 'funds'])('drops an obsolete ballot at the last vote: %s', change => {
    const { state, apply, from, to, latest, vote, contract, drone, player, credit } = setup();
    apply('sender', contract());
    vote('buyer');
    if (change === 'stock') from().stock.steel = 1;
    if (change === 'full') to().capacity = 0;
    if (change === 'lost') from().faction = 'relay';
    if (change === 'fare') drone().vehicle = 'scout';
    if (change === 'funds') player('sender').factory.credits = 0;
    const before = JSON.stringify([state.warehouses, state.drones, state.world!.treasury, credit(), credit('buyer')]);
    vote('second');
    expect(latest().status).toBe('failed');
    expect(latest().reason).toMatch(/не хватает|места|потерян|изменились|оплатить/);
    expect(JSON.stringify([state.warehouses, state.drones, state.world!.treasury, credit(), credit('buyer')])).toBe(before);
    expect(state.events.at(-1)?.message).toContain(latest().reason!);
  });

  it('rejects late new contracts and closes stale votes without waiting for a voter', () => {
    const { apply, contract, state, from, drone, advance, latest, credit } = setup();
    const shipment = contract();
    apply('sender', shipment);
    advance(348);
    expect(latest().status).toBe('failed');
    expect(() => apply('sender', shipment)).toThrow('347');
    expect(state.factionProposals).toHaveLength(1);
    expect(from().stock.steel).toBe(8);
    expect(drone().route).toBeNull();
    expect(credit()).toBe(900);
  });

  it('returns a recalled direct delivery to its reservation and allows a new flight', () => {
    const { state, from, apply, advance, vote, credit, route, drone } = setup();
    apply('buyer', { type: 'contract', supplier: 'sender', good: 'steel', quantity: 4, price: 10, hours: 6 });
    const id = state.contracts[0]!.id;
    apply('sender', { type: 'world', command: { action: 'reserve-contract', contract: id } });
    const command = { ...route(), to: from('buyer').id, contract: id };
    apply('sender', command);
    vote('buyer');
    vote('second');
    const pickup = drone().pickupAt!;
    advance(pickup + 2);
    const paid = credit('buyer');
    apply('sender', { type: 'world', command: { action: 'recall', vehicle: drone().id } });
    vote('buyer');
    vote('second');
    expect(drone()).toMatchObject({ phase: 'returning', cargo: { steel: 4 }, inboundTo: from().id, until: pickup + 4 });
    expect(from().stock.steel).toBe(4);
    expect(state.contracts[0]?.accepted).toBe(0);
    advance(drone().until);
    expect(credit('buyer')).toBe(paid);
    expect(from().reservations?.[id]).toEqual({ steel: 4 });
    expect(from().stock.steel).toBe(4);
    expect(state.events.some(event => event.message.includes('снова в резерве'))).toBe(true);
    apply('sender', { ...command, drone: drone(1).id });
    vote('buyer');
    vote('second');
    advance(drone(1).until);
    expect(state.contracts[0]?.accepted).toBe(4);
    expect(from('buyer').stock.steel).toBe(4);
    expect(credit()).toBe(936);
  });

  it('handles a lost destination and a full return without paying or duplicating the load', () => {
    const { apply, contract, vote, advance, from, to, drone, credit, state } = setup();
    apply('sender', contract());
    vote('second');
    vote('buyer');
    advance(drone().pickupAt!);
    to().faction = 'relay';
    from().capacity = 4;
    advance(drone().until);
    expect(drone().phase).toBe('returning');
    advance(drone().until);
    expect(drone().phase).toBe('return-blocked');
    expect(drone().cargo.steel).toBe(4);
    expect(from().stock.steel).toBe(4);
    from().capacity = 20;
    advance(state.minute + 1);
    expect(from().stock.steel).toBe(8);
    expect(drone().cargo).toEqual({});
    expect(credit()).toBe(897);
    expect(state.contracts[0]!.accepted).toBe(0);
  });

  it('keeps repeat and backhaul, and releases a stalled queue after one waiting cycle', () => {
    const { state, player, drone, advance, from, to, route } = setup();
    const send = (command: CampaignCommand) => applyCampaignCommand(state, player('sender'), command, 1000 + state.minute);
    to().stock.ore = 9;
    const command = { ...route(), repeat: true, backhaul: { ore: 1 } };
    send(command);
    advance(drone().until);
    expect(drone().cargo).toEqual({ ore: 1 });
    advance(drone().until);
    expect(from().stock.ore).toBe(1);
    advance(drone().until); // Empty leg from the supplier to the base.
    expect(drone().phase).toBe('charging');
    advance(drone().until);
    expect(drone().phase).toBe('pickup');
    expect(from().stock.steel).toBe(0);
    send({ type: 'cancel-route', drone: drone().id });
    expect(from().stock.steel).toBe(4);
    expect(to().stock.ore).toBe(8);
    expect(drone().route).toBeNull();
    to().stock.battery = 2;
    send({ ...route('sender', 1), batteryBelow: 1 });
    if (drone(1).phase === 'pickup') throw new Error('Expected the battery threshold to hold the vehicle.');
    advance(state.minute + CYCLE_MINUTES);
    expect(drone(1).route).toBeNull();
    expect(from().stock.steel).toBe(4);
    expect(state.events.some(event => event.message.includes('цикл ожидания'))).toBe(true);
  });

  it('does not send a second load against the same unpaid balance', () => {
    const { apply, contract, vote, route, state, from, drone } = setup();
    const first = contract();
    apply('sender', first);
    apply('second', { ...route('second', 1), contract: first.contract });
    const firstId = state.factionProposals![0]!.id;
    vote('buyer', firstId);
    vote('fourth', firstId);
    expect(drone().phase).toBe('pickup');
    expect(drone(1).route).toBeNull();
    expect(state.factionProposals![1]).toMatchObject({ status: 'failed', reason: expect.stringContaining('остаток заказа') });
    expect(from('second').stock.steel).toBe(8);
  });

  it('refuses to queue an unfunded or missing load on a faction ballot', () => {
    const { apply, route, from, player, drone, state } = setup();
    from().stock.steel = 3;
    expect(() => apply('sender', route())).toThrow('не хватает груза');
    from().stock.steel = 8;
    player('sender').factory.credits = 0;
    expect(() => apply('sender', route())).toThrow('не может оплатить');
    expect(state.factionProposals ?? []).toHaveLength(0);
    expect(drone().route).toBeNull();
    expect(from().stock.steel).toBe(8);
  });

  it('automatically returns a non-contract shipment after one full cycle of blocked unloading', () => {
    const { apply, route, vote, advance, to, from, drone, state } = setup();
    apply('sender', route());
    vote('buyer');
    vote('second');
    to().capacity = 0;
    const arrival = drone().until;
    advance(arrival);
    expect(drone().phase).toBe('blocked');
    advance(arrival + CYCLE_MINUTES);
    expect(drone().phase).toBe('returning');
    expect(state.events.filter(event => event.message.includes('ждёт разгрузки'))).toHaveLength(1);
    advance(drone().until);
    expect(from().stock.steel).toBe(8);
    expect(drone().cargo).toEqual({});
  });

  it('does not apply an old recall to a later run of a repeating route', () => {
    const { apply, route, drone, advance, vote, latest, to } = setup();
    apply('sender', { ...route(), repeat: true });
    vote('buyer');
    vote('second');
    advance(drone().pickupAt!);
    apply('sender', { type: 'world', command: { action: 'recall', vehicle: drone().id } });
    const first = latest().id;
    advance(drone().until);
    expect(latest().status).toBe('failed');
    expect(to().stock.steel).toBeGreaterThanOrEqual(4);
    advance(drone().until);
    advance(drone().until);
    advance(drone().pickupAt!);
    expect(() => vote('buyer', first)).toThrow('этап изменился');
    expect(drone()).toMatchObject({ phase: 'outbound', cargo: { steel: 4 } });
  });
});
