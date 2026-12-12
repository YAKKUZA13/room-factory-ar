import { RECIPES } from '../core/recipes';
import { TRANSPORT } from './content';
import { availableWarehouse } from './dispatch';
import { isFactorySite } from './factory-sites';
import { factoryId, hubId, operationWarehouse, warehouseLoad, type CampaignState, type Contract, type Drone,
  type Good, type Player, type Role, type Warehouse } from './model';
import { usesContractReservation } from './reservations';
import { factoryStore, runSoloCommand } from './solo-factories';
import { rivalDecisionMinutes } from './solo-rival';
import { estimateTrip, freightPlan } from './transport';

export const soloSuppliers = [
  { id: 'solo-supplier-frames', name: 'Кооператив «Каркас» (ИИ)', role: 'airframe' },
  { id: 'solo-supplier-cells', name: 'Кооператив «Элемент» (ИИ)', role: 'battery' },
  { id: 'solo-supplier-controls', name: 'Кооператив «Импульс» (ИИ)', role: 'controller' },
] as const satisfies readonly { id: string; name: string; role: Role }[];

export const supplierIds = new Set<string>(soloSuppliers.map(member => member.id));
const cells = RECIPES.battery.inputs.filter(item => item === 'cell').length;
const lithium = RECIPES.cell.inputs.filter(item => item === 'lithium').length;
export const lithiumPerBattery = cells * lithium;

// The starter cell station feeds the battery assembler directly. Inputs stay in the
// machine until processing ends, then move to its output or the next buffer.
export function batteryInputs(state: CampaignState, supplier: Player) {
  const store = factoryStore(state, supplier);
  let units = store.stock.lithium ?? 0;
  let inbound = 0;
  for (const machine of supplier.factory.buildings) {
    if (machine.recipe !== 'cell' && machine.recipe !== 'battery') continue;
    for (const item of [...machine.buffer, ...(machine.output ?? [])]) {
      if (item === 'lithium') units++;
      if (item === 'cell') units += lithium;
      if (item === 'battery') units += lithiumPerBattery;
    }
  }
  for (const drone of state.drones) {
    if (drone.faction !== supplier.faction || drone.recalled) continue;
    if (drone.route?.to === store.id && ['pickup','outbound','blocked'].includes(drone.phase))
      inbound += drone.route.cargo.lithium ?? 0;
    else if (drone.inboundTo === store.id) inbound += drone.cargo.lithium ?? 0;
  }
  return { units, inbound };
}

export function sharedLithium(state: CampaignState, supplier: Player) {
  return state.warehouses.filter(store => {
    const sector = state.world?.sectors[store.sector];
    return availableWarehouse(state, store, supplier.faction) && !store.project && !isFactorySite(store)
      && sector?.owner === supplier.faction && (store.stock.lithium ?? 0) > 0
      && (store.id === hubId(supplier.faction) || store.park !== undefined
        || store.id === operationWarehouse(supplier.faction, store.sector) && sector.material === 'lithium');
  });
}

function idleFleet(state: CampaignState, player: Player) {
  const fleet = state.drones.filter(drone => drone.faction === player.faction);
  if (fleet.some(drone => drone.route && supplierIds.has(drone.route.operator))) return [];
  // A vehicle can consume fuel and maintenance supplies at its home depot.
  return fleet.filter(drone => drone.phase === 'idle' && !drone.route && state.warehouses.some(home =>
    home.id === drone.home && home.faction === player.faction && (!isFactorySite(home) || home.id === factoryId(player.id)))).reverse();
}

function send(state: CampaignState, supplier: Player, drone: Drone, from: Warehouse, to: Warehouse,
  good: Good, quantity: number, contract: string | null) {
  return runSoloCommand(state, supplier, { type: 'route', drone: drone.id, from: from.id, to: to.id,
    cargo: { [good]: quantity }, contract, repeat: false, batteryBelow: null });
}

function replenish(state: CampaignState, supplier: Player, order: Contract, shortage: number, destination: Warehouse) {
  const job = order.cooperative!;
  const store = factoryStore(state, supplier);
  const { units, inbound } = batteryInputs(state, supplier);
  const need = lithiumPerBattery * shortage - units - inbound;
  if (need <= 0) return inbound ? 'Литий в пути · ' + inbound + ' ед.' : 'Сборка батарей';
  const sources = sharedLithium(state, supplier);
  if (!sources.length) return 'Не хватает лития · ' + need + ' ед. Пополните хаб или склад месторождения.';
  const fleet = idleFleet(state, supplier);
  if (!fleet.length) return 'Нет свободного транспорта для лития';
  const budget = (job.inputLimit ?? need) - job.lithium;
  if (budget <= 0) return 'Подвоз прерван. Лимит лития для заказа исчерпан.';
  let reason = 'Нет доступного маршрута за литием';
  const delivery = Math.min(...fleet.map(drone => estimateTrip(state, drone, store, destination))
    .filter(trip => trip.inRange).map(trip => trip.minutes));
  for (const source of sources) {
    for (const drone of fleet) {
      const quantity = Math.min(need, budget, source.stock.lithium!, TRANSPORT[drone.vehicle ?? 'cargo'][1],
        store.capacity - warehouseLoad(store));
      if (quantity <= 0) return 'Склад кооператива заполнен';
      const plan = freightPlan(state, drone, source, store, { lithium: quantity }, supplier.id);
      if (plan.reason) { reason = plan.reason; continue; }
      if (state.minute + plan.trip.minutes + delivery + rivalDecisionMinutes >= order.deadline) {
        reason = 'Не хватает времени на подвоз лития, сборку и рейс';
        continue;
      }
      if (supplier.factory.credits < plan.trip.fee + Math.ceil(order.quantity * order.price / 10))
        return 'Кооперативу не хватает средств на подвоз и залог';
      if (send(state, supplier, drone, source, store, 'lithium', quantity, null)) {
        job.inputLimit ??= need;
        job.lithium += quantity;
        job.freight += plan.trip.fee;
        return 'Литий в пути · ' + quantity + ' ед.';
      }
    }
  }
  return reason;
}

