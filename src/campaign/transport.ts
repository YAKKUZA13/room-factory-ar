import { ITEM_LABELS } from '../core/recipes';
import { TRANSPORT, connectedRoute, neighbors, type Sector } from './content';
import type { FlightLeg } from './flight';
import { cargoSize, FACTIONS, warehouseLoad, type CampaignState, type CampaignView, type Contract, type Drone, type Faction, type Inventory, type Warehouse } from './model';
import { hasMaterials } from './world-model';
import { usesContractReservation } from './reservations';
import { hasProject } from './projects';

type Network = Pick<CampaignState, 'world' | 'warehouses'>;
type TransportMode = 'air' | 'ground' | 'rail';
interface Leg {
  mode: TransportMode;
  connected: boolean;
  distance: number;
  directDistance: number;
  minutes: number;
  waypoints?: number[];
  exposure: number;
  bends: number;
}

export function transportMode(drone: Pick<Drone, 'vehicle'>): TransportMode {
  switch (drone.vehicle) {
    case 'train': return 'rail';
    case 'crawler': case 'tanker': case 'service': return 'ground';
    default: return 'air';
  }
}

function hostile(sector: Sector, faction: Faction): boolean {
  return sector.owner !== null && sector.owner !== faction;
}

function airTrace(sectors: readonly Sector[], from: Sector, to: Sector, length: number): Sector[] {
  const positions = new Map(sectors.map(sector => [`${sector.q}:${sector.r}`, sector]));
  const path = [from];
  for (let step = 1; step <= length; step++) {
    const fraction = step / length;
    const q = from.q + (to.q - from.q) * fraction + 1e-6;
    const r = from.r + (to.r - from.r) * fraction + 1e-6;
    const s = -q - r;
    let roundedQ = Math.round(q);
    let roundedR = Math.round(r);
    const roundedS = Math.round(s);
    const qError = Math.abs(q - roundedQ);
    const rError = Math.abs(r - roundedR);
    const sError = Math.abs(s - roundedS);
    if (qError > rError && qError > sError) roundedQ = -roundedR - roundedS;
    else if (rError > sError) roundedR = -roundedQ - roundedS;
    const sector = positions.get(`${roundedQ}:${roundedR}`);
    if (sector) path.push(sector);
  }
  return path;
}

function turnCount(path: readonly Sector[]): number {
  let turns = 0;
  for (let index = 2; index < path.length; index++) {
    const first = path[index - 2]!;
    const middle = path[index - 1]!;
    const last = path[index]!;
    if (first.q + last.q !== 2 * middle.q || first.r + last.r !== 2 * middle.r) turns++;
  }
  return turns;
}

export function planTransportLeg(state: Network, drone: Drone, from: Warehouse, to: Warehouse): Leg {
  const mode = transportMode(drone);
  const sectors = state.world?.sectors;
  if (!sectors) {
    const distance = Math.abs(from.sector - to.sector);
    return { mode, distance, directDistance: distance, minutes: from.id === to.id ? 0 : 6 + 8 * distance, connected: true,
      exposure: 0, bends: 0 };
  }
  const origin = sectors[from.sector]!;
  const destination = sectors[to.sector]!;
  const directDistance = neighbors(origin, destination);
  const path = mode === 'air' ? airTrace(sectors, origin, destination, directDistance)
    : connectedRoute(sectors.filter(sector => !hostile(sector, drone.faction) && (mode !== 'rail' || sector.rail)), origin.id, destination.id);
  const distance = mode === 'air' || !path ? directDistance : path.length - 1;
  const bends = mode === 'rail' && path ? turnCount(path) : 0;
  const threatening = (sector: Sector) => hostile(sector, drone.faction) || FACTIONS.some(faction =>
    faction !== drone.faction && (state.world?.front?.sectors[sector.id]?.units[faction] ?? 0) > 0);
  const foreign = mode === 'ground' ? sectors.filter(threatening) : [];
  const exposure = mode === 'air' ? path!.slice(1).filter(threatening).length
    : path?.slice(1).filter(sector => foreign.some(other => neighbors(sector, other) === 1)).length ?? 0;
  const speed = TRANSPORT[drone.vehicle ?? 'cargo'][2];
  const minutes = from.id === to.id ? 0 : Math.ceil((distance * speed + 6 + bends * 2) * (hasProject(state, drone.faction, 'orbit') ? 0.8 : 1)
    * (hasProject(state, drone.faction, 'hub') ? 0.8 : 1) * (mode === 'rail' && hasProject(state, drone.faction, 'rail') ? 0.75 : 1));
  return { mode, connected: !!path, distance, directDistance, minutes, exposure, bends,
    waypoints: mode !== 'air' ? path?.slice(1, -1).map(sector => sector.id) : undefined };
}

