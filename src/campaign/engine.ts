import { applyCommand } from '../core/commands';
import { ITEM_LABELS, RECIPES, recipeOf } from '../core/recipes';
import {
  ASSEMBLY, CAMPAIGN_MINUTES, CARGO_CAPACITY, CYCLE_MINUTES, FACTIONS, FACTION_NAMES, FACTION_PLAYER_LIMIT,
  MODULES, SUPPLY, SUPPLY_LIMIT, cargoSize, factoryId, fieldId, hubId, isCampaignProduct, warehouseLoad,
  type CampaignCommand, type CampaignState, type CampaignView, type Contract, type Drone,
  type Faction, type Inventory, type Player, type Role, type Warehouse,
} from './model';
import { departureBlock, estimateTrip, hasRoom, plannedFlightLeg, routeInRange } from './transport';
import { startFlight } from './flight';
import { makeSeasonReport, personalSeasonReport, recordContribution } from './contribution';
import { loadReservation, releaseRouteReservations, reserveCargo, reservePickup, usesContractReservation } from './reservations';
import { municipalFreightBalance } from './municipal';
import { claimRecoveredCargo, makePlayer, recoverCargo, recoverEquipment, runFactoryMinute } from './factory';
import { CARGO_COMPONENTS, TRANSPORT } from './content';
import { canWithdrawCargo, isFactorySite, newFactoryWarehouse, nextFactorySite, parkIsOpen } from './factory-sites';
import { WorldError, settleContract } from './market';
import { isNextSeasonCommand } from './governance';
import { equipmentFits, footprintFits } from './plant';
import { projectWarehouse } from './projects';
import { applyWorldCommand, assembleVehicle, canExportBuilding, resolveWorldCycle, startMaterials, updateWorldMinute } from './world';
import { factoryPolicy, hasMaterials as hasStock, prepareWorld, recordAchievement, transferMaterials } from './world-model';

export class CampaignError extends Error {}

function requireCondition(condition: unknown, message: string): asserts condition {
  if (!condition) throw new CampaignError(message);
}

export function warehouse(state: CampaignState, id: string): Warehouse {
  const result = state.warehouses.find(store => store.id === id);
  requireCondition(result, 'Склад не найден.');
  return result;
}

function ownWarehouse(state: CampaignState, id: string, faction: Faction): Warehouse {
  const store = warehouse(state, id);
  requireCondition(store.faction === faction, 'Склад принадлежит другой фракции.');
  requireCondition(availableWarehouse(state, store, faction), 'Склад сейчас недоступен.');
  return store;
}

function availableWarehouse(state: CampaignState, store: Warehouse, faction: Faction): boolean {
  return store.faction === faction && (store.park === undefined || parkIsOpen(state, store, faction))
    && (!store.project || state.world?.sectors[store.sector]?.owner === faction);
}

function addStock(stock: Inventory, cargo: Inventory): void { transferMaterials(stock, cargo, 1); }
function removeStock(stock: Inventory, cargo: Inventory): void { transferMaterials(stock, cargo, -1); }

function log(state: CampaignState, message: string, faction: Faction | null = null): void {
  state.events.push({ minute: state.minute, faction, message });
  if (state.events.length > 200) state.events.shift();
}

function addDrone(state: CampaignState, faction: Faction, home = hubId(faction)): void {
  if (state.world) {
    assembleVehicle(state, faction, 'cargo', home);
    return;
  }
  state.drones.push({
    id: `Cargo-${String(state.nextId++).padStart(2, '0')}`,
    faction, home, phase: 'idle', until: 0, trips: 0, cargo: {}, route: null,
  });
}

export function createCampaign(full = true): CampaignState {
  const state: CampaignState = {
    version: 1, startedAt: null, minute: 0, ended: false, winner: null, host: null, nextId: 1,
    players: [], warehouses: [], drones: [], contracts: [], purchases: [], owner: null, streak: 0,
    modules: { foundry: [], relay: [] }, quota: { foundry: 0, relay: 0 }, cycles: [], events: [],
  };
  for (const [index, faction] of FACTIONS.entries()) {
    state.warehouses.push(
      { id: hubId(faction), label: 'Сборочный хаб', faction, sector: index ? 5 : 1, capacity: 150, stock: { lithium: 12 } },
      { id: fieldId(faction), label: 'Литиевый узел', faction, sector: 3, capacity: 36, stock: {} },
    );
    addDrone(state, faction);
    addDrone(state, faction);
  }
  if (full) {
    state.warehouses = state.warehouses.filter(store => !store.id.endsWith('-field'));
    prepareWorld(state);
    startMaterials(state);
    for (const drone of state.drones) drone.vehicle = 'cargo';
  }
  return state;
}

