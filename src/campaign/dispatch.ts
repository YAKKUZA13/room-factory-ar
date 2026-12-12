import { canWithdrawCargo, parkIsOpen } from './factory-sites';
import { type CampaignCommand, type CampaignState, type CampaignView, type Faction, type Warehouse } from './model';
import { projectWarehouse } from './projects';
import { freightPlan } from './transport';
import { hasMaterials } from './world-model';

export type RouteCommand = Extract<CampaignCommand, { type: 'route' }>;

export function availableWarehouse(state: Pick<CampaignState, 'world'>, store: Warehouse, faction: Faction): boolean {
  return store.faction === faction && (store.park === undefined || parkIsOpen(state, store, faction))
    && (!store.project || state.world?.sectors[store.sector]?.owner === faction);
}

export function assignmentVehicle(command: CampaignCommand): string | undefined {
  if (command.type === 'route') return command.drone;
  if (command.type === 'world' && command.command.action === 'rebase') return command.command.vehicle;
}

export function controlledVehicle(command: CampaignCommand): string | undefined {
  if (command.type === 'cancel-route' || command.type === 'divert') return command.drone;
  if (command.type === 'world' && command.command.action === 'recall') return command.command.vehicle;
}

// A delayed cancellation or recall may only affect the original run, including on repeat routes.
export function controlTarget(state: CampaignState, command: CampaignCommand): string | undefined {
  const id = controlledVehicle(command);
  if (!id) return;
  const drone = state.drones.find(entry => entry.id === id);
  if (!drone) return;
  const phase = drone.phase === 'blocked' ? 'outbound' : drone.phase;
  return JSON.stringify([drone.trips, drone.until, phase, drone.route?.from, drone.route?.to, drone.inboundTo]);
}

// A vote holds a place on the dispatch board only. Goods and money are still live until execution.
export function inspectDispatch(state: CampaignState | CampaignView, faction: Faction, author: string, command: RouteCommand) {
  const drone = state.drones.find(vehicle => vehicle.id === command.drone && vehicle.faction === faction);
  if (!drone || drone.phase !== 'idle') return { reason: 'Назначить маршрут можно свободному борту.' };
  if (drone.route) return { reason: 'У транспорта уже есть назначенный маршрут. Выберите другой борт.' };
  const from = state.warehouses.find(store => store.id === command.from);
  const to = state.warehouses.find(store => store.id === command.to);
  if (!from || !to || !availableWarehouse(state, from, faction) || !availableWarehouse(state, to, faction))
    return { reason: 'Склад потерян или недоступен для этой фракции.' };
  if (!canWithdrawCargo(from, author)) return { reason: 'Вывоз с личного склада назначает владелец завода.' };
  const order = command.contract ? state.contracts.find(entry => entry.id === command.contract && entry.faction === faction) : undefined;
  if (command.contract && (!order || order.accepted >= order.quantity || order.supplier && order.supplier !== author
    || order.project && projectWarehouse(state, faction, order.project)?.id !== to.id))
    return { reason: 'Заказ недоступен или закреплён за другим поставщиком.' };
  const plan = freightPlan(state, drone, from, to, command.cargo, author, order, command.batteryBelow);
  const { trip } = plan;
  const terms = JSON.stringify([drone.home, from.sector, to.sector, trip.minutes, trip.pickup?.minutes,
    trip.fee, trip.fuel, trip.pickup?.waypoints, trip.loaded.waypoints, plan.payerId, order?.deadline]);
  const reason = plan.blocked ?? (order ? plan.wait : null)
    ?? (!plan.room ? 'На складе приёмки недостаточно места. Освободите склад.' : null)
    ?? (command.backhaul && !hasMaterials(to.stock, command.backhaul) ? 'На складе не хватает обратного груза.' : null);
  return { reason, terms, lastStart: plan.lastStart };
}
