import { TRANSPORT } from './content';
import { inspectDispatch, type RouteCommand } from './dispatch';
import { canWithdrawCargo } from './factory-sites';
import type { FactionProposal } from './governance';
import { CYCLE_MINUTES, PLAN_LIMIT, factoryId, hubId, warehouseLoad, type CampaignState, type CampaignView,
  type Faction, type SupplyCommand, type SupplyLeg } from './model';
import { usesContractReservation } from './reservations';
import { freightPlan, planTransportLeg } from './transport';

interface Quote {
  terms: string;
  fee: number;
  fuel: number;
  minutes: number;
  base: string;
  payer: string | null;
  orderDeadline?: number;
}

export interface SupplyProgress {
  quotes: Quote[];
  spent: number;
  delivered: number;
  phase: 'ballot' | 'queued' | 'flying' | 'stopped' | 'completed';
}

export class PlanError extends Error {}

export function supplyRoute(leg: SupplyLeg): RouteCommand {
  return { type: 'route', drone: leg.drone, from: leg.from, to: leg.to, cargo: { [leg.good]: leg.quantity },
    repeat: false, batteryBelow: null, contract: leg.contract };
}

type Snapshot = CampaignState | CampaignView;

export function quoteLeg(state: Snapshot, faction: Faction, author: string, leg: SupplyLeg): Quote {
  const route = supplyRoute(leg);
  const check = inspectDispatch(state, faction, author, route);
  if (!check.terms || check.reason) throw new PlanError(check.reason ?? 'Борт недоступен.');
  const drone = state.drones.find(entry => entry.id === leg.drone)!;
  const from = state.warehouses.find(store => store.id === leg.from)!;
  const to = state.warehouses.find(store => store.id === leg.to)!;
  const order = state.contracts.find(entry => entry.id === leg.contract);
  if (from.id === to.id || leg.quantity < 1 || leg.quantity > TRANSPORT[drone.vehicle ?? 'cargo'][1])
    throw new PlanError('Проверьте склады и грузоподъёмность борта.');
  if (order && (order.buyer === author || order.good !== leg.good || from.id !== factoryId(author)
    || to.id !== (order.to ?? hubId(faction)) || usesContractReservation(order) && order.supplier !== author
    || order.requestedSupplier && order.requestedSupplier !== author))
    throw new PlanError('Проверьте поставщика, товар и склад заказа.');
  const { trip, payerId } = freightPlan(state, drone, from, to, route.cargo, author, order);
  if (!trip.home || !canWithdrawCargo(trip.home, author))
    throw new PlanError('Для плана нужна общая база или база автора. Расход топлива и смазки с чужого завода запрещён.');
  const payer = order?.municipal ? null : payerId;
  if (payer !== null && !state.players.some(member => member.id === payer && member.faction === faction))
    throw new PlanError('Плательщик недоступен.');
  return { terms: JSON.stringify([check.terms, drone.vehicle, payer, order?.buyer, order?.supplier, order?.requestedSupplier,
    order?.price, order?.project, order?.quantity, order?.accepted]), fee: trip.fee, fuel: trip.fuel,
    minutes: trip.minutes, base: drone.home, payer, orderDeadline: order?.deadline };
}