export function joinCampaign(state: CampaignState, id: string, name: string, faction: Faction, role: Role,
  starter: Player['starterBlueprint'] = state.world ? 'incomplete' : 'complete'): Player {
  requireCondition(!state.ended, 'Кампания завершена.');
  requireCondition(state.players.filter(player => player.faction === faction).length < (state.world ? FACTION_PLAYER_LIMIT : 4), 'Во фракции заняты все места.');
  requireCondition(!state.players.some(player => player.name.toLocaleLowerCase('ru') === name.toLocaleLowerCase('ru')), 'Это имя уже занято.');
  const location = state.world ? nextFactorySite(state, faction) : { sector: faction === 'foundry' ? 0 : 6 };
  requireCondition(location, 'Во фракции нет свободных промышленных участков.');
  const player = makePlayer(id, name, faction, role, starter);
  state.players.push(player);
  state.host ??= id;
  state.warehouses.push(newFactoryWarehouse(player, location, Boolean(state.world)));
  return player;
}

export function campaignView(state: CampaignState, player: Player, minuteMs: number): CampaignView {
  const { players, nextId: _nextId, capturedPlants: _capturedPlants, ...rest } = state;
  const world = state.world && {
    ...state.world,
    orders: state.world.orders.filter(order => order.faction === player.faction),
    trades: state.world.trades.filter(trade => trade.faction === player.faction),
    policies: state.world.policies.filter(policy => policy.player === player.id),
    loans: state.world.loans.filter(loan => loan.player === player.id),
    achievements: Object.fromEntries(Object.entries(state.world.achievements).filter(([id]) => id === player.id)),
    report: personalSeasonReport(state.world.report, player.id),
    archive: state.world.archive.map(entry => ({ ...entry, report: personalSeasonReport(entry.report, player.id) })),
  };
  const rivalFactories: CampaignView['rivalFactories'] = {};
  const warehouses = state.warehouses.filter(store => {
    if (store.faction === player.faction) return availableWarehouse(state, store, player.faction);
    if (isFactorySite(store) || store.plot !== undefined) rivalFactories[store.sector] = (rivalFactories[store.sector] ?? 0) + 1;
    return false;
  });
  return {
    ...rest, world, minuteMs, player, rivalFactories,
    factionProposals: state.factionProposals?.filter(proposal => proposal.season === world?.season
      && (proposal.faction === player.faction || isNextSeasonCommand(proposal.command))),
    players: players.map(({ id, name, faction, role }) => ({ id, name, faction, role })),
    warehouses,
    contracts: state.contracts.filter(contract => contract.faction === player.faction),
    drones: state.drones.filter(drone => drone.faction === player.faction).map(drone => {
      if (drone.phase !== 'idle' || !drone.route) return drone;
      const { from, to, cargo, batteryBelow, operator } = drone.route;
      const contract = activeContract(state, drone.route.contract);
      const credits = contract?.municipal ? municipalFreightBalance(contract.municipal)
        : state.players.find(member => member.id === (contract?.requestedSupplier || contract?.project ? contract.buyer : operator))?.factory.credits ?? 0;
      return { ...drone, waitingFor: departureBlock(state, drone, warehouse(state, from), warehouse(state, to), cargo, credits, batteryBelow) };
    }),
    purchases: state.purchases.filter(purchase => state.warehouses.find(store => store.id === purchase.to)?.faction === player.faction),
    events: state.events.filter(event => !event.faction || event.faction === player.faction),
  };
}

function activeContract(state: CampaignState, id: string | null): Contract | undefined {
  return state.contracts.find(contract => contract.id === id && contract.deadline > state.minute && contract.accepted < contract.quantity
    && (!contract.project || projectWarehouse(state, contract.faction, contract.project)?.id === contract.to));
}

