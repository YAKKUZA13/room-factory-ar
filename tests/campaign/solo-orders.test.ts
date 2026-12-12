import { describe, expect, it } from 'vitest';
import { applyCampaignCommand, campaignView, joinCampaign, warehouse } from '../../src/campaign/engine';
import { factoryId, hubId, type CampaignCommand, type CampaignState } from '../../src/campaign/model';
import { reserveCargo } from '../../src/campaign/reservations';
import { advanceSoloCampaign, createSoloAccess, newSoloCampaign } from '../../src/campaign/solo';
import { quoteSoloOrder } from '../../src/campaign/solo-quote';
import { orderProgress } from '../../src/campaign/solo-order-ui';

const supplier = 'solo-supplier-cells';
const buy = (quantity: number, hours = 6) => ({ type: 'contract', supplier, good: 'battery', quantity, price: 32, hours } as const);

function setup() {
  const state = newSoloCampaign();
  const player = state.players[0]!;
  const maker = state.players.find(member => member.id === supplier)!;
  const source = warehouse(state, factoryId(supplier));
  const destination = warehouse(state, factoryId(player.id));
  const hub = warehouse(state, hubId(player.faction));
  const fleet = state.drones.filter(drone => drone.faction === player.faction);
  const act = (command: CampaignCommand, user = player) => applyCampaignCommand(state, user, command, 1000 + state.minute * 60000);
  const advance = (minute: number) => advanceSoloCampaign(state, 1000 + minute * 60000, 60000, minute);
  const quote = (quantity: number, hours?: number) => quoteSoloOrder(state, player, buy(quantity, hours));
  act({ type: 'start' });
  return { state, player, source, maker, destination, hub, fleet, act, advance, quote };
}

