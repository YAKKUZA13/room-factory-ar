import { cargoSize, type CampaignState, type Contract, type Drone, type Inventory, type Warehouse } from './model';
import { hasMaterials, transferMaterials } from './world-model';

export function reserveCargo(store: Warehouse, id: string, cargo: Inventory): boolean {
  if (store.reservations?.[id]) return true;
  if (!hasMaterials(store.stock, cargo)) return false;
  transferMaterials(store.stock, cargo, -1);
  (store.reservations ??= {})[id] = { ...cargo };
  return true;
}

export function loadReservation(store: Warehouse, id: string): Inventory | undefined {
  const cargo = store.reservations?.[id];
  if (cargo) delete store.reservations![id];
  return cargo;
}

export function usesContractReservation(contract: Contract): boolean {
  return !!(contract.requestedSupplier || contract.municipal || contract.project || contract.cooperative?.holdLot);
}

export function moveReservedCargo(store: Warehouse, source: string, target: string, cargo: Inventory): boolean {
  const reservations = store.reservations;
  if (!reservations) return false;
  if (reservations[target]) return hasMaterials(reservations[target], cargo);
  const existing = reservations[source];
  if (!existing || !hasMaterials(existing, cargo)) return false;
  transferMaterials(existing, cargo, -1);
  if (!cargoSize(existing)) delete reservations[source];
  reservations[target] = { ...cargo };
  return true;
}

export function reservePickup(state: CampaignState, store: Warehouse, drone: Drone): boolean {
  const route = drone.route!;
  const contract = state.contracts.find(order => order.id === route.contract && usesContractReservation(order));
  if (!contract) return reserveCargo(store, drone.id, route.cargo);
  return moveReservedCargo(store, contract.id, drone.id, route.cargo);
}

export function releaseReservation(store: Warehouse, id: string): void {
  const cargo = loadReservation(store, id);
  if (cargo) transferMaterials(store.stock, cargo, 1);
}

export function releaseOrderReservation(store: Warehouse, order: Contract, key: string): void {
  const amount = store.reservations?.[key]?.[order.good] ?? 0;
  if (order.municipal && amount) order.municipal.released = (order.municipal.released ?? 0) + amount;
  releaseReservation(store, key);
}

export function releaseRouteReservations(state: CampaignState, drone: Drone): void {
  if (!drone.route) return;
  const { from, to, contract: contractId } = drone.route;
  const source = state.warehouses.find(store => store.id === from);
  const target = state.warehouses.find(store => store.id === to);
  const contract = state.contracts.find(order => order.id === contractId && usesContractReservation(order));
  if (source && contract && contract.deadline <= state.minute) {
    releaseOrderReservation(source, contract, drone.id);
  } else if (source && contract && source.faction === drone.faction) {
    const cargo = loadReservation(source, drone.id);
    if (cargo) transferMaterials((source.reservations![contract.id] ??= {}), cargo, 1);
  } else if (source) {
    releaseReservation(source, drone.id);
  }
  if (target) releaseReservation(target, drone.id);
}
