import { SOLO_BUY_LIMIT } from './content';
import { parkIsOpen } from './factory-sites';
import type { CampaignState, Good, Player, Role } from './model';
import { respondToContracts, supplierIds } from './solo-orders';
import { factoryStore, resumeSoloFactory, runSoloCommand } from './solo-factories';

export { soloSuppliers } from './solo-orders';

const prices: Record<Role, number> = { airframe: 17, battery: 22, controller: 15 };
const lot = 8;

function tradeAtMarkets(state: CampaignState, player: Player, suppliers: readonly Player[],
  marketStock: (supplier: Player, good: Good) => number): void {
  const world = state.world!;
  const orders = world.orders.filter(order => order.member === player.id);
  for (const order of orders) {
    if (order.side === 'bid') {
      const supplier = suppliers.find(member => member.role === order.good && order.price >= prices[member.role]
        && marketStock(member, order.good) > 0);
      if (supplier) {
        const quantity = Math.min(order.amount, lot, marketStock(supplier, order.good));
        runSoloCommand(state, supplier, { type: 'world', command: { action: 'order', side: 'ask', market: order.market,
          good: order.good, price: prices[supplier.role], quantity } });
      }
    } else {
      const buyer = suppliers.find(member => order.price <= SOLO_BUY_LIMIT && member.role !== order.good
        && member.factory.credits >= order.price && (factoryStore(state, member).stock[order.good] ?? 0) < lot
        && !world.orders.some(ask => ask.side === 'ask' && ask.market === order.market && ask.faction === order.faction
          && ask.good === order.good && ask.price <= order.price && ask.member !== player.id && ask.member !== member.id)
        && !state.contracts.some(contract => contract.buyer === member.id && contract.good === order.good
          && contract.accepted < contract.quantity && contract.deadline > state.minute));
      if (buyer) {
        const quantity = Math.min(order.amount, lot, Math.floor(buyer.factory.credits / order.price));
        runSoloCommand(state, buyer, { type: 'world', command: { action: 'order', side: 'bid', market: order.market,
          good: order.good, price: order.price, quantity } });
      }
    }
  }

  const localPark = state.warehouses.find(store => store.sector === factoryStore(state, player).sector
    && store.park === 0 && parkIsOpen(state, store, player.faction));
  if (!localPark) return;
  for (const supplier of suppliers) {
    if (world.orders.some(order => order.member === supplier.id && order.side === 'ask')) continue;
    const stock = marketStock(supplier, supplier.role);
    if (stock < lot) continue;
    runSoloCommand(state, supplier, { type: 'world', command: { action: 'order', side: 'ask', market: localPark.id,
      good: supplier.role, price: prices[supplier.role], quantity: lot } });
  }
}

export function runSoloSuppliers(state: CampaignState, player: Player): void {
  const suppliers = state.players.filter(member => supplierIds.has(member.id) && member.faction === player.faction);
  for (const member of suppliers) resumeSoloFactory(state, member);
  const marketStock = respondToContracts(state, player, suppliers);
  tradeAtMarkets(state, player, suppliers, marketStock);
}
