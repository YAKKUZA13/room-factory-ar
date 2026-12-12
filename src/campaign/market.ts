import { ITEM_LABELS } from '../core/recipes';
import { EXCHANGE_DELIVERY_MINUTES } from './content';
import { parkIsOpen } from './factory-sites';
import { factoryId, hubId, warehouseLoad, type CampaignState, type Contract, type Player, type Warehouse } from './model';
import { municipalOffer } from './municipal';
import { projectWarehouse } from './projects';
import { moveReservedCargo, releaseOrderReservation, releaseReservation, reserveCargo, usesContractReservation } from './reservations';
import { hasMaterials, recordAchievement, transferMaterials, type WorldCommand } from './world-model';

export class WorldError extends Error {}
export function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new WorldError(message);
}
export function warehouseFor(state: CampaignState, id: string): Warehouse {
  const warehouse = state.warehouses.find(store => store.id === id);
  check(warehouse, 'Склад не найден.');
  return warehouse;
}
export function publish(state: CampaignState, message: string, faction: Player['faction'] | null = null): void {
  state.events.push({ minute: state.minute, faction, message });
  if (state.events.length > 200) state.events.shift();
}

export function operationalMarket(state: CampaignState, player: Player, command: WorldCommand): boolean {
  const world = state.world!;
  const store = warehouseFor(state, factoryId(player.id));
  const hub = warehouseFor(state, hubId(player.faction));
  switch (command.action) {
    case 'order': {
      check(world.orders.filter(order => order.member === player.id).length < 20, 'Открыто двадцать заявок.');
      const market = command.market === undefined ? undefined : warehouseFor(state, command.market);
      if (market) check(parkIsOpen(state, market, player.faction) && store.faction === player.faction, 'Рынок промпарка недоступен.');
      if (market) check(command.quantity <= store.capacity, 'Партия превышает вместимость заводского склада.');
      const cost = command.price * command.quantity;
      const id = `Б-${state.nextId}`;
      if (command.side === 'bid') {
        check(player.factory.credits >= cost, 'Недостаточно денег для резерва покупки.');
        player.factory.credits -= cost;
      } else if (market) {
        check(reserveCargo(store, id, { [command.good]: command.quantity }), 'На заводском складе не хватает товара.');
      } else {
        check(hasMaterials(store.stock, { [command.good]: command.quantity }), 'На заводском складе не хватает товара.');
        transferMaterials(store.stock, { [command.good]: command.quantity }, -1);
      }
      state.nextId++;
      world.orders.push({ id, member: player.id, faction: player.faction, side: command.side,
        good: command.good, price: command.price, amount: command.quantity, ...(market ? { market: market.id } : {}) });
      clearBook(state);
      return true;
    }
    case 'cancel-order': {
      const index = world.orders.findIndex(order => order.id === command.order && order.member === player.id);
      const order = world.orders[index];
      check(order, 'Ваша заявка не найдена.');
      if (order.side === 'bid') player.factory.credits += order.price * order.amount;
      else if (order.market) releaseReservation(store, order.id);
      else {
        check(warehouseLoad(store) + order.amount <= store.capacity, 'На заводском складе нет места для возврата товара.');
        transferMaterials(store.stock, { [order.good]: order.amount }, 1);
      }
      world.orders.splice(index, 1);
      return true;
    }
    case 'investment':
      check(player.factory.credits >= command.quantity, 'Недостаточно кредитов для инвестиции.');
      player.factory.credits -= command.quantity;
      world.treasury[player.faction] += command.quantity;
      publish(state, `${player.name} пополнил промышленный фонд на ${command.quantity} кр.`, player.faction);
      return true;
    case 'funding': {
      check(world.treasury[player.faction] >= command.quantity, 'В казне недостаточно средств.');
      world.treasury[player.faction] -= command.quantity;
      player.factory.credits += command.quantity;
      return true;
    }
    case 'loan':
      check(!world.loans.some(loan => loan.player === player.id), 'Сначала погасите действующий кредит.');
      check(world.treasury[player.faction] >= command.quantity, 'В фонде недостаточно средств.');
      world.treasury[player.faction] -= command.quantity;
      player.factory.credits += command.quantity;
      world.loans.push({ player: player.id, amount: Math.ceil(command.quantity * 1.15), due: state.minute + 24 * 60 });
      return true;
    case 'repay': {
      const loan = world.loans.find(entry => entry.player === player.id);
      check(loan && player.factory.credits >= loan.amount, 'Нет кредита к оплате или недостаточно средств.');
      player.factory.credits -= loan.amount;
      world.treasury[player.faction] += loan.amount;
      world.loans = world.loans.filter(entry => entry !== loan);
      return true;
    }
    case 'reserve-contract': {
      const contract = state.contracts.find(entry => entry.id === command.contract && entry.faction === player.faction
        && entry.buyer !== player.id && !entry.supplier && !entry.accepted && entry.deadline > state.minute
        && (!entry.requestedSupplier || entry.requestedSupplier === player.id));
      check(contract, 'Это обязательство уже принято либо контракт завершён.');
      if (contract.project) {
        check(projectWarehouse(state, player.faction, contract.project)?.id === contract.to, 'Стройплощадка заказа недоступна.');
      }
      const collateral = Math.ceil(contract.quantity * contract.price / 10);
      check(player.factory.credits >= collateral, 'Недостаточно денег для обеспечения поставки.');
      if (usesContractReservation(contract)) {
        check(reserveCargo(store, contract.id, { [contract.good]: contract.quantity }), 'Для подтверждения заказа нужна вся партия на складе.');
      }
      player.factory.credits -= collateral;
      contract.supplier = player.id;
      contract.collateral = collateral;
      publish(state, `${player.name} принял обязательство по контракту ${contract.id}.`, player.faction);
      return true;
    }
    case 'insurance': {
      const contract = state.contracts.find(entry => entry.id === command.contract && entry.buyer === player.id
        && entry.deadline > state.minute && entry.accepted === 0 && !!entry.collateral && !!entry.supplier);
      check(contract && !world.policies.some(policy => policy.contract === contract.id), 'Можно один раз застраховать личный заказ с залогом поставщика.');
      const payout = contract.collateral!;
      const premium = Math.ceil(payout / 2);
      check(player.factory.credits >= premium && world.treasury[player.faction] >= payout - premium, 'Недостаточно средств для страхового резерва.');
      player.factory.credits -= premium;
      world.treasury[player.faction] += premium - payout;
      world.policies.push({ player: player.id, contract: contract.id, payout });
      return true;
    }
    case 'municipal-order': {
      const { good, quantity, price, season, cycle, deadline, freightAllowance, active, claimed, introductory, funded } = municipalOffer(state, player);
      check(command.cycle === cycle && command.season === season, 'Предложение устарело. Проверьте условия нового цикла.');
      check(active, 'Муниципальные заказы доступны в активной кампании.');
      check(!claimed, 'Ваш завод уже принял муниципальный заказ в этом цикле.');
      check(funded, 'Муниципальный бюджет этого цикла исчерпан.');
      const id = `М-${state.nextId}`;
      check(store.faction === player.faction && reserveCargo(store, id, { [good]: quantity }), 'Нужна готовая партия на вашем складе.');
      state.nextId++;
      state.contracts.push({ id, buyer: `municipal-${player.faction}`, faction: player.faction, good, quantity, price,
        accepted: 0, deadline, to: hub.id, supplier: player.id, municipal: { cycle, freightAllowance, freightSpent: 0, ...(introductory ? { introductory } : {}) } });
      publish(state, `Муниципальный заказ ${id} · ${ITEM_LABELS[good]} × ${quantity} в «${hub.label}».`, player.faction);
      return true;
    }
    default: return false;
  }
}

