import { advanceDrone, applyCampaignCommand, receivePurchases } from './engine';
import { runFactoryMinute } from './factory';
import { settleContract } from './market';
import { factoryId, hubId, warehouseLoad, type CampaignCommand, type CampaignState, type Player } from './model';
import { factoryStore } from './solo-factories';
import { batteryInputs, candidateFor, lithiumPerBattery, sharedLithium, supplierIds } from './solo-orders';
import { rivalDecisionMinutes } from './solo-rival';
import { runSoloSuppliers } from './solo-suppliers';

export type SoloOrder = Extract<CampaignCommand, { type: 'contract' }>;
export interface SoloQuote {
  quantity: number;
  stock: number;
  reserved: number;
  reason: string;
  minutes?: number;
  lithium?: number;
  inboundFee?: number;
  deliveryFee?: number;
}

// Rehearse production, reservations, docking and charges on a private copy. The
// strategic map and the human's factory are held fixed, not advanced by a quote.
function rehearse(original: CampaignState, buyer: Player, supplier: Player, command: SoloOrder) {
  const state = structuredClone(original);
  const player = state.players.find(member => member.id === buyer.id)!;
  const maker = state.players.find(member => member.id === supplier.id)!;
  const source = factoryStore(state, maker);
  applyCampaignCommand(state, player, command, state.startedAt! + state.minute * 60000);
  const order = state.contracts.at(-1)!;
  const fleet = state.drones.filter(drone => drone.faction === player.faction);
  const producers = state.players.filter(member => supplierIds.has(member.id) && member.faction === player.faction
    && (member.id === maker.id || state.contracts.some(other => other.deadline > state.minute && !other.supplier
      && (other.requestedSupplier === member.id || !other.requestedSupplier && other.good === member.role))));
  let reason = 'Срок слишком короткий для сборки и доставки';
  for (state.minute++; state.minute < order.deadline; state.minute++) {
    const day = new Date(state.startedAt! + state.minute * 60000).toISOString().slice(0, 10);
    for (const member of producers) {
      if (state.contracts.some(entry => entry.faction === player.faction && !entry.supplier
        && entry.deadline > state.minute && entry.good === member.role && entry.accepted < entry.quantity))
        runFactoryMinute(member, factoryStore(state, member), day, state);
    }
    receivePurchases(state);
    for (const drone of fleet) advanceDrone(state, drone);
    if (order.accepted === command.quantity) {
      return { quantity: order.accepted, minutes: state.minute - original.minute, reason: '',
        deliveryFee: order.cooperative?.deliveryFee,
        lithium: order.cooperative?.lithium, inboundFee: order.cooperative?.freight };
    }
    for (const other of state.contracts) {
      if (other.faction === player.faction && other.deadline === state.minute) settleContract(state, other);
    }
    if (state.minute % rivalDecisionMinutes) continue;
    const committed = !!order.supplier;
    runSoloSuppliers(state, player);
    const flight = fleet.find(drone => drone.route?.contract === order.id);
    const status = order.cooperative?.status;
    if (status) reason = 'Прогноз к сроку · ' + status;
    if (flight || order.supplier) {
      if (!committed && order.supplier) reason = 'Не осталось времени на рейс после сборки';
      continue;
    }
    if (maker.factory.isPaused || maker.role !== command.good) {
      reason = maker.factory.isPaused ? 'Завод кооператива на паузе' : 'Кооператив не производит этот товар';
      break;
    }
    if (command.good === 'battery' && !state.purchases.some(item => !item.good || item.good === 'lithium')
      && !sharedLithium(state, maker).length && !fleet.some(drone => drone.route?.cargo.lithium || drone.cargo.lithium)) {
      const remaining = batteryInputs(state, maker);
      if (remaining.units + remaining.inbound < lithiumPerBattery && (source.stock.battery ?? 0) < command.quantity) break;
    }
  }
  return { quantity: 0, reason };
}

export function quoteSoloOrder(state: CampaignState, player: Player, command: SoloOrder): SoloQuote {
  const empty = { quantity: 0, stock: 0, reserved: 0 };
  if (!state.world || state.ended || state.startedAt === null) return { ...empty, reason: 'Кампания не запущена' };
  if (![command.quantity, command.hours, command.price].every(n => Number.isSafeInteger(n) && n > 0)
    || command.hours > 24 || command.price > 1000 || command.quantity > 150 || command.good === 'drone')
    return { ...empty, reason: 'Проверьте товар, объём, срок и цену' };
  const suppliers = state.players.filter(member => member.faction === player.faction && supplierIds.has(member.id));
  const supplier = candidateFor(state, suppliers, { buyer: player.id, good: command.good,
    quantity: command.quantity, requestedSupplier: command.supplier });
  if (!supplier) return { ...empty, reason: 'Нет кооператива с таким товаром' };
  const store = factoryStore(state, supplier);
  const targetId = command.supplier ? factoryId(player.id) : hubId(player.faction);
  const target = state.warehouses.find(entry => entry.id === targetId && entry.faction === player.faction);
  if (!target) return { ...empty, reason: 'Склад назначения недоступен' };
  const stock = store.stock[command.good] ?? 0;
  const reserved = Object.values(store.reservations ?? {}).reduce((sum, cargo) => sum + (cargo[command.good] ?? 0), 0);
  const room = target.capacity - warehouseLoad(target);
  const funds = Math.floor(player.factory.credits / command.price);
  let high = Math.min(command.quantity, store.capacity, funds, room);
  let reason = high < command.quantity ? high === funds ? 'Не хватает кредитов на товар' : 'Недостаточно места на складе' : '';
  if (supplier.role !== command.good && high > stock) {
    high = stock;
    reason = 'Кооператив не производит этот товар';
  }
  // Bound the search by accessible physical material. A scheduled delivery or
  // expiring reservation may change this ceiling, so let the replay resolve it.
  if (command.good === 'battery' && supplier.role === 'battery' && !reserved
    && !state.purchases.some(item => !item.good || item.good === 'lithium')
    && !state.drones.some(drone => drone.faction === player.faction && (drone.route?.cargo.lithium || drone.cargo.lithium || drone.cargo.battery))) {
    const shared = sharedLithium(state, supplier).reduce((sum, source) => sum + source.stock.lithium!, 0);
    const units = batteryInputs(state, supplier).units + shared;
    if (stock + Math.floor(units / lithiumPerBattery) < high) {
      reason = 'Не хватает лития · ' + ((command.quantity - stock) * lithiumPerBattery - units) + ' ед. Пополните хаб или склад месторождения.';
      high = stock + Math.floor(units / lithiumPerBattery);
    }
  }
  if (!state.drones.some(drone => drone.faction === player.faction && !drone.route?.repeat
    && (drone.phase === 'idle' && !drone.route || drone.until < state.minute + command.hours * 60))) {
    return { quantity: 0, stock, reserved, reason: 'Нет свободного транспорта до срока заказа' };
  }
  let best: SoloQuote = { quantity: 0, stock, reserved, reason };
  // Always verify a proposed reduction with its own escrow, collateral and trips.
  let trial = high;
  while (best.quantity < high) {
    const result = rehearse(state, player, supplier, { ...command, quantity: trial });
    if (result.quantity) best = { ...result, stock, reserved };
    else {
      reason ||= result.reason;
      high = trial - 1;
    }
    trial = Math.ceil((high + best.quantity) / 2);
  }
  return { ...best, reason };
}