describe('solo cooperative orders', () => {
  it.each([[5,42,0],[6,48,2]])('delivers %i batteries with real stock, escrow, freight and collateral', (quantity, eta, lithium) => {
    const { state, player, source, maker, destination, hub, fleet, act, advance, quote } = setup();
    const before = JSON.stringify(state);
    expect(quote(quantity, 1)).toMatchObject({ quantity, minutes: eta, lithium, deliveryFee: 3, inboundFee: lithium ? 3 : 0 });
    expect(JSON.stringify(state)).toBe(before);
    act(buy(quantity));
    const order = state.contracts[0]!;
    expect(player.factory.credits).toBe(900 - 32 * quantity);
    advance(6);
    expect(hub.stock.lithium).toBe(12 - lithium);
    expect(order.supplier).toBeUndefined();
    expect(maker.factory.credits).toBe(900 - (lithium ? 3 : 0));
    advance(eta - 18);
    expect(source.reservations?.[order.id]).toEqual({ battery: quantity });
    expect(maker.produced.battery).toBe(quantity);
    advance(eta - 1);
    expect(order.accepted).toBe(0);
    expect(destination.stock.battery).toBeUndefined();
    advance(eta);
    expect(destination.stock.battery).toBe(quantity);
    expect(order.accepted).toBe(quantity);
    expect(player.factory.credits).toBe(900 - quantity * 32 - 3);
    expect(maker.factory.credits).toBe(900 + quantity * 32 - (lithium ? 3 : 0) - Math.ceil(quantity * 3.2));
    advance(90);
    expect(hub.stock.lithium).toBe(12 - lithium);
    expect(fleet.every(drone => !drone.route)).toBe(true);
    expect(fleet.reduce((total, drone) => total + drone.trips, 0)).toBe(lithium ? 2 : 1);
  });

  it('prevents a stale six-unit debit and leaves private and rival lithium alone', async () => {
    const { state, hub, destination, quote } = setup();
    expect(quote(6).quantity).toBe(6);
    hub.stock.lithium = 0;
    destination.stock.lithium = 12;
    warehouse(state, hubId('relay')).stock.lithium = 200;
    expect(quote(6)).toMatchObject({ quantity: 5, reason: expect.stringMatching(/лития/) });
    let raw = JSON.stringify(state);
    const access = createSoloAccess({ getItem: () => raw, setItem: (_, value) => { raw = value; } }, () => 1000);
    await expect(access.send(buy(6))).rejects.toThrow('5 из 6');
    const view = await access.read();
    expect(view.player.factory.credits).toBe(900);
    expect(view.contracts).toEqual([]);
    expect((await access.send(buy(5))).player.factory.credits).toBe(740);
    expect((JSON.parse(raw) as CampaignState).warehouses.find(entry => entry.id === destination.id)?.stock.lithium).toBe(12);
  });

  it('uses only unreserved stock at a controlled park when the hub is empty', () => {
    const { state, player, hub, quote, act, advance, destination } = setup();
    hub.stock.lithium = 0;
    const park = state.warehouses.find(store => store.park === 0 && store.faction === player.faction)!;
    park.stock.lithium = 6;
    reserveCargo(park, 'other-job', { lithium:4 });
    expect(quote(7)).toMatchObject({ quantity:6, lithium:2 });
    act(buy(6));
    advance(80);
    expect(park.stock.lithium).toBe(0);
    expect(park.reservations?.['other-job']).toEqual({ lithium:4 });
    expect(destination.stock.battery).toBe(6);
    expect(state.world!.technologies.foundry).toEqual(['metallurgy','chemistry','machining']);
  });

  it('accounts for a busy fleet, scheduled availability and the exclusive deadline', () => {
    const { fleet, quote, player } = setup();
    for (const drone of fleet) { drone.phase = 'charging'; drone.until = 90; }
    expect(quote(6,1)).toMatchObject({ quantity: 0, reason: expect.stringMatching(/транспорт/) });
    fleet[0]!.until = 48;
    expect(quote(5,1).quantity).toBe(0);
    fleet[0]!.until = 42;
    expect(quote(5,1)).toMatchObject({ quantity: 5, minutes: 54 });
    player.factory.credits = 160;
    expect(quote(5,1).quantity).toBe(4);
  });

  it('protects two buyers in arrival order and does not sell an unfinished lot on the exchange', () => {
    const { state, player, maker, hub, act, advance, destination } = setup();
    const second = joinCampaign(state, 'other-buyer', 'Сосед', player.faction, 'airframe');
    act(buy(6));
    act(buy(5), second);
    act({ type: 'world', command: { action: 'order', side: 'bid', good: 'battery', quantity: 5, price: 22 } });
    advance(24);
    expect(state.contracts.slice(0,2).every(order => !order.supplier)).toBe(true);
    expect(state.world!.orders.find(order => order.member === player.id)?.amount).toBe(5);
    advance(120);
    expect(state.contracts.slice(0,2).map(order => order.accepted)).toEqual([6,5]);
    expect(maker.produced.battery).toBe(11);
    expect(hub.stock.lithium).toBe(0);
    expect(destination.stock.battery).toBe(6);
    expect(warehouse(state, factoryId(second.id)).stock.battery).toBe(5);
    expect(state.world!.orders.find(order => order.member === player.id)?.amount).toBe(5);
  });

  it('excludes the cooperative’s previous market lot and only orders the missing material', () => {
    const { state, player, hub, act, advance, maker, source, quote } = setup();
    advance(30);
    const market = state.warehouses.find(store => store.park === 0 && store.faction === player.faction)!;
    act({ type: 'world', command: { action: 'order', side: 'ask', market: market.id, good: 'battery', quantity: 3, price: 22 } }, maker);
    expect(quote(3)).toMatchObject({ quantity: 3, stock: 2, reserved: 3, lithium: 2 });
    act(buy(3));
    advance(90);
    expect(hub.stock.lithium).toBe(10);
    expect(state.contracts[0]?.accepted).toBe(3);
    expect(Object.values(source.reservations!)).toEqual([{ battery: 3 }]);
  });

  it('keeps a full open lot reserved for the hub and bills the supplier', () => {
    const { state, player, maker, hub, source, act, advance } = setup();
    act({ ...buy(5), supplier: undefined });
    advance(24);
    const order = state.contracts[0]!;
    expect(source.reservations?.[order.id]).toEqual({ battery: 5 });
    advance(60);
    expect(order.accepted).toBe(5);
    expect(hub.stock.battery).toBe(5);
    expect(player.factory.credits).toBe(740);
    expect(maker.factory.credits).toBe(900 + 160 - 16 - 3);
  });

  it.each([6,42])('respects manual recall at minute %i and never pays for a duplicate flight', minute => {
    const { state, player, hub, fleet, source, act, advance } = setup();
    act(buy(6, 2));
    advance(minute);
    const drone = fleet.find(asset => asset.phase === 'outbound')!;
    act({ type: 'world', command: { action: 'recall', vehicle: drone.id } });
    advance(90);
    expect(state.contracts[0]?.cooperative?.status).toMatch(/прерван/);
    expect(state.contracts[0]?.accepted).toBe(0);
    expect(fleet.every(asset => !asset.route)).toBe(true);
    expect(fleet.reduce((sum, asset) => sum + asset.trips, 0)).toBe(minute === 6 ? 1 : 2);
    advance(120);
    expect(hub.stock.lithium).toBe(minute === 6 ? 12 : 10);
    expect(source.stock.battery).toBe(minute === 6 ? 5 : 6);
    expect(player.factory.credits).toBe(minute === 6 ? 900 : 897);
  });

  it('reloads in flight without a second trip, reservation or payment', async () => {
    const { state } = setup();
    let raw = JSON.stringify(state);
    let time = 1000;
    const open = () => createSoloAccess({ getItem: () => raw, setItem: (_, value) => { raw = value; } }, () => time, 1);
    await open().send(buy(6));
    for (const minute of [6, 6, 12, 30, 36, 36, 48, 48, 70]) {
      time = 1000 + minute;
      const view = await open().read();
      expect(view.warehouses.find(store => store.id === hubId('foundry'))?.stock.lithium).toBe(10);
      expect(view.contracts).toHaveLength(1);
      expect(view.player.factory.credits).toBe(minute < 36 ? 708 : 705);
      expect(view.contracts[0]?.accepted).toBe(minute < 48 ? 0 : 6);
    }
  });

  it('reports an unexpected delay and refunds the unaccepted escrow only once', () => {
    const { state, destination, player, source, quote, act, advance } = setup();
    expect(quote(6, 1).quantity).toBe(6);
    act(buy(6, 1));
    advance(42);
    destination.stock.ore = destination.capacity;
    advance(54);
    const order = state.contracts[0]!;
    const status = () => orderProgress(campaignView(state, player, 1), order);
    expect(status()).toMatch(/Освободите место.*192 кр/);
    expect(player.factory.credits).toBe(705);
    advance(60);
    expect(status()).toContain('Возвращено за неполученный товар · 192 кр.');
    expect(player.factory.credits).toBe(897);
    advance(90);
    expect(player.factory.credits).toBe(897);
    expect(source.stock.battery).toBe(6);
    expect(order.accepted).toBe(0);
  });
});
