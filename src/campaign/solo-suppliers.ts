import { TRANSPORT } from './content';
import { parkIsOpen } from './factory-sites';
import { hubId, type CampaignState, type Contract, type Player, type Role } from './model';
import { usesContractReservation } from './reservations';
import { factoryStore, resumeSoloFactory, runSoloCommand } from './solo-factories';
import { estimateTrip, hasRoom } from './transport';

export const soloSuppliers = [
  { id: 'solo-supplier-frames', name: 'Кооператив «Каркас» (ИИ)', role: 'airframe' },
  { id: 'solo-supplier-cells', name: 'Кооператив «Элемент» (ИИ)', role: 'battery' },
  { id: 'solo-supplier-controls', name: 'Кооператив «Импульс» (ИИ)', role: 'controller' },
] as const satisfies readonly { id: string; name: string; role: Role }[];

const supplierIds = new Set<string>(soloSuppliers.map(member => member.id));
const prices: Record<Role, number> = { airframe: 17, battery: 22, controller: 15 };
const lot = 8;

function deliver(state: CampaignState, buyer: Player, supplier: Player, order: Contract): boolean {
  const source = factoryStore(state, supplier);
  const target = state.warehouses.find(store => store.id === (order.to ?? hubId(buyer.faction)));
  if (!target || target.faction !== buyer.faction) return false;
  const stock = usesContractReservation(order) ? source.reservations?.[order.id] : source.stock;
  const available = Math.min(stock?.[order.good] ?? 0, order.quantity - order.accepted);
  if (!available) return false;

  for (const transport of state.drones.filter(drone => drone.faction === buyer.faction && drone.phase === 'idle' && !drone.route).reverse()) {
    const cargo = { [order.good]: Math.min(available, TRANSPORT[transport.vehicle ?? 'cargo'][1]) };
    const trip = estimateTrip(state, transport, source, target);
    // Generic hub orders ask the supplier to pay shipping, named and project orders bill their requester.
    const payer = order.requestedSupplier || order.project ? buyer : supplier;
    if (!trip.inRange || !trip.home || (trip.home.stock.fuel ?? 0) < trip.fuel || payer.factory.credits < trip.fee
      || !hasRoom(target, cargo) || state.minute + trip.minutes >= order.deadline) continue;
    if (runSoloCommand(state, supplier, { type: 'route', drone: transport.id, from: source.id, to: target.id, cargo,
      contract: order.id, repeat: false, batteryBelow: null })) return true;
  }
  return false;
}

function respondToContracts(state: CampaignState, player: Player, suppliers: readonly Player[]): void {
  const orders = state.contracts.filter(order => order.buyer === player.id && order.faction === player.faction
    && order.deadline > state.minute && order.accepted < order.quantity);
  const dispatching = state.drones.some(drone => drone.faction === player.faction && drone.route && supplierIds.has(drone.route.operator));
  for (const order of orders.sort((a, b) => a.deadline - b.deadline)) {
    if (order.supplier) {
      const supplier = suppliers.find(member => member.id === order.supplier);
      if (!dispatching && supplier && deliver(state, player, supplier, order)) return;
      continue;
    }
    const candidate = suppliers.find(member => (!order.requestedSupplier || order.requestedSupplier === member.id)
      && (factoryStore(state, member).stock[order.good] ?? 0) >= order.quantity);
    if (candidate) runSoloCommand(state, candidate, { type: 'world', command: { action: 'reserve-contract', contract: order.id } });
  }
}

function tradeAtMarkets(state: CampaignState, player: Player, suppliers: readonly Player[]): void {
  const world = state.world!;
  const orders = world.orders.filter(order => order.member === player.id);
  for (const order of orders) {
    if (order.side === 'bid') {
      const supplier = suppliers.find(member => member.role === order.good && order.price >= prices[member.role]
        && (factoryStore(state, member).stock[order.good] ?? 0) > 0);
      if (supplier) {
        const quantity = Math.min(order.amount, lot, factoryStore(state, supplier).stock[order.good] ?? 0);
        runSoloCommand(state, supplier, { type: 'world', command: { action: 'order', side: 'ask', market: order.market,
          good: order.good, price: prices[supplier.role], quantity } });
      }
    } else {
      const buyer = suppliers.find(member => order.price <= 30 && member.role !== order.good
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
    const stock = factoryStore(state, supplier).stock[supplier.role] ?? 0;
    if (stock < lot) continue;
    runSoloCommand(state, supplier, { type: 'world', command: { action: 'order', side: 'ask', market: localPark.id,
      good: supplier.role, price: prices[supplier.role], quantity: lot } });
  }
}

export function runSoloSuppliers(state: CampaignState, player: Player): void {
  const suppliers = state.players.filter(member => supplierIds.has(member.id) && member.faction === player.faction);
  for (const member of suppliers) resumeSoloFactory(state, member);
  respondToContracts(state, player, suppliers);
  tradeAtMarkets(state, player, suppliers);
}
