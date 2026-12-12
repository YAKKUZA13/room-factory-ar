import { TRANSPORT } from './content';
import { orderBallot, vehicleBallot } from './governance';
import { CYCLE_MINUTES, factoryId, hubId, type CampaignState, type CampaignView, type Player, type Role } from './model';
import { freightPlan, municipalFreightBalance } from './transport';
export { municipalFreightBalance } from './transport';

const cycleBudget = 384;
const freightAllowance = 24;
export const roleTerms: Record<Role, { quantity: number; price: number }> = {
  airframe: { quantity: 4, price: 18 },
  battery: { quantity: 2, price: 32 },
  controller: { quantity: 4, price: 18 },
};

type LocalMarket = Pick<CampaignState, 'minute' | 'world' | 'startedAt' | 'ended' | 'warehouses' | 'contracts'>;

export function municipalOffer(state: LocalMarket, player: Pick<Player, 'id' | 'faction' | 'role'>) {
  const good = player.role;
  const { price, quantity } = roleTerms[good];
  const cycle = Math.floor(state.minute / CYCLE_MINUTES);
  const deadline = Math.min(state.world?.duration ?? 0, (cycle + 1) * CYCLE_MINUTES);
  const orders = state.contracts.filter(contract => contract.faction === player.faction && contract.municipal?.cycle === cycle);
  const remaining = cycleBudget - orders.filter(order => !order.municipal!.introductory)
    .reduce((spent, order) => spent + order.quantity * order.price + order.municipal!.freightAllowance, 0);
  const cost = quantity * price + freightAllowance;
  const supply = state.warehouses.find(store => store.id === factoryId(player.id) && store.faction === player.faction)?.stock[good] ?? 0;
  const order = orders.find(contract => contract.supplier === player.id);
  const claimed = !!order;
  // An exhausted pool can cover one first receipt per supplier per season.
  // Expiry releases the lot, never the current cycle's claim. Season reset clears contracts.
  const introductory = order ? !!order.municipal?.introductory : remaining < cost &&
    !state.contracts.some(entry => entry.faction === player.faction && entry.supplier === player.id
      && entry.municipal && entry.accepted > 0);
  const funded = remaining >= cost || introductory;
  const active = !!state.world && state.startedAt !== null && !state.ended && state.minute < deadline;
  const status = !active ? 'inactive' : claimed ? 'claimed' : !funded ? 'budget' : supply < quantity ? 'shortage' : 'ready';
  return { season: state.world?.season ?? 0, good, cycle, quantity, price, freightAllowance, deadline,
    remaining, cycleBudget, introductory, funded, cost, supply, claimed, active, order, status };
}

/** stock already excludes reserved lots. A pickup transfers the reservation key, not another lot. */
export function municipalJob(view: CampaignView) {
  const { player } = view;
  const offer = municipalOffer(view, player);
  const { order, good } = offer;
  const source = view.warehouses.find(store => store.id === factoryId(player.id) && store.faction === player.faction);
  const hub = view.warehouses.find(store => store.id === hubId(player.faction) && store.faction === player.faction);
  const fleet = view.drones.filter(drone => drone.faction === player.faction);
  const previous = view.contracts.find(entry => entry.supplier === player.id && entry.faction === player.faction
    && entry.municipal?.cycle === offer.cycle - 1);
  const reserved = order ? source?.reservations?.[order.id]?.[good] ?? 0 : 0;
  const vehicles = order ? fleet.filter(drone => drone.route?.contract === order.id || drone.returningOrder === order.id) : [];
  const pickup = vehicles.reduce((sum, drone) => sum + (source?.reservations?.[drone.id]?.[good] ?? 0), 0);
  const loaded = vehicles.reduce((sum, drone) => sum + (drone.cargo[good] ?? 0), 0);
  const vote = order && orderBallot(view, order.id, player.faction);
  const funds = order?.municipal ? municipalFreightBalance(order.municipal) : offer.freightAllowance;
  const amount = order ? reserved : offer.quantity;
  const cargo = { [good]: amount };
  const quotes = !source || !hub || !amount || vote ? [] : fleet.flatMap(drone => {
    if (drone.phase !== 'idle' || drone.route || TRANSPORT[drone.vehicle ?? 'cargo'][1] < amount
      || vehicleBallot(view, drone.id, drone.faction)) return [];
    const { trip, reason } = freightPlan(view, drone, source, hub, cargo, player.id, order, null, order ? undefined : offer);
    return [{ drone, trip, reason }];
  }).sort((a, b) => a.trip.fee - b.trip.fee || a.trip.minutes - b.trip.minutes);
  const choices = quotes.filter(quote => !quote.reason);
  const blocker = !source || !hub ? 'Склад или хаб недоступен. Проверьте карту.'
    : !amount ? 'На складе нет свободного резерва этого заказа.'
    : quotes[0]?.reason ?? 'Нет свободного транспорта нужной вместимости. Проверьте флот.';
  return { offer, order, previous, source, hub, reserved, pickup, loaded, vehicles, vote, funds, choices, blocker, cargo };
}

export type MunicipalJob = ReturnType<typeof municipalJob>;