function takeOff(state: CampaignState, drone: Drone): void {
  const route = drone.route;
  if (!route || drone.phase !== 'idle') return;
  const from = warehouse(state, route.from);
  const to = warehouse(state, route.to);
  const contract = activeContract(state, route.contract);
  const allowedSource = !state.world || canWithdrawCargo(from, route.operator);
  const allowedBackhaul = !state.world || canWithdrawCargo(to, route.operator);
  if ((route.contract && !contract) || !availableWarehouse(state, from, drone.faction) || !availableWarehouse(state, to, drone.faction) || !allowedSource) {
    releaseRouteReservations(state, drone);
    drone.route = null;
    return;
  }
  if (state.world && !reservePickup(state, from, drone)) return;
  if (state.world && route.backhaul && cargoSize(route.backhaul) && allowedBackhaul) reserveCargo(to, drone.id, route.backhaul);
  const payer = state.players.find(player => player.id === (contract?.requestedSupplier || contract?.project ? contract.buyer : route.operator));
  const credits = contract?.municipal ? municipalFreightBalance(contract.municipal) : payer?.factory.credits ?? 0;
  if (!payer || departureBlock(state, drone, from, to, route.cargo, credits, route.batteryBelow)) return;
  const home = warehouse(state, drone.home);
  const pickup = plannedFlightLeg(state, drone, home, from);
  const pickupMinutes = pickup[1];
  if (state.world) {
    const { fee, fuel } = estimateTrip(state, drone, from, to);
    if (contract?.municipal) contract.municipal.freightSpent += fee;
    else payer.factory.credits -= fee;
    state.world.treasury[drone.faction] += fee;
    removeStock(home.stock, { fuel });
  }
  drone.phase = 'outbound';
  startFlight(drone, state.minute, home, pickup, plannedFlightLeg(state, drone, from, to));
  if (state.world && pickupMinutes > 0) {
    drone.phase = 'pickup';
    drone.pickupAt = state.minute + pickupMinutes;
    log(state, `${drone.id} направляется за грузом · ${from.label}.`, drone.faction);
  } else {
    if (state.world) drone.cargo = loadReservation(from, drone.id)!;
    else {
      removeStock(from.stock, route.cargo);
      drone.cargo = { ...route.cargo };
    }
    log(state, `${drone.id} загрузил ${cargoSize(drone.cargo)} ед. · ${from.label} → ${to.label}.`, drone.faction);
  }
}

function returnHome(state: CampaignState, drone: Drone, from: Warehouse): void {
  drone.phase = 'returning';
  const to = warehouse(state, drone.inboundTo ?? drone.home);
  const leg = plannedFlightLeg(state, drone, from, to);
  leg[1] = Math.max(1, leg[1]);
  startFlight(drone, state.minute, from, leg);
}