function clearBook(state: CampaignState): void {
  const world = state.world!;
  const sellers = world.orders.filter(order => order.side === 'ask').sort((a, b) => a.price - b.price);
  const buyers = world.orders.filter(order => order.side === 'bid').sort((a, b) => b.price - a.price);
  for (const bid of buyers) {
    for (const ask of sellers) {
      if (!bid.amount) break;
      if (!ask.amount || ask.faction !== bid.faction || ask.market !== bid.market || ask.member === bid.member || ask.good !== bid.good || ask.price > bid.price) continue;
      const buyer = state.players.find(player => player.id === bid.member)!;
      const seller = state.players.find(player => player.id === ask.member)!;
      const amount = Math.min(ask.amount, bid.amount);
      const price = ask.price;
      if (bid.market) {
        const market = state.warehouses.find(store => store.id === bid.market);
        const source = state.warehouses.find(store => store.id === factoryId(seller.id));
        const destination = state.warehouses.find(store => store.id === factoryId(buyer.id));
        if (!market || !parkIsOpen(state, market, bid.faction) || source?.faction !== bid.faction || destination?.faction !== bid.faction) continue;
        const id = `Т-${state.nextId}`;
        if (!moveReservedCargo(source, ask.id, id, { [ask.good]: amount })) continue;
        state.nextId++;
        state.contracts.push({ id, buyer: buyer.id, faction: buyer.faction, good: ask.good, quantity: amount, accepted: 0, price,
          deadline: Math.min(world.duration, state.minute + 24 * 60), to: destination.id, supplier: seller.id, requestedSupplier: seller.id });
        publish(state, `${market.label} · контракт ${id} · ${ITEM_LABELS[ask.good]} × ${amount} по ${price} кр. Ждёт перевозки.`, buyer.faction);
      } else {
        seller.factory.credits += price * amount;
        state.purchases.push({ id: `Б-${state.nextId++}`, to: hubId(buyer.faction), quantity: amount,
          arrives: state.minute + EXCHANGE_DELIVERY_MINUTES, good: ask.good });
        publish(state, `Биржа: ${ITEM_LABELS[ask.good]} × ${amount} по ${price} кр.`, buyer.faction);
        if (price * amount >= 250) recordAchievement(state, seller.id, 'Системно значимое предприятие');
      }
      buyer.factory.credits += (bid.price - price) * amount;
      bid.amount -= amount;
      ask.amount -= amount;
      world.trades.push({ good: ask.good, price, amount, minute: state.minute, faction: buyer.faction, ...(bid.market ? { market: bid.market } : {}) });
    }
  }
  world.orders = world.orders.filter(order => order.amount > 0);
  world.trades = world.trades.slice(-100);
}