function deliver(state: CampaignState, supplier: Player, order: Contract, target: Warehouse) {
  const source = factoryStore(state, supplier);
  const vehicle = state.drones.find(drone => drone.route?.contract === order.id);
  if (vehicle) return vehicle.phase === 'blocked' ? 'Нет места для разгрузки' : 'Партия в пути';
  const job = order.cooperative!;
  // Respect manual recalls. A shipment already paid for cannot be sent again by a later tick.
  if ((job.shipped ?? 0) > order.accepted) return 'Рейс прерван. Повторной отправки не будет';
  const stock = usesContractReservation(order) ? source.reservations?.[order.id] : source.stock;
  const available = Math.min(stock?.[order.good] ?? 0, order.quantity - order.accepted);
  if (!available) return 'Ожидает товар на складе';
  let reason = 'Ожидает свободный транспорт';
  for (const drone of idleFleet(state, supplier)) {
    const quantity = Math.min(available, TRANSPORT[drone.vehicle ?? 'cargo'][1]);
    const plan = freightPlan(state, drone, source, target, { [order.good]: quantity }, supplier.id, order);
    if (plan.reason) { reason = plan.reason; continue; }
    if (send(state, supplier, drone, source, target, order.good, quantity, order.id)) {
      job.shipped = order.accepted + quantity;
      job.deliveryFee = (job.deliveryFee ?? 0) + plan.trip.fee;
      return 'Партия в пути';
    }
  }
  return reason;
}

export function candidateFor(state: CampaignState, suppliers: readonly Player[],
  order: Pick<Contract, 'supplier' | 'requestedSupplier' | 'quantity' | 'good' | 'buyer'>) {
  const named = order.supplier ?? order.requestedSupplier;
  const eligible = suppliers.filter(member => member.id !== order.buyer);
  if (named) return eligible.find(member => member.id === named);
  return eligible.find(member => member.role === order.good)
    ?? eligible.find(member => (factoryStore(state, member).stock[order.good] ?? 0) >= order.quantity);
}

// A soft claim only withholds unfinished lots from the cooperative's own market
// offers. The ordinary reserve-contract command remains the sole full-lot commit.
export function respondToContracts(state: CampaignState, player: Player, suppliers: readonly Player[]) {
  const claims = new Map<string, number>();
  const key = (supplier: Player, good: Good) => supplier.id + ':' + good;
  const marketStock = (supplier: Player, good: Good) =>
    Math.max(0, (factoryStore(state, supplier).stock[good] ?? 0) - (claims.get(key(supplier, good)) ?? 0));
  for (const order of state.contracts) {
    if (order.faction !== player.faction || order.municipal || order.deadline <= state.minute || order.accepted >= order.quantity) continue;
    const supplier = candidateFor(state, suppliers, order);
    if (!supplier) continue;
    const target = state.warehouses.find(store => store.id === (order.to ?? hubId(player.faction)) && store.faction === player.faction);
    // Already accepted open orders from older saves still use their original free-stock rules.
    const job = order.cooperative ??= { status: '', lithium: 0, freight: 0, holdLot: !order.supplier };
    if (!target) { job.status = 'Склад назначения недоступен'; continue; }
    const id = key(supplier, order.good);
    const earlier = claims.get(id) ?? 0;
    if (order.supplier) {
      job.status = deliver(state, supplier, order, target);
      if (!usesContractReservation(order) && !state.drones.some(drone => drone.route?.contract === order.id))
        claims.set(id, earlier + order.quantity - order.accepted);
      continue;
    }
    const available = marketStock(supplier, order.good);
    if (available >= order.quantity && runSoloCommand(state, supplier, {
      type: 'world', command: { action: 'reserve-contract', contract: order.id },
    })) {
      job.status = 'Готова вся партия · ожидает отправки';
      continue;
    }
    claims.set(id, earlier + order.quantity);
    const progress = 'Собрано ' + Math.min(available, order.quantity) + ' из ' + order.quantity;
    if (available >= order.quantity) job.status = 'Не хватает средств на залог';
    else if (earlier) job.status = progress + ' · в очереди за предыдущим заказом';
    else if (supplier.role === 'battery' && order.good === 'battery' && !supplier.factory.isPaused)
      job.status = progress + ' · ' + replenish(state, supplier, order, order.quantity - available, target);
    else job.status = progress + (supplier.factory.isPaused ? ' · завод на паузе' : ' · ожидает выпуска');
  }
  return marketStock;
}