function advanceDrone(state: CampaignState, drone: Drone): void {
  if (drone.phase === 'idle') {
    takeOff(state, drone);
    return;
  }
  if (drone.phase === 'pickup') {
    if (state.minute < drone.pickupAt!) return;
    const from = warehouse(state, drone.flight![1]!.warehouse);
    const route = drone.route;
    drone.pickupAt = undefined;
    const to = route && warehouse(state, route.to);
    const canLoad = route && to && availableWarehouse(state, from, drone.faction) && availableWarehouse(state, to, drone.faction)
      && (!route.contract || activeContract(state, route.contract));
    const cargo = canLoad ? loadReservation(from, drone.id) : undefined;
    if (!cargo) {
      releaseRouteReservations(state, drone);
      drone.route = null;
      returnHome(state, drone, from);
      return;
    }
    drone.cargo = cargo;
    drone.phase = 'outbound';
    log(state, `${drone.id} загрузил ${cargoSize(cargo)} ед. · ${from.label}.`, drone.faction);
  }
  if (state.minute < drone.until) return;
  if (drone.phase === 'repositioning') {
    const destination = drone.pendingHome && warehouse(state, drone.pendingHome);
    drone.pendingHome = undefined;
    if (destination && !availableWarehouse(state, destination, drone.faction)) {
      returnHome(state, drone, destination);
      return;
    }
    if (destination) drone.home = destination.id;
    drone.flight = undefined;
    drone.phase = 'idle';
    log(state, `${drone.id} перебазирован · ${warehouse(state, drone.home).label}`, drone.faction);
    return;
  }
  if (drone.phase === 'returning' || drone.phase === 'return-blocked') {
    if (drone.inboundTo) {
      const delivery = warehouse(state, drone.inboundTo);
      if (!availableWarehouse(state, delivery, drone.faction)) {
        drone.inboundTo = drone.home;
        returnHome(state, drone, delivery);
        return;
      }
      if (!hasRoom(delivery, drone.cargo)) {
        if (drone.phase !== 'return-blocked') log(state, `${drone.id} ждёт разгрузки обратного груза · ${delivery.label}.`, drone.faction);
        drone.phase = 'return-blocked';
        return;
      }
      addStock(delivery.stock, drone.cargo);
      log(state, `${drone.id} доставил обратный груз в «${delivery.label}».`, drone.faction);
      drone.cargo = {};
      drone.inboundTo = undefined;
      if (delivery.id !== drone.home) {
        returnHome(state, drone, delivery);
        return;
      }
    }
    const landing = drone.flight?.at(-1)?.warehouse;
    if (landing && landing !== drone.home && !availableWarehouse(state, warehouse(state, landing), drone.faction)) {
      returnHome(state, drone, warehouse(state, landing));
      return;
    }
    drone.trips++;
    drone.flight = undefined;
    const [, , , , charge, service] = TRANSPORT[drone.vehicle ?? 'cargo'];
    drone.phase = drone.trips % service === 0 ? 'maintenance' : 'charging';
    const dock = warehouse(state, drone.home);
    const serviced = !!state.world && drone.phase === 'maintenance' && (dock.stock.lubricant ?? 0) > 0;
    if (serviced) removeStock(dock.stock, { lubricant: 1 });
    const site = state.world?.sectors[dock.sector];
    const fast = site?.kind === 'logistic' && site.owner === drone.faction;
    drone.until = state.minute + (drone.phase === 'maintenance' ? serviced ? 12 : 24 : Math.ceil(charge * (fast ? 0.6 : 1)));
    return;
  }
  if (drone.phase === 'charging' || drone.phase === 'maintenance') {
    drone.phase = 'idle';
    takeOff(state, drone);
    return;
  }

  const route = drone.route;
  if (!route) throw new Error('В полёте отсутствует маршрут.');
  const destination = warehouse(state, route.to);
  const order = state.contracts.find(entry => entry.id === route.contract);
  const lostProjectSite = order?.project && projectWarehouse(state, order.faction, order.project)?.id !== destination.id;
  if (order && usesContractReservation(order) && (order.deadline <= state.minute || lostProjectSite)) {
    releaseRouteReservations(state, drone);
    drone.route = null;
    const source = warehouse(state, route.from);
    drone.inboundTo = availableWarehouse(state, source, drone.faction) ? source.id : drone.home;
    log(state, `${lostProjectSite ? 'Стройплощадка заказа недоступна' : 'Срок заказа истёк'} · ${order.id}. ${drone.id} возвращает груз поставщику.`, drone.faction);
    returnHome(state, drone, destination);
    return;
  }
  if (!availableWarehouse(state, destination, drone.faction) || !hasRoom(destination, drone.cargo)) {
    if (drone.phase !== 'blocked') {
      log(state, `${drone.id} ждёт разгрузки: ${destination.label} ${destination.faction === drone.faction ? 'переполнен' : 'недоступен'}.`, drone.faction);
      if (drone.trips >= 4) recordAchievement(state, route.operator, 'Жертва собственного оптимизатора');
    }
    drone.phase = 'blocked';
    return;
  }
  addStock(destination.stock, drone.cargo);
  const contract = activeContract(state, route.contract);
  const operator = state.players.find(player => player.id === route.operator);
  if (operator && state.world && !drone.recalled) recordContribution(operator, state.minute, 'delivered', cargoSize(drone.cargo));
  if (contract && (!contract.supplier || contract.supplier === route.operator)) {
    const accepted = Math.min(contract.quantity - contract.accepted, drone.cargo[contract.good] ?? 0);
    if (!operator) throw new Error('Не найден исполнитель контракта.');
    contract.accepted += accepted;
    operator.factory.credits += accepted * contract.price;
    if (state.world && accepted > 0 && contract.accepted === contract.quantity) recordContribution(operator, state.minute, 'orders', 1);
    if (contract.municipal) removeStock(destination.stock, { [contract.good]: accepted });
    log(state, `Контракт ${contract.id}: принято ${accepted} ед., выплачено ${accepted * contract.price} кр.`, drone.faction);
  }
  log(state, `${drone.id} разгрузил ${cargoSize(drone.cargo)} ед. · ${destination.label}`, drone.faction);
  drone.cargo = {};
  const allowedBackhaul = !state.world || canWithdrawCargo(destination, route.operator);
  const reservedBackhaul = allowedBackhaul ? loadReservation(destination, drone.id) : undefined;
  if (!allowedBackhaul) releaseRouteReservations(state, drone);
  if (allowedBackhaul && !drone.recalled && route.backhaul && cargoSize(route.backhaul) && (reservedBackhaul || hasStock(destination.stock, route.backhaul))) {
    if (!reservedBackhaul) removeStock(destination.stock, route.backhaul);
    drone.cargo = reservedBackhaul ?? { ...route.backhaul };
    drone.inboundTo = route.from;
  } else if (drone.trips >= 10) recordAchievement(state, route.operator, 'Мастер пустого рейса');
  drone.recalled = false;
  if (!route.repeat) drone.route = null;
  returnHome(state, drone, destination);
}

