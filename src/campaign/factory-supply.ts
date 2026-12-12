import { neighbors, PROJECTS, TRANSPORT } from './content';
import { availableWarehouse, type RouteCommand } from './dispatch';
import { isFactorySite } from './factory-sites';
import type { Flow } from './factory-flow';
import { vehicleBallot } from './governance';
import { factoryId, hubId, warehouseLoad, type CampaignView, type Good, type Warehouse } from './model';
import { projectWarehouse } from './projects';
import { freightPlan } from './transport';

export type SupplyOption = {
  kind: 'freight' | 'direct' | 'market' | 'export' | 'project' | 'sell';
  id: string;
  label: string;
  good: Good;
  available: number;
  amount: number;
  price?: number;
  market?: string;
  distance?: number;
  fee?: number;
  minutes?: number;
  route?: RouteCommand;
  reason?: string;
};

function quote(view: CampaignView, from: Warehouse, to: Warehouse, good: Good, wanted: number, indicative = false) {
  const available = Math.min(wanted, to.capacity - warehouseLoad(to));
  const options = view.drones.flatMap(drone => {
    if (drone.faction !== view.player.faction || drone.phase !== 'idle' || drone.route
      || vehicleBallot(view, drone.id, drone.faction)) return [];
    const amount = Math.min(available, TRANSPORT[drone.vehicle ?? 'cargo'][1]);
    const plan = freightPlan(view, drone, from, to, { [good]: amount }, view.player.id);
    const reason = available <= 0 ? 'Склад приёмки заполнен' : indicative
      ? plan.trip.inRange ? null : 'Вне дальности' : plan.reason;
    return [{ drone, amount, trip: plan.trip, reason }];
  }).sort((a,b) => Number(!!a.reason) - Number(!!b.reason) || b.amount - a.amount || a.trip.fee - b.trip.fee || a.trip.minutes - b.trip.minutes);
  const best = options[0];
  const distance = neighbors(view.world!.sectors[from.sector]!, view.world!.sectors[to.sector]!);
  if (!best) return { amount: available, distance, reason: 'Нет свободного транспорта' };
  const { amount, trip, drone, reason } = best;
  const route: RouteCommand = { type: 'route', drone: drone.id, from: from.id, to: to.id, cargo: { [good]: amount },
    repeat: false, batteryBelow: null, contract: null };
  return { amount, distance: trip.loaded.distance, fee: trip.inRange ? trip.fee : undefined,
    minutes: trip.inRange ? trip.minutes : undefined, reason: reason ?? undefined, route: reason ? undefined : route };
}

export function supplyOptions(view: CampaignView, flow: Flow): SupplyOption[] {
  const { player, world } = view;
  if (!world) return [];
  const { store, room } = flow;
  const warehouses = view.warehouses.filter(entry => availableWarehouse(view, entry, player.faction));
  const hub = warehouses.find(entry => entry.id === hubId(player.faction));
  const orders = world.orders.filter(order => order.faction === player.faction && order.member !== player.id && order.amount > 0
    && (!order.market || warehouses.some(entry => entry.id === order.market)));
  const options: SupplyOption[] = [];
  const seen = new Set<Good>();
  for (const { good, need, stopped } of flow.lines) {
    if (!need || stopped || room <= 0 || seen.has(good)) continue;
    seen.add(good);
    for (const source of warehouses) {
      const available = source.stock[good] ?? 0;
      if (source.id === store.id || !available) continue;
      const supplier = view.players.find(member => member.faction === player.faction && factoryId(member.id) === source.id);
      if (isFactorySite(source) && (!supplier || good === 'drone')) continue;
      const estimate = quote(view, source, store, good, Math.min(need, available, supplier ? 150 : Infinity));
      if (supplier) {
        options.push({ kind: 'direct', good, id: supplier.id, label: supplier.name, available, ...estimate, route: undefined,
          price: orders.find(order => order.side === 'ask' && order.good === good && order.member === supplier.id)?.price });
      } else options.push({ kind: 'freight', good, id: source.id, label: source.label, available, ...estimate });
    }
    const asks = orders.filter(order => order.good === good && order.side === 'ask').sort((a,b) => a.price - b.price);
    for (const order of asks) {
      const seller = warehouses.find(entry => entry.id === factoryId(order.member));
      const origin = order.market ? seller : hub;
      if (!origin) continue;
      const estimate = quote(view, origin, store, good, Math.min(need, order.amount), true);
      options.push({ kind: 'market', good, id: order.id, label: warehouses.find(entry => entry.id === order.market)?.label ?? 'Центральная биржа',
        price: order.price, market: order.market, available: order.amount, ...estimate, route: undefined });
    }
  }
  if (flow.fill !== undefined && flow.fill <= 60) {
    const inputs = new Set(flow.lines.map(line => line.good));
    const goods = (Object.keys(store.stock) as Good[]).filter(good => store.stock[good])
      .sort((a,b) => Number(inputs.has(a)) - Number(inputs.has(b)) || store.stock[b]! - store.stock[a]!);
    for (const good of goods) {
      const available = store.stock[good]!;
      for (const order of orders.filter(order => order.side === 'bid' && order.good === good)) {
        options.push({ kind: 'sell', good, id: order.id, label: warehouses.find(entry => entry.id === order.market)?.label ?? 'Центральная биржа',
          price: order.price, market: order.market, available: order.amount, amount: Math.min(available, order.amount) });
      }
      for (const site of warehouses) {
        if (!site.project || projectWarehouse(view, player.faction, site.project)?.id !== site.id) continue;
        const [name,,modules] = PROJECTS[site.project];
        const missing = modules.reduce((count, bill, index) => count + (site.projectModules?.includes(index) ? 0
          : (bill as Partial<Record<Good, number>>)[good] ?? 0), 0) - (site.stock[good] ?? 0);
        if (missing > 0) options.push({ kind: 'project', good, id: site.id, label: name, available,
          ...quote(view, store, site, good, Math.min(available, missing)) });
      }
      if (hub && good === goods[0]) options.push({ kind: 'export', good, id: hub.id, label: hub.label, available,
        ...quote(view, store, hub, good, available) });
    }
  }
  return options;
}

export function optionKey(item: SupplyOption): string {
  return encodeURIComponent([item.kind, item.good, item.id].join(':'));
}