export function travelMinutes(state: Network, drone: Drone, from: Warehouse, to: Warehouse): number {
  return planTransportLeg(state, drone, from, to).minutes;
}

export function plannedFlightLeg(state: Network, drone: Drone, from: Warehouse, to: Warehouse): FlightLeg {
  const leg = planTransportLeg(state, drone, from, to);
  return [to, leg.minutes, leg.waypoints];
}

export function routeInRange(state: Network, drone: Drone, from: Warehouse, to: Warehouse): boolean {
  return estimateTrip(state, drone, from, to).inRange;
}

export function canSupplyProjectSector(state: Network & Pick<CampaignState, 'drones'>, faction: Faction, sector: Sector): boolean {
  if (sector.owner !== faction) return false;
  const destination: Warehouse = { id: 'preview-project-site', faction, sector: sector.id, label: '', capacity: 0, stock: {} };
  return state.drones.some(drone => {
    if (drone.faction !== faction) return false;
    const home = state.warehouses.find(store => store.id === drone.home && store.faction === faction);
    return !!home && state.world?.sectors[home.sector]?.owner === faction && routeInRange(state, drone, home, destination);
  });
}

export function transportRange(state: Network, drone: Pick<Drone,'vehicle'|'faction'>) {
  return TRANSPORT[drone.vehicle ?? 'cargo'][3] + (hasProject(state, drone.faction, 'hub') ? 3 : 0);
}

export function estimateTrip(state: Network, drone: Drone, from: Warehouse, to: Warehouse) {
  const home = state.warehouses.find(store => store.id === drone.home);
  const type = drone.vehicle ?? 'cargo';
  const usage = TRANSPORT[type][4];
  const loaded = planTransportLeg(state, drone, from, to);
  const pickup = home && planTransportLeg(state, drone, home, from);
  const returning = home && planTransportLeg(state, drone, to, home);
  const legs = pickup && returning ? [pickup, loaded, returning] : [loaded];
  const range = transportRange(state, drone);
  const distance = legs.reduce((total, leg) => total + leg.distance, 0);
  const connected = !!home && legs.every(leg => leg.connected);
  const exposure = legs.reduce((total, leg) => total + leg.exposure, 0);
  const bends = legs.reduce((total, leg) => total + leg.bends, 0);
  const detour = distance - legs.reduce((total, leg) => total + leg.directDistance, 0);
  const baseFee = state.world ? Math.ceil(usage / 3) + loaded.directDistance : 0;
  const surcharges: { label: string; credits: number }[] = [];
  if (connected && exposure) surcharges.push({ label: loaded.mode === 'air' ? 'Воздушная опасность' : 'Близость фронта', credits: exposure * 2 });
  if (connected && detour) surcharges.push({ label: loaded.mode === 'rail' ? 'Обход по путям' : 'Наземный объезд', credits: detour });
  if (connected && bends) surcharges.push({ label: 'Сложность путей', credits: bends });
  const electric = type === 'cargo' || type === 'scout' || type === 'courier';
  return {
    home,
    connected,
    inRange: !state.world || connected && (loaded.mode === 'rail' || distance <= range * 2),
    pickup,
    loaded,
    minutes: (pickup?.minutes ?? 0) + loaded.minutes,
    baseFee,
    surcharges,
    fee: baseFee + surcharges.reduce((total, surcharge) => total + surcharge.credits, 0),
    fuel: state.world && !electric ? Math.ceil(usage * Math.max(1, loaded.distance) / 12) : 0,
  };
}