function resolveCycle(state: CampaignState): void {
  const kits = { foundry: 0, relay: 0 };
  for (const faction of FACTIONS) {
    const stock = warehouse(state, fieldId(faction)).stock;
    while (kits[faction] < SUPPLY_LIMIT && hasStock(stock, SUPPLY)) {
      removeStock(stock, SUPPLY);
      kits[faction]++;
    }
  }
  const previous = state.owner;
  const [first, second] = FACTIONS;
  if (kits[first] === kits[second]) {
    state.owner = kits[first] > 0 ? previous : null;
  } else {
    state.owner = kits[first] > kits[second] ? first : second;
  }
  state.streak = state.owner ? (state.owner === previous ? state.streak + 1 : 1) : 0;
  for (const faction of FACTIONS) state.quota[faction] = state.owner === faction ? 24 : 0;
  const cycle = state.minute / CYCLE_MINUTES;
  state.cycles.push({ cycle, kits, owner: state.owner });
  log(state, `Цикл ${cycle}: комплекты ${kits[first]} / ${kits[second]}. ${state.owner ? 'Узел удерживает ' + FACTION_NAMES[state.owner] : 'Узел нейтрален'}.`);
  if (state.owner && state.streak >= 2 && state.modules[state.owner].length === Object.keys(MODULES).length) {
    state.winner = state.owner;
    state.ended = true;
    log(state, `${FACTION_NAMES[state.owner]} удерживал узел ${state.streak} цикла и ввёл ретранслятор в строй.`);
  }
}

export function advanceCampaign(state: CampaignState, now: number, minuteMs: number): void {
  if (state.startedAt === null || state.ended) return;
  const duration = state.world?.duration ?? CAMPAIGN_MINUTES;
  const target = Math.min(duration, Math.floor((now - state.startedAt) / minuteMs));
  while (state.minute < target && !state.ended) {
    state.minute++;
    const day = new Date(state.startedAt + state.minute * 60_000).toISOString().slice(0, 10);
    for (const player of state.players) runFactoryMinute(player, warehouse(state, factoryId(player.id)), day, state);
    for (const [site, plant] of Object.entries(state.capturedPlants ?? {})) {
      const store = warehouse(state, site);
      if (state.world?.sectors[store.sector]?.owner !== store.faction) continue;
      if (plant.policy?.salvage) claimRecoveredCargo(plant.policy, store);
      runFactoryMinute(plant, store, day, state);
    }
    state.purchases = state.purchases.filter(purchase => {
      if (purchase.arrives > state.minute) return true;
      const store = warehouse(state, purchase.to);
      if (warehouseLoad(store) + purchase.quantity > store.capacity) return true;
      const good = purchase.good ?? 'lithium';
      addStock(store.stock, { [good]: purchase.quantity });
      log(state, `Принята поставка: ${ITEM_LABELS[good]} × ${purchase.quantity} · ${store.label}`, store.faction);
      return false;
    });
    for (const drone of state.drones) advanceDrone(state, drone);
    for (const contract of state.contracts) {
      if (contract.deadline === state.minute) settleContract(state, contract);
      else if (contract.deadline > state.minute && contract.project
        && projectWarehouse(state, contract.faction, contract.project)?.id !== contract.to) {
        contract.deadline = state.minute;
        settleContract(state, contract);
      }
    }
    updateWorldMinute(state);
    if (state.minute % CYCLE_MINUTES === 0) {
      if (state.world) resolveWorldCycle(state);
      else resolveCycle(state);
    }
    if (state.minute === duration && !state.ended) {
      state.ended = true;
      log(state, 'Кампания завершена. Ни одна фракция не выполнила условия победы.');
    }
    if (state.ended) {
      if (state.world) state.world.report = makeSeasonReport(state.players);
      for (const contract of state.contracts) {
        if (contract.deadline <= state.minute) continue;
        settleContract(state, contract);
        contract.deadline = state.minute;
      }
    }
  }
}

