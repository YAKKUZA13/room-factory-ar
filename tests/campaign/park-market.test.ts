import { describe, expect, it } from 'vitest';
import { parseCampaignCommand } from '../../server/campaign-validation';
import { advanceCampaign, applyCampaignCommand, campaignView, createCampaign, joinCampaign, warehouse } from '../../src/campaign/engine';
import { ensureParkDepots } from '../../src/campaign/factory-sites';
import { closeInactiveParkOrders } from '../../src/campaign/market';
import { factoryId, warehouseLoad, type CampaignCommand, type Player } from '../../src/campaign/model';
import { reserveCargo } from '../../src/campaign/reservations';
import { estimateTrip } from '../../src/campaign/transport';

const start = 1_000;

function campaign() {
  const state = createCampaign();
  const buyer = joinCampaign(state, 'buyer', 'Покупатель', 'foundry', 'airframe');
  const seller = joinCampaign(state, 'seller', 'Поставщик', 'foundry', 'controller');
  const rival = joinCampaign(state, 'rival', 'Соперник', 'relay', 'battery');
  const parks = state.warehouses.filter(store => store.park !== undefined && store.faction === 'foundry');
  const sellerStore = warehouse(state, factoryId(seller.id));
  const buyerStore = warehouse(state, factoryId(buyer.id));
  const act = (player: Player, command: CampaignCommand) => applyCampaignCommand(state, player, command, start + state.minute * 1000);
  const order = (player: Player, side: 'ask' | 'bid', market: string | undefined, quantity: number, price: number) => act(player,
    parseCampaignCommand({ type: 'world', command: { action: 'order', side, market, good: 'steel', quantity, price } }));
  const advance = (minute: number) => advanceCampaign(state, start + minute * 1000, 1000);
  act(buyer, { type: 'start' });
  return { state, buyer, seller, rival, parks, sellerStore, buyerStore, act, order, advance };
}

describe('physical markets and staging warehouses', () => {
  it('partitions the book by park, reserves real stock and pays only after delivery to the buyer', () => {
    const { state, buyer, seller, rival, parks, sellerStore, buyerStore, act, order, advance } = campaign();
    const [first, second] = parks;
    sellerStore.stock.steel = 6;
    order(seller, 'ask', first!.id, 6, 10);
    const ask = state.world!.orders[0]!;
    expect(sellerStore.reservations?.[ask.id]?.steel).toBe(6);
    expect(warehouseLoad(sellerStore)).toBe(6);
    expect(() => order(rival, 'bid', first!.id, 4, 12)).toThrow('Рынок промпарка недоступен');
    order(buyer, 'bid', undefined, 1, 12);
    order(buyer, 'bid', second!.id, 2, 12);
    expect(state.contracts).toHaveLength(0);
    for (const bid of state.world!.orders.filter(entry => entry.side === 'bid')) {
      act(buyer, { type: 'world', command: { action: 'cancel-order', order: bid.id } });
    }
    expect(buyer.factory.credits).toBe(900);

    order(buyer, 'bid', first!.id, 4, 12);
    const contract = state.contracts[0]!;
    expect(contract).toMatchObject({ buyer: buyer.id, supplier: seller.id, requestedSupplier: seller.id, to: buyerStore.id, quantity: 4, price: 10 });
    expect(state.world!.orders).toHaveLength(1);
    expect(sellerStore.reservations?.[ask.id]?.steel).toBe(2);
    expect(sellerStore.reservations?.[contract.id]?.steel).toBe(4);
    expect(seller.factory.credits).toBe(900);
    expect(buyer.factory.credits).toBe(860);
    expect(state.purchases).toHaveLength(0);
    const drone = state.drones[0]!;
    const fee = estimateTrip(state, drone, sellerStore, buyerStore).fee;
    act(seller, { type: 'route', drone: drone.id, from: sellerStore.id, to: buyerStore.id,
      cargo: { steel: 4 }, contract: contract.id, repeat: false, batteryBelow: null });
    expect(seller.factory.credits).toBe(900);
    expect(buyer.factory.credits).toBe(860 - fee);
    advance(drone.until);
    expect(contract.accepted).toBe(4);
    expect(seller.factory.credits).toBe(940);
    expect(buyerStore.stock.steel).toBe(4);
    act(seller, { type: 'world', command: { action: 'cancel-order', order: ask.id } });
    expect(sellerStore.stock.steel).toBe(2);
  });

  it('transfers a staged park warehouse and releases unfilled sale and purchase reserves on loss', () => {
    const { state, buyer, seller, rival, parks, sellerStore, act, order } = campaign();
    const market = parks.find(store => state.world!.sectors[store.sector]!.kind !== 'base')!;
    expect(parks).toHaveLength(8);
    market.stock.ore = 9;
    expect(reserveCargo(market, 'pending-route', { ore: 3 })).toBe(true);
    sellerStore.stock.steel = 2;
    order(seller, 'ask', market.id, 2, 20);
    order(buyer, 'bid', market.id, 2, 10);
    expect(buyer.factory.credits).toBe(880);
    state.world!.sectors[market.sector]!.owner = 'relay';
    ensureParkDepots(state);
    closeInactiveParkOrders(state);
    ensureParkDepots(state);
    expect(state.warehouses.filter(store => store.park !== undefined)).toHaveLength(16);
    expect(market.faction).toBe('relay');
    expect(market.stock.ore).toBe(9);
    expect(campaignView(state, buyer, 1000).warehouses).not.toContain(market);
    expect(campaignView(state, rival, 1000).warehouses).toContain(market);
    expect(sellerStore.stock.steel).toBe(2);
    expect(buyer.factory.credits).toBe(900);
    expect(state.world!.orders).toHaveLength(0);
    expect(() => act(buyer, { type: 'route', drone: state.drones[0]!.id, from: market.id, to: factoryId(buyer.id),
      cargo: { ore: 1 }, contract: null, repeat: false, batteryBelow: null })).toThrow('другой фракции');
  });
});
