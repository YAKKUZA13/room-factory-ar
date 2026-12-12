import { makePlayer, recoverCargo } from './factory';
import { isFactorySite, newFactoryWarehouse, nextFactorySite } from './factory-sites';
import { publish, settleContract } from './market';
import { factoryId, hubId, operationWarehouse, type CampaignState, type Faction } from './model';
import { releaseReservation, releaseRouteReservations } from './reservations';
import { factoryPolicy } from './world-model';

export function transferCapturedSites(state: CampaignState, sector: number, victor: Faction): void {
  const world = state.world!;
  const captured = state.warehouses.filter(store => store.sector === sector && store.faction !== victor);
  if (!captured.length) return;
  const sitesById = new Map(captured.map(store => [store.id, store]));
  const displaced = new Map(state.players.filter(player => sitesById.has(factoryId(player.id))).map(player => [player.id, player]));
  const renamed = new Map<string, string>();
  const remap = (id: string) => renamed.get(id) ?? id;

  for (const contract of state.contracts) {
    if (contract.deadline <= state.minute || contract.accepted === contract.quantity) continue;
    if (!(contract.to && sitesById.has(contract.to)) && !(contract.supplier && displaced.has(contract.supplier))
      && !(contract.requestedSupplier && displaced.has(contract.requestedSupplier))) continue;
    contract.deadline = state.minute;
    settleContract(state, contract);
  }
  world.orders = world.orders.filter(order => {
    const owner = displaced.get(order.member);
    if (!owner) return true;
    const store = sitesById.get(factoryId(owner.id))!;
    if (order.side === 'bid') owner.factory.credits += order.price * order.amount;
    else if (!order.market) recoverCargo(factoryPolicy(owner), store, Array.from({ length: order.amount }, () => order.good));
    return false;
  });
  for (const drone of state.drones) {
    if (!drone.route || (!sitesById.has(drone.route.from) && !sitesById.has(drone.route.to) && !sitesById.has(drone.home))) continue;
    releaseRouteReservations(state, drone);
    if (drone.phase === 'idle' || drone.phase === 'charging' || drone.phase === 'maintenance') drone.route = null;
  }

  for (const store of captured) {
    for (const reservation of Object.keys(store.reservations ?? {})) releaseReservation(store, reservation);
    if (store.id === operationWarehouse(store.faction, sector) || isFactorySite(store)) {
      renamed.set(store.id, `captured-${state.nextId++}`);
      store.id = remap(store.id);
    }
    store.faction = victor;
  }
  for (const line of world.regionalLines) {
    if (line.sector !== sector || line.faction === victor) continue;
    line.warehouse = remap(line.warehouse ?? operationWarehouse(line.faction, sector));
    line.faction = victor;
  }
  world.operations = world.operations.filter(operation => operation.sector !== sector || operation.faction === victor);

  for (const drone of state.drones) {
    const lostHome = sitesById.has(drone.home);
    drone.home = remap(drone.home);
    if (drone.route) {
      drone.route.from = remap(drone.route.from);
      drone.route.to = remap(drone.route.to);
    }
    if (drone.lastUnload) drone.lastUnload.warehouse = remap(drone.lastUnload.warehouse);
    if (drone.pendingHome) drone.pendingHome = remap(drone.pendingHome);
    if (drone.inboundTo) drone.inboundTo = remap(drone.inboundTo);
    for (const stop of drone.flight ?? []) stop.warehouse = remap(stop.warehouse);
    if (!lostHome) continue;
    if (drone.phase === 'idle' || drone.phase === 'charging' || drone.phase === 'maintenance') {
      delete drone.lastUnload;
      drone.faction = victor;
    } else drone.home = hubId(drone.faction);
  }
  for (const contract of state.contracts) if (contract.to) contract.to = remap(contract.to);
  for (const purchase of state.purchases) purchase.to = remap(purchase.to);

  for (const member of displaced.values()) {
    const store = sitesById.get(factoryId(member.id))!;
    const site = store.id;
    store.label = `Захваченный завод «${member.name}»`;
    const plants = state.capturedPlants ??= {};
    plants[site] = { ...member, id: site, faction: victor, lastActiveMinute: undefined, produced: {}, contribution: undefined };
    const location = nextFactorySite(state, member.faction);
    if (!location) throw new Error('В столице нет места для восстановления завода.');
    const starter = makePlayer(member.id, member.name, member.faction, member.role, 'incomplete');
    starter.factory.credits = member.factory.credits;
    Object.assign(member, starter, { revision: member.revision + 1, policy: undefined, lastActiveMinute: state.minute,
      contribution: member.contribution, produced: member.produced });
    state.warehouses.push(newFactoryWarehouse(member, location, true));
    publish(state, `Завод «${member.name}» захвачен. Новый участок открыт на своей территории.`, member.faction);
  }
  for (const store of captured) {
    const plant = state.capturedPlants?.[store.id];
    if (plant) plant.faction = victor;
  }
  publish(state, `Сектор ${world.sectors[sector]!.name}: под контроль перешло площадок и складов — ${captured.length}.`, victor);
}