export function applyCampaignCommand(state: CampaignState, player: Player, command: CampaignCommand, now: number): void {
  if (command.type === 'vote') throw new CampaignError('Голосование обрабатывается сервером фракции.');
  if (command.type === 'world') {
    try {
      applyWorldCommand(state, player, command.command);
    } catch (error) {
      if (error instanceof WorldError) throw new CampaignError(error.message);
      throw error;
    }
    return;
  }
  if (command.type === 'start') {
    requireCondition(state.host === player.id && state.startedAt === null, 'Запуск доступен организатору до начала кампании.');
    requireCondition(FACTIONS.every(faction => state.players.some(member => member.faction === faction)), 'Нужен хотя бы один игрок в каждой фракции.');
    state.startedAt = now;
    log(state, 'Кампания началась.');
    return;
  }
  requireCondition(!state.ended, 'Кампания завершена.');
  if (command.type === 'edit') {
    requireCondition(command.revision === player.revision, 'Завод изменился в другой вкладке. Повторите действие.');
    const edit = command.command;
    requireCondition(edit.type !== 'reset-factory', 'Завод кампании нельзя заменить.');
    if (edit.type === 'place' || edit.type === 'configure') {
      requireCondition(!['parts', 'export', 'ship-drone'].includes(edit.recipe ?? (edit.type === 'place' && edit.buildingType === 'processor' ? 'parts' : '')), 'Выберите производственный рецепт. Продажа идёт через контракты.');
      requireCondition(edit.resource !== 'lithium', 'Литий для станции ячеек поступает со склада.');
      const research = edit.recipe && RECIPES[edit.recipe].research;
      requireCondition(!research || state.world?.technologies[player.faction].some(id => id === research),
        'Рецепт ещё не исследован.');
    }
    if (state.world && edit.type === 'toggle' && edit.enabled) {
      const building = player.factory.buildings.find(candidate => candidate.id === edit.id);
      const research = building?.type === 'processor' && recipeOf(building).research;
      requireCondition(!research || state.world.technologies[player.faction].some(id => id === research),
        'Рецепт ещё не исследован.');
    }
    const result = applyCommand(player.factory, edit);
    requireCondition(result.ok, result.ok ? '' : result.error.message);
    if (state.world) {
      const policy = factoryPolicy(player);
      requireCondition(footprintFits(result.value, policy), 'Модуль пересекает площадь промышленного оборудования.');
      if (edit.type === 'configure' && edit.recipe !== undefined) {
        const building = result.value.buildings.find(candidate => candidate.id === edit.id)!;
        const current = player.factory.buildings.find(candidate => candidate.id === edit.id)!;
        const equipment = policy.machinery[edit.id]?.equipment ?? 'standard';
        requireCondition(current.recipe === building.recipe || equipmentFits(building, equipment), 'Снимите несовместимое оборудование перед сменой рецепта.');
      }
      if (edit.type === 'remove') {
        const building = player.factory.buildings.find(candidate => candidate.id === edit.id)!;
        recoverCargo(policy, warehouse(state, factoryId(player.id)), [...building.buffer, ...(building.output ?? [])]);
        recoverEquipment(policy, policy.machinery[edit.id]);
        delete policy.machinery[edit.id];
        policy.imports = policy.imports.filter(id => id !== edit.id);
        if (policy.interruptible) policy.interruptible = policy.interruptible.filter(id => id !== edit.id);
      }
    }
    player.factory = result.value;
    player.ports = player.ports.filter(id => state.world ? canExportBuilding(player, id) : isCampaignProduct(outputForPort(player, id)));
    player.revision++;
    return;
  }
  if (command.type === 'port') {
    requireCondition(state.world ? canExportBuilding(player, command.building) : isCampaignProduct(outputForPort(player, command.building)),
      'Выберите производственный модуль.');
    player.ports = player.ports.filter(id => id !== command.building);
    if (command.enabled) player.ports.push(command.building);
    return;
  }
  requireCondition(state.startedAt !== null, 'Дождитесь начала кампании.');
  const hub = warehouse(state, hubId(player.faction));
  switch (command.type) {
    case 'route': {
      const drone = state.drones.find(asset => asset.id === command.drone && asset.faction === player.faction);
      requireCondition(drone?.phase === 'idle', 'Назначить маршрут можно свободному борту.');
      requireCondition(!state.world || !drone.route, 'У транспорта уже есть назначенный маршрут. Снимите его перед новым рейсом.');
      const from = ownWarehouse(state, command.from, player.faction);
      const to = ownWarehouse(state, command.to, player.faction);
      if (state.world) {
        requireCondition(canWithdrawCargo(from, player.id),
          'Вывоз с личного склада назначает владелец завода. Оформите прямой заказ поставщику.');
        requireCondition(!cargoSize(command.backhaul ?? {}) || canWithdrawCargo(to, player.id),
          'Обратный груз с личного склада может отправить его владелец.');
      }
      const capacity = state.world ? TRANSPORT[drone.vehicle ?? 'cargo'][1] : CARGO_CAPACITY;
      requireCondition(from.id !== to.id && cargoSize(command.cargo) <= Math.min(capacity, to.capacity)
        && cargoSize(command.cargo) > 0 && cargoSize(command.backhaul ?? {}) <= Math.min(capacity, from.capacity),
        `Укажите разные склады и груз в пределах ${capacity} ед.`);
      requireCondition(routeInRange(state, drone, from, to), 'Маршрут выходит за дальность или отсутствует железнодорожное соединение.');
      if (command.contract) {
        const contract = activeContract(state, command.contract);
        requireCondition(contract && contract.faction === player.faction && contract.buyer !== player.id
          && to.id === (contract.to ?? hub.id) && (command.cargo[contract.good] ?? 0) > 0, 'Контракт требует груз другого игрока с доставкой в хаб.');
        requireCondition(!contract.supplier || contract.supplier === player.id, 'Контракт закреплён за другим поставщиком.');
        requireCondition(from.id === factoryId(player.id), 'Отправьте контрактный груз со своего завода.');
        if (usesContractReservation(contract)) {
          requireCondition(contract.supplier === player.id && !command.repeat && !cargoSize(command.backhaul ?? {})
            && cargoSize(command.cargo) === command.cargo[contract.good]
            && hasStock(from.reservations?.[contract.id] ?? {}, command.cargo),
          'Для этого заказа отправьте зарезервированную партию отдельным рейсом.');
        }
      }
      drone.route = { from: from.id, to: to.id, cargo: command.cargo, repeat: command.repeat,
        batteryBelow: command.batteryBelow, contract: command.contract, operator: player.id, backhaul: command.backhaul };
      takeOff(state, drone);
      break;
    }
    case 'cancel-route': {
      const drone = state.drones.find(asset => asset.id === command.drone && asset.faction === player.faction);
      requireCondition(drone?.route, 'Нет назначенного маршрута.');
      if (drone.phase === 'outbound' || drone.phase === 'blocked' || drone.phase === 'return-blocked') drone.route.repeat = false;
      else {
        releaseRouteReservations(state, drone);
        if (drone.phase === 'pickup') {
          drone.until = drone.pickupAt!;
          drone.flight = drone.flight?.slice(0, 2);
        }
        drone.route = null;
      }
      break;
    }
    case 'divert': {
      const drone = state.drones.find(asset => asset.id === command.drone && asset.faction === player.faction);
      requireCondition(drone?.phase === 'blocked' || drone?.phase === 'return-blocked', 'Перенаправление доступно борту, ожидающему разгрузки.');
      const from = warehouse(state, drone.inboundTo ?? drone.route?.to ?? drone.home);
      const to = ownWarehouse(state, command.to, player.faction);
      requireCondition(from.id !== to.id, 'Выберите другой склад.');
      requireCondition(routeInRange(state, drone, from, to), 'Склад недоступен для этого борта.');
      if (drone.phase === 'return-blocked') {
        drone.inboundTo = to.id;
        drone.phase = 'returning';
        startFlight(drone, state.minute, from, plannedFlightLeg(state, drone, from, to));
        break;
      }
      requireCondition(drone.route, 'Маршрут не найден.');
      releaseRouteReservations(state, drone);
      drone.route = { ...drone.route, to: to.id, repeat: false, contract: null, backhaul: undefined };
      drone.phase = 'outbound';
      startFlight(drone, state.minute, from, plannedFlightLeg(state, drone, from, to));
      log(state, `${drone.id} перенаправлен · ${to.label}`, player.faction);
      break;
    }
    case 'contract': {
      const total = command.price * command.quantity;
      requireCondition(command.good !== 'drone' && player.factory.credits >= total, 'Недостаточно кредитов или товар недоступен для контракта.');
      const requestedSupplier = command.supplier ? state.players.find(member => member.id === command.supplier) : undefined;
      requireCondition(!command.supplier || (state.world && requestedSupplier?.faction === player.faction && requestedSupplier.id !== player.id),
        'Укажите другого участника своей фракции.');
      if (requestedSupplier) {
        requireCondition(command.quantity <= warehouse(state, factoryId(requestedSupplier.id)).capacity
          && command.quantity <= warehouse(state, factoryId(player.id)).capacity, 'Партия превышает вместимость заводского склада.');
      }
      player.factory.credits -= total;
      state.contracts.push({ id: `К-${state.nextId++}`, buyer: player.id, faction: player.faction,
        good: command.good, quantity: command.quantity, price: command.price, accepted: 0,
        ...(requestedSupplier ? { requestedSupplier: requestedSupplier.id, to: factoryId(player.id) } : {}),
        deadline: Math.min(state.world?.duration ?? CAMPAIGN_MINUTES, state.minute + command.hours * 60) });
      break;
    }
    case 'lithium': {
      requireCondition(!state.world, 'Внешняя закупка отключена. Перевезите литий со склада фракции или месторождения.');
      const cheap = Math.min(state.quota[player.faction], command.quantity);
      const cost = cheap * 3 + (command.quantity - cheap) * 12;
      requireCondition(player.factory.credits >= cost, 'Недостаточно кредитов для закупки.');
      requireCondition(state.purchases.filter(order => order.to === hub.id).length < 4, 'У хаба уже четыре заказа в пути или на разгрузке.');
      player.factory.credits -= cost;
      state.quota[player.faction] -= cheap;
      state.purchases.push({ id: `Л-${state.nextId++}`, to: hub.id, quantity: command.quantity, arrives: state.minute + (cheap === command.quantity ? 12 : 45) });
      break;
    }
    case 'commission': {
      requireCondition(state.drones.filter(drone => drone.faction === player.faction).length < (state.world ? 32 : 8), 'Все места в ангаре заняты.');
      const own = warehouse(state, factoryId(player.id));
      if ((own.stock.drone ?? 0) > 0) {
        removeStock(own.stock, { drone: 1 });
        addDrone(state, player.faction, own.id);
      } else {
        const bill = state.world ? CARGO_COMPONENTS : ASSEMBLY;
        requireCondition(hasStock(hub.stock, bill), 'Доставьте комплект Cargo-02 в хаб. Состав комплекта указан в разделе флота.');
        removeStock(hub.stock, bill);
        addDrone(state, player.faction);
      }
      log(state, 'Флот пополнился новым Cargo-02.', player.faction);
      break;
    }
    case 'module': {
      requireCondition(!state.modules[player.faction].includes(command.module), 'Модуль уже установлен.');
      const module = MODULES[command.module];
      requireCondition(hasStock(hub.stock, module.inputs), 'Хабу не хватает компонентов для модуля.');
      removeStock(hub.stock, module.inputs);
      state.modules[player.faction].push(command.module);
      log(state, `Ретранслятор: установлен модуль «${module.name}».`, player.faction);
      break;
    }
  }
}

function outputForPort(player: Player, id: string) {
  const building = player.factory.buildings.find(candidate => candidate.id === id && candidate.type === 'processor');
  return building && recipeOf(building).output;
}