export function closeInactiveParkOrders(state: CampaignState): void {
  if (!state.world) return;
  state.world.orders = state.world.orders.filter(order => {
    if (!order.market) return true;
    const market = state.warehouses.find(store => store.id === order.market);
    if (market && parkIsOpen(state, market, order.faction)) return true;
    if (order.side === 'bid') {
      const buyer = state.players.find(player => player.id === order.member);
      if (buyer) buyer.factory.credits += order.price * order.amount;
    } else {
      const source = state.warehouses.find(store => store.id === factoryId(order.member));
      if (source) releaseReservation(source, order.id);
    }
    return false;
  });
}

export function settleContract(state: CampaignState, contract: Contract): void {
  if (contract.municipal) {
    const supplier = state.warehouses.find(store => store.id === factoryId(contract.supplier ?? ''));
    if (supplier) {
      // While waiting for pickup the lot is still on the same shelf, under the vehicle's id.
      const keys = [contract.id, ...state.drones.filter(drone => drone.route?.contract === contract.id
        && drone.route.from === supplier.id).map(drone => drone.id)];
      for (const key of keys) releaseOrderReservation(supplier, contract, key);
    }
    return;
  }
  const reservedBy = contract.requestedSupplier ?? (usesContractReservation(contract) ? contract.supplier : undefined);
  if (reservedBy) releaseReservation(warehouseFor(state, factoryId(reservedBy)), contract.id);
  const buyer = state.players.find(player => player.id === contract.buyer);
  if (!buyer) throw new Error('Не найден заказчик.');
  const missing = contract.quantity - contract.accepted;
  const refund = missing * contract.price;
  const collateral = contract.collateral ?? 0;
  const lostSite = contract.project && projectWarehouse(state, contract.faction, contract.project)?.id !== contract.to;
  if (contract.collateral && contract.supplier && state.world) {
    const supplier = state.players.find(player => player.id === contract.supplier);
    if (refund && !lostSite) state.world.treasury[buyer.faction] += contract.collateral;
    else if (supplier) supplier.factory.credits += contract.collateral;
    contract.collateral = 0;
  }
  if (refund && state.world && contract.factionFunds) {
    publish(state, lostSite ? `Площадка потеряна. Заказ ${contract.id} закрыт, в казну вернулось ${refund} кр.`
      : `Госзаказ ${contract.id} сорван. В бюджет вернулось ${refund} кр., склад всё ещё ждёт ${ITEM_LABELS[contract.good]}.`, buyer.faction);
    recordAchievement(state, buyer.id, 'Министр дефицита');
  }
  if (contract.factionFunds && state.world) state.world.treasury[buyer.faction] += refund;
  else buyer.factory.credits += refund;
  const policy = state.world?.policies.find(entry => entry.contract === contract.id);
  if (!policy || !state.world) return;
  const payout = lostSite ? 0 : Math.floor(Math.min(policy.payout, collateral) * missing / contract.quantity);
  buyer.factory.credits += payout;
  state.world.treasury[buyer.faction] += policy.payout - payout;
  if (payout) recordAchievement(state, buyer.id, 'Генератор кассового разрыва');
  state.world.policies = state.world.policies.filter(entry => entry !== policy);
}

export function recordWorldFinances(state: CampaignState): void {
  const world = state.world;
  if (!world) return;
  for (const loan of world.loans) {
    if (loan.due > state.minute) continue;
    const player = state.players.find(member => member.id === loan.player)!;
    const paid = Math.min(player.factory.credits, loan.amount);
    player.factory.credits -= paid;
    world.treasury[player.faction] += paid;
    loan.amount -= paid;
    if (loan.amount) {
      loan.due += 6 * 60;
      recordAchievement(state, player.id, 'Генератор кассового разрыва');
    }
  }
  world.loans = world.loans.filter(loan => loan.amount > 0);
}