export function departureBlock(state: Network, drone: Drone, from: Warehouse, to: Warehouse, cargo: Inventory,
  credits: number, threshold: number | null, reservationId = drone.id, trip = estimateTrip(state, drone, from, to)): string | null {
  const { home, fee, fuel, inRange, connected, loaded } = trip;
  if (!home || home.faction !== drone.faction || (state.world && state.world.sectors[home.sector]?.owner !== drone.faction)) return 'База потеряна. Перебазируйте транспорт.';
  if (!connected && loaded.mode === 'rail') return 'Маршрут разорван. Проверьте железнодорожное соединение.';
  if (!connected && loaded.mode === 'ground') return 'Наземный путь перекрыт.';
  if (!inRange) return 'Склад вне дальности полного рейса.';
  if (threshold !== null && (to.stock.battery ?? 0) >= threshold) return `Ожидает, пока запас батарей у получателя опустится ниже ${threshold}.`;
  const reserved = from.reservations?.[reservationId];
  const stock = reserved ?? (reservationId === drone.id ? from.stock : {});
  if (!hasMaterials(stock, cargo)) {
    const shortage = Object.entries(cargo).find(([good, count]) => (stock[good as keyof Inventory] ?? 0) < count);
    if (shortage) {
      const [good, count] = shortage;
      return `На складе отправления не хватает груза. ${ITEM_LABELS[good as keyof Inventory]}: ${stock[good as keyof Inventory] ?? 0} из ${count}.`;
    }
  }
  const availableFuel = (home.stock.fuel ?? 0) - (home.id === from.id && !reserved ? cargo.fuel ?? 0 : 0);
  if (fuel && availableFuel < fuel) return `На базе не хватает топлива. Доступно ${availableFuel} из ${fuel} ед.`;
  if (credits < fee) return `Для отправки нужно ${fee} кр. Доступно ${credits} кр.`;
  return null;
}

export const hasRoom = (warehouse: Warehouse, cargo: Inventory): boolean => warehouseLoad(warehouse) + cargoSize(cargo) <= warehouse.capacity;

export function deliveryWindow(minute: number, minutes: number, deadline?: number) {
  // Loading and acceptance happen on the respective arrival ticks. The deadline tick is excluded.
  const arrival = minute + minutes;
  const lastStart = deadline === undefined ? undefined : deadline - minutes - 1;
  const late = lastStart !== undefined && minute > lastStart
    ? `Борт не успеет. Приёмка на минуте ${arrival}, срок до ${deadline} (не включительно). Последний старт — ${lastStart}.` : null;
  return { arrival, lastStart, late };
}

export function municipalFreightBalance(terms: NonNullable<Contract['municipal']>): number {
  return terms.freightAllowance - terms.freightSpent;
}

export function freightPlan(state: CampaignState | CampaignView, drone: Drone, from: Warehouse, to: Warehouse,
  cargo: Inventory, operator: string, contract?: Contract, threshold: number | null = null,
  offer?: { deadline: number; freightAllowance: number }) {
  const trip = estimateTrip(state, drone, from, to);
  const window = deliveryWindow(state.minute, trip.minutes, contract?.deadline ?? offer?.deadline);
  const payerId = contract?.requestedSupplier || contract?.project ? contract.buyer : operator;
  const payer = contract?.municipal || offer ? 'муниципалитет' : payerId === operator ? 'отправитель' : 'заказчик';
  const account = 'player' in state ? state.player.id === payerId ? state.player : undefined
    : state.players.find(member => member.id === payerId);
  // Public views do not contain another player's balance. The server verifies it on dispatch.
  const credits = contract?.municipal ? municipalFreightBalance(contract.municipal) : offer?.freightAllowance ?? account?.factory.credits;
  const reserved = contract && usesContractReservation(contract);
  const key = reserved && !from.reservations?.[drone.id] ? contract.id : drone.id;
  const shortage = departureBlock(state, drone, from, to, cargo, credits ?? Infinity, null, key, trip);
  const assigned = contract ? state.drones.reduce((total, other) =>
    other.id !== drone.id && other.route?.contract === contract.id && other.faction === drone.faction
      && ['idle', 'pickup', 'outbound', 'blocked'].includes(other.phase)
      ? total + (other.route.cargo[contract.good] ?? 0) : total, 0) : 0;
  const overbooked = contract && (cargo[contract.good] ?? 0) + assigned > contract.quantity - contract.accepted;
  const blocked = window.late ?? (overbooked ? 'Партия превышает остаток заказа с учётом назначенных рейсов.' : null) ?? (credits !== undefined && credits < trip.fee
    ? contract?.municipal || offer ? 'Лимита перевозки не хватает. Нужен более дешёвый рейс.'
      : `Плательщик (${payer}) не может оплатить рейс за ${trip.fee} кр.`
    : shortage);
  const wait = threshold !== null && (to.stock.battery ?? 0) >= threshold
    ? `Ожидание запаса батарей ниже ${threshold}. Время неизвестно.` : null;
  const room = hasRoom(to, cargo);
  const reason = blocked ?? wait ?? (!room ? 'На складе приёмки недостаточно места. Освободите склад.' : null);
  return { trip, ...window, payer, payerId, account, blocked, wait, room, reason };
}