// Do not count projected receipts, contract rewards or future production as available resources.
export function reviewPlan(state: Snapshot, faction: Faction, author: string, command: SupplyCommand) {
  if (!state.world || state.ended || command.deadline > Math.min(state.world.duration, state.minute + CYCLE_MINUTES)
    || command.deadline <= state.minute || command.legs.length < 2 || command.legs.length > PLAN_LIMIT)
    throw new PlanError(`В плане от 2 до ${PLAN_LIMIT} рейсов. Срок — не больше одного цикла в пределах сезона.`);
  const stock = new Map<string, number>();
  const costs = new Map<string, number>();
  const space = new Map<string, number>();
  const ready = new Map<string, number>();
  const trips = new Map<string, number>();
  const orders = new Set<string>();
  let elapsed = 1; // first dispatch on the tick following approval
  let expires = command.deadline;
  const quotes = command.legs.map((leg, index) => {
    const quote = quoteLeg(state, faction, author, leg);
    const order = state.contracts.find(entry => entry.id === leg.contract);
    const drone = state.drones.find(entry => entry.id === leg.drone)!;
    const to = state.warehouses.find(store => store.id === leg.to)!;
    const home = state.warehouses.find(store => store.id === quote.base)!;
    if (order && orders.has(order.id)) throw new PlanError('Один заказ можно включить в план только один раз.');
    if (order) orders.add(order.id);
    const consume = (id: string, good: SupplyLeg['good'], amount: number) => {
      const key = id + '/' + good;
      const available = stock.get(key) ?? state.warehouses.find(store => store.id === id)!.stock[good] ?? 0;
      if (available < amount) throw new PlanError(`Рейс ${index + 1} · не хватает свободного груза или топлива на всю серию.`);
      stock.set(key, available - amount);
    };
    if (!order || !usesContractReservation(order)) consume(leg.from, leg.good, leg.quantity);
    if (quote.fuel) consume(home.id, 'fuel', quote.fuel);
    if (!order?.municipal) {
      const free = space.get(to.id) ?? to.capacity - warehouseLoad(to);
      if (free < leg.quantity) throw new PlanError('На складе приёмки нет места для всей серии.');
      space.set(to.id, free - leg.quantity);
    }
    if (quote.payer !== null) {
      const total = (costs.get(quote.payer) ?? 0) + quote.fee;
      costs.set(quote.payer, total);
      const account = 'player' in state ? state.player.id === quote.payer ? state.player : undefined
        : state.players.find(member => member.id === quote.payer);
      if (account && account.factory.credits < total) throw new PlanError('Плательщику не хватает средств на всю серию.');
    }
    elapsed = Math.max(elapsed, ready.get(drone.id) ?? 0) + quote.minutes;
    expires = Math.min(expires, Math.min(command.deadline, quote.orderDeadline ?? Infinity) - elapsed);
    const [, , , , charge, service] = TRANSPORT[drone.vehicle ?? 'cargo'];
    const count = (trips.get(drone.id) ?? drone.trips) + 1;
    trips.set(drone.id, count);
    const fast = state.world?.sectors[home.sector]?.kind === 'logistic';
    const turnaround = count % service === 0 ? 24 : Math.ceil(charge * (fast ? 0.6 : 1));
    ready.set(drone.id, elapsed + Math.max(1, planTransportLeg(state, drone, to, home).minutes) + turnaround);
    return quote;
  });
  if (state.minute >= expires) throw new PlanError('До срока не хватит времени на серию с возвратом и обслуживанием.');
  if (quotes.reduce((sum, quote) => sum + quote.fee, 0) !== command.budget)
    throw new PlanError('Стоимость серии изменилась. Проверьте лимит заново.');
  return { quotes, expires };
}

export function runningPlan(proposal: FactionProposal): boolean {
  return proposal.status === 'executed' && (proposal.plan?.phase === 'queued' || proposal.plan?.phase === 'flying');
}

export function stopPlan(state: CampaignState, proposal: FactionProposal, reason: string): void {
  proposal.plan!.phase = 'stopped';
  proposal.reason = reason;
  state.events.push({ minute: state.minute, faction: proposal.faction, message: `План ${proposal.id} остановлен. ${reason}` });
  if (state.events.length > 200) state.events.shift();
}

// Called only at the delivery point, before clearing the outbound route.
export function receiveLeg(state: CampaignState, planId: string, drone: string, destination: string): void {
  const entry = state.factionProposals?.find(item => item.id === planId);
  if (!entry?.plan || entry.command.type !== 'supply-plan'
    || (entry.plan.phase !== 'flying' && entry.plan.phase !== 'stopped')) return;
  const leg = entry.command.legs[entry.plan.delivered];
  if (leg?.drone !== drone || leg.to !== destination) return;
  if (state.minute >= entry.command.deadline && runningPlan(entry)) stopPlan(state, entry, 'Приёмка после срока. Очередь закрыта.');
  entry.plan.delivered++;
  if (entry.plan.phase === 'stopped') return;
  entry.plan.phase = entry.plan.delivered === entry.command.legs.length ? 'completed' : 'queued';
}
