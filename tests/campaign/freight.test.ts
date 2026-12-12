import { describe, expect, it } from 'vitest';
import { advanceCampaign, applyCampaignCommand, campaignView, createCampaign, joinCampaign, warehouse } from '../../src/campaign/engine';
import { factoryId, hubId, warehouseLoad, type CampaignCommand, type Player } from '../../src/campaign/model';
import { estimateTrip } from '../../src/campaign/transport';

function prepare() {
  const state = createCampaign();
  const buyer = joinCampaign(state, 'buyer', 'Покупатель', 'foundry', 'battery');
  const supplier = joinCampaign(state, 'supplier', 'Поставщик', 'foundry', 'airframe');
  const rival = joinCampaign(state, 'rival', 'Соперник', 'relay', 'controller');
  const now = 60_000;
  const act = (player: Player, command: CampaignCommand) => applyCampaignCommand(state, player, command, now);
  act(buyer, { type: 'start' });
  state.players.forEach(player => { player.factory.isPaused = true; });
  const advance = (minute: number) => advanceCampaign(state, now + minute * 1000, 1000);
  const from = warehouse(state, factoryId(supplier.id));
  const to = warehouse(state, factoryId(buyer.id));
  from.stock = { steel: 4 };
  const drone = state.drones[0]!;
  const route = { type: 'route', drone: drone.id, from: from.id, to: to.id, cargo: { steel: 4 }, repeat: false,
    batteryBelow: null, contract: null } satisfies CampaignCommand;
  return { state, buyer, supplier, rival, act, advance, from, to, drone, route };
}

describe('physical freight', () => {
  it('credits empty returns only after landing and only to their actual operator',()=>{
    const {state,supplier,buyer,act,advance,drone,route}=prepare();
    drone.trips=50;
    act(supplier,route);
    advance(drone.pickupAt!);
    advance(drone.until);
    expect(drone.phase).toBe('returning');
    const awards=()=>state.world!.achievements[supplier.id] ?? [];
    expect(awards()).not.toContain('Мастер пустого рейса');
    expect(supplier.contribution?.emptyReturns).toBeUndefined();
    supplier.contribution!.emptyReturns=9;
    advance(drone.until);
    expect(supplier.contribution?.emptyReturns).toBe(10);
    expect(awards()).toContain('Мастер пустого рейса');
    expect(buyer.contribution?.emptyReturns).toBeUndefined();
    advance(state.minute+60);
    expect(state.events.filter(e=>e.message.includes('10 порожних возвратов'))).toHaveLength(1);
  });

  it('reserves on site before pickup and settles only after unloading', () => {
    const { supplier, act, advance, from, to, drone, route } = prepare();
    act(supplier, route);
    expect(warehouseLoad(from)).toBe(4);
    expect(from.stock.steel).toBe(0);
    expect(drone).toMatchObject({ phase: 'pickup', cargo: {} });
    expect(from.reservations?.[drone.id]).toEqual({ steel: 4 });
    advance(drone.pickupAt! - 1);
    expect(warehouseLoad(from)).toBe(4);
    advance(drone.pickupAt!);
    expect(warehouseLoad(from)).toBe(0);
    expect(drone).toMatchObject({ phase: 'outbound', cargo: { steel: 4 } });
    expect(to.stock.steel).toBeUndefined();
    advance(drone.until);
    expect(to.stock.steel).toBe(4);
  });

  it('does not donate a colleague’s stock or reserve a party twice, and releases a cancelled pickup', () => {
    const { state, buyer, supplier, act, advance, from, to, drone, route } = prepare();
    expect(() => act(buyer, route)).toThrow(/владелец завода/);
    act(supplier, route);
    const later = state.drones[1]!;
    act(supplier, { ...route, drone: later.id });
    expect(later).toMatchObject({ phase: 'idle', cargo: {} });
    expect(from.reservations?.[later.id]).toBeUndefined();
    act(supplier, { type: 'cancel-route', drone: later.id });
    const pickup = drone.pickupAt!;
    act(supplier, { type: 'cancel-route', drone: drone.id });
    expect(from.stock.steel).toBe(4);
    expect(from.reservations?.[drone.id]).toBeUndefined();
    advance(pickup);
    expect(drone).toMatchObject({ phase: 'returning', cargo: {}, route: null });
    expect(to.stock.steel).toBeUndefined();
  });

  it('ships a direct order after supplier consent and charges the buyer for freight', () => {
    const { state, buyer, supplier, rival, act, advance, from, to, drone, route } = prepare();
    const order = { type: 'contract', supplier: supplier.id, good: 'steel', quantity: 4, price: 10, hours: 2 } satisfies CampaignCommand;
    expect(() => act(rival, order)).toThrow(/своей фракции/);
    act(buyer, order);
    const contract = state.contracts[0]!;
    expect(contract.to).toBe(to.id);
    expect(from.stock.steel).toBe(4);
    expect(() => act(supplier, { ...route, contract: contract.id })).toThrow(/партию отдельным рейсом/);
    act(supplier, { type: 'world', command: { action: 'reserve-contract', contract: contract.id } });
    expect(from.reservations?.[contract.id]).toEqual({ steel: 4 });
    const fee = estimateTrip(state, drone, from, to).fee;
    act(supplier, { ...route, contract: contract.id });
    expect(buyer.factory.credits).toBe(900 - 40 - fee);
    expect(supplier.factory.credits).toBe(896);
    advance(drone.until);
    expect(supplier.factory.credits).toBe(936);
    expect(contract.accepted).toBe(4);
    expect(supplier.contribution).toMatchObject({ total: { delivered: 4, orders: 1 }, cycles: { 1: { delivered: 4, orders: 1 } } });
    expect(to.stock.steel).toBe(4);
    expect(warehouse(state, hubId('foundry')).stock.steel).toBeUndefined();
  });

  it('keeps the opposing books separate even when the bids and asks cross', () => {
    const { state, supplier, rival, act } = prepare();
    const offer = { action: 'order', side: 'ask', good: 'steel', price: 10, quantity: 4 } as const;
    act(supplier, { type: 'world', command: offer });
    act(rival, { type: 'world', command: { ...offer, side: 'bid', price: 20 } });
    expect(state.world?.trades).toEqual([]);
    expect(state.purchases).toEqual([]);
    expect(campaignView(state, supplier, 1000).world?.orders.map(order => order.side)).toEqual(['ask']);
    expect(campaignView(state, rival, 1000).world?.orders.map(order => order.side)).toEqual(['bid']);
  });

  it('returns an accepted direct shipment to the seller when the order expires in flight', () => {
    const { state, buyer, supplier, act, advance, from, to, drone, route } = prepare();
    act(buyer, { type: 'contract', supplier: supplier.id, good: 'steel', quantity: 4, price: 10, hours: 2 });
    const contract = state.contracts[0]!;
    act(supplier, { type: 'world', command: { action: 'reserve-contract', contract: contract.id } });
    const fee = estimateTrip(state, drone, from, to).fee;
    act(supplier, { ...route, contract: contract.id });
    contract.deadline = drone.pickupAt! + 1;
    advance(drone.until);
    expect(drone).toMatchObject({ phase: 'returning', inboundTo: from.id, cargo: { steel: 4 } });
    expect(to.stock.steel).toBeUndefined();
    expect(buyer.factory.credits).toBe(900 - fee);
    advance(drone.until);
    expect(from.stock.steel).toBe(4);
    expect(contract.accepted).toBe(0);
  });
});
