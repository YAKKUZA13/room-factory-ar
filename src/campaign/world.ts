import { startFlight } from './flight';
import { transferCapturedSites } from './capture';
import { makeSeasonReport, recordContribution } from './contribution';
import { isCampaignProduct, cargoSize, factoryId, hubId, fieldId, operationWarehouse, warehouseLoad, FACTIONS, FACTION_NAMES, FACTION_PLAYER_LIMIT, type CampaignState, type Drone, type Faction, type Player } from './model';
import { ensureParkDepots, newFactoryWarehouse, nextFactorySite } from './factory-sites';
import { releaseRouteReservations } from './reservations';
import { EQUIPMENT, PROJECTS, TRANSPORT, capital, getResearch, neighbors, type ProjectId, type Sector, type TransportId } from './content';
import { canSupplyProjectSector, planTransportLeg } from './transport';
import { createWorld, factoryPolicy, hasMaterials, recordAchievement, transferMaterials, type WorldCommand } from './world-model';
import { check, closeInactiveParkOrders, operationalMarket, publish, recordWorldFinances, warehouseFor } from './market';
import { equipmentFits, footprintFits } from './plant';
import { hasProject, installedProjectModules, projectWarehouse } from './projects';
import { deployUnits, recoverUnits, resolveFrontCycle, updateFrontMinute } from './front';
import { claimRecoveredCargo, equipmentPurchasePrice, makePlayer, recoverCargo, recoverEquipment } from './factory';
import { RECIPES, recipeInputs, recipeOf } from '../core/recipes';

export function assembleVehicle(state: CampaignState, faction: Faction, vehicle: TransportId, home: string): Drone {
  const [name] = TRANSPORT[vehicle];
  const drone: Drone = { id: `${name} №${state.nextId++}`, faction, home, vehicle, phase: 'idle',
    until: 0, trips: 0, cargo: {}, route: null };
  state.drones.push(drone);
  return drone;
}

function completeProject(state: CampaignState, player: Player, project: ProjectId): void {
  recordAchievement(state, player.id, 'Отец отечественной промышленности');
  if (project === 'mobile') {
    const expanded = state.world!.expandedStorage ??= {};
    if (expanded[player.faction]) return;
    expanded[player.faction] = true;
    for (const store of state.warehouses.filter(entry => entry.faction === player.faction)) store.capacity += 128;
  }
}

function extractionQuota(sector: Sector): number {
  return sector.kind === 'mine' ? Math.min(96, 24 + sector.held * 12) : 0;
}

function assignStarterPlant(state: CampaignState, member: Player, faction: Faction): void {
  const location = nextFactorySite(state, faction);
  check(location, 'Во фракции нет свободных промышленных участков.');
  const starter = makePlayer(member.id, member.name, faction, member.role, member.starterBlueprint ?? 'incomplete');
  Object.assign(member, starter, { revision: member.revision + 1, policy: undefined, lastActiveMinute: 0, contribution: undefined });
  state.warehouses = state.warehouses.filter(store => store.id !== factoryId(member.id));
  state.warehouses.push(newFactoryWarehouse(member, location, true));
}

function nextSeason(state: CampaignState, player: Player, weeks: number): void {
  check(state.host === player.id && state.ended, 'Следующий сезон запускает организатор после завершения кампании.');
  const previous = state.world!;
  const world = createWorld();
  world.archive = [...previous.archive, { season: previous.season, winner: state.winner, duration: state.minute,
    report: previous.report ?? makeSeasonReport(state.players) }];
  world.season = previous.season + 1;
  world.duration = weeks * 7 * 24 * 60;
  world.achievements = previous.achievements;
  state.world = world;
  state.startedAt = null;
  state.minute = 0;
  state.ended = false;
  state.winner = null;
  state.owner = null;
  state.streak = 0;
  state.cycles = [];
  state.events = [];
  state.contracts = [];
  state.factionProposals = [];
  state.purchases = [];
  state.capturedPlants = undefined;
  state.drones = [];
  state.modules = { foundry: [], relay: [] };
  state.quota = { foundry: 0, relay: 0 };
  state.warehouses = FACTIONS.map(faction => ({ id: hubId(faction), label: 'Сборочный хаб', faction,
    sector: capital(state, faction)!.id, capacity: 2048, stock: { lithium: 12 } }));
  startMaterials(state);
  for (const member of state.players) assignStarterPlant(state, member, member.faction);
  for (const faction of FACTIONS) {
    assembleVehicle(state, faction, 'cargo', hubId(faction));
    assembleVehicle(state, faction, 'cargo', hubId(faction));
  }
  publish(state, `Сезон ${world.season}. Фракции вернулись к промышленному развёртыванию.`);
}

export function applyWorldCommand(state: CampaignState, player: Player, command: WorldCommand): void {
  const world = state.world;
  check(world, 'В этом сезоне действует базовый набор правил.');
  if (command.action === 'next') {
    nextSeason(state, player, command.weeks);
    return;
  }
  if (command.action === 'switch-faction') {
    check(world.season > 1 && state.startedAt === null && !state.ended, 'Сторону можно сменить в лобби нового сезона.');
    check(command.faction !== player.faction, 'Вы уже состоите в этой фракции.');
    check(state.players.filter(member => member.faction === command.faction).length < FACTION_PLAYER_LIMIT, 'Во фракции заняты все места.');
    assignStarterPlant(state, player, command.faction);
    return;
  }
  check(!state.ended, 'Кампания завершена.');
  const hub = warehouseFor(state, hubId(player.faction));
  const faction = player.faction;
  const unlocked = world.technologies[faction];
  const policy = factoryPolicy(player);
  switch (command.action) {
    case 'factory': {
      const building = player.factory.buildings.find(candidate => candidate.id === command.building);
      const equipment = EQUIPMENT[command.equipment];
      const current = policy.machinery[command.building];
      check(building && (current?.equipment === command.equipment || equipmentFits(building, command.equipment)), 'Оборудование не подходит к модулю.');
      check(building.type === 'processor' || building.type === 'extractor' || command.speed === 1, 'Разгон применяется к производственным модулям.');
      check(!equipment.research || unlocked.some(id => id === equipment.research), 'Оборудование ещё не исследовано.');
      check(footprintFits(player.factory, policy, building.id, command.equipment), 'Оборудование не помещается. Освободите соседние клетки.');
      const replacing = current?.equipment !== command.equipment;
      const available = policy.salvage?.equipment[command.equipment];
      const spareWear = replacing ? available?.[0] : undefined;
      const price = !replacing || spareWear !== undefined ? 0 : equipmentPurchasePrice(player.role, command.equipment);
      check(player.factory.credits >= price, 'Недостаточно кредитов для оборудования.');
      player.factory.credits -= price;
      if (spareWear !== undefined) available!.shift();
      if (replacing) recoverEquipment(policy, current);
      policy.machinery[building.id] = { equipment: command.equipment, speed: command.speed, heat: current?.heat ?? 0,
        wear: Math.max(current?.wear ?? 0, spareWear ?? 0) };
      return;
    }
    case 'extract-cargo': {
      const building = player.factory.buildings.find(candidate => candidate.id === command.building);
      const buffer = command.slot === 'output' ? building?.output : building?.buffer;
      const index = buffer?.indexOf(command.item) ?? -1;
      check(building && buffer && index >= 0, 'Предмета больше нет в этом буфере.');
      buffer.splice(index, 1);
      if (command.slot === 'input' && (building.type === 'processor' || index === 0)) building.progress = 0;
      recoverCargo(policy, warehouseFor(state, factoryId(player.id)), [command.item]);
      player.revision++;
      return;
    }
    case 'claim-salvage': {
      const moved = claimRecoveredCargo(policy, warehouseFor(state, factoryId(player.id)));
      check(moved > 0, 'Лоток пуст или на складе нет свободного места.');
      return;
    }
    case 'power-priority': {
      const building = player.factory.buildings.find(candidate => candidate.id === command.building);
      check(building && building.type !== 'generator', 'Выберите потребляющий модуль.');
      const interruptible = new Set(policy.interruptible);
      if (command.interruptible) interruptible.add(command.building);
      else interruptible.delete(command.building);
      policy.interruptible = [...interruptible];
      return;
    }
    case 'repair': {
      const setup = policy.machinery[command.building];
      const store = warehouseFor(state, factoryId(player.id));
      check(setup && setup.wear > 0 && hasMaterials(store.stock, { lubricant: 1, gears: 1 }), 'На заводе нужны смазка, шестерни и изношенный модуль.');
      transferMaterials(store.stock, { lubricant: 1, gears: 1 }, -1);
      setup.wear = Math.max(0, setup.wear - 65);
      return;
    }
    case 'import': {
      const building = player.factory.buildings.find(candidate => candidate.id === command.building && candidate.type === 'processor');
      check(building, 'Выберите станцию для подключения импортного порта.');
      policy.imports = policy.imports.filter(id => id !== building.id);
      if (command.enabled) policy.imports.push(building.id);
      return;
    }
    default: break;
  }
  check(state.startedAt !== null, 'Дождитесь начала кампании.');
  if (operationalMarket(state, player, command)) return;
  switch (command.action) {
    case 'operation':
    case 'fortify': {
      const sector = world.sectors.find(entry => entry.id === command.sector);
      check(sector && sector.kind !== 'base', 'Выберите сектор вне столиц.');
      check(!world.operations.some(op => op.faction === faction && op.sector === sector.id), 'Операция в секторе уже существует.');
      if (command.action === 'fortify') check(sector.owner === faction, 'Требуется контроль над сектором.');
      else check(sector.owner !== faction && world.sectors.some(entry => entry.owner === faction && neighbors(entry, sector) <= 1),
        'Наступление начинается из соседнего подконтрольного сектора.');
      world.operations.push({ faction, sector: sector.id, strength: sector.owner === faction ? extractionQuota(sector) : 0 });
      if (!state.warehouses.some(store => store.id === operationWarehouse(faction, sector.id))) {
        state.warehouses.push({ id: operationWarehouse(faction, sector.id), label: `Плацдарм · ${sector.name}`, sector: sector.id,
          faction, capacity: sector.kind === 'logistic' ? 1536 : 256, stock: {} });
      }
      publish(state, `${sector.name}: ${FACTION_NAMES[faction]} открыл полевой склад.`, faction);
      return;
    }
    case 'deploy-units': deployUnits(state, player, command.from, command.sector, command.quantity); return;
    case 'recover-units': recoverUnits(state, player, command.to, command.sector, command.quantity); return;
    case 'rail': {
      const sector = world.sectors.find(entry => entry.id === command.sector);
      const rails = { steel: 12, shaft: 6, transformer: 2 };
      check(unlocked.includes('rail') && sector?.owner === faction && !sector.rail, 'Нужны исследование и подконтрольный сектор без путей.');
      check(world.sectors.some(entry => entry.rail && neighbors(entry, sector) === 1) && hasMaterials(hub.stock, rails),
        'Подключите сектор к соседним путям и поставьте материалы в хаб.');
      transferMaterials(hub.stock, rails, -1);
      sector.rail = true;
      const yard = state.warehouses.find(store => store.id === operationWarehouse(faction, sector.id));
      if (yard) yard.capacity += 256;
      return;
    }
    case 'regional-line': {
      const sector = world.sectors.find(entry => entry.id === command.sector);
      check(sector?.owner === faction && hasProject(state, faction, 'mobile'),
        'Нужны подконтрольный сектор и мобильный промышленный комплекс.');
      const recipe = RECIPES[command.recipe];
      check(recipe.output && (!recipe.research || unlocked.some(id => id === recipe.research)), 'Рецепт недоступен для линии.');
      check(!world.regionalLines.some(line => line.sector === sector.id && line.faction === faction),
        'В секторе уже развёрнута линия.');
      const store = warehouseFor(state, operationWarehouse(faction, sector.id));
      const build = { controller: 2, steel: 8, powercell: 2 };
      check(hasMaterials(store.stock, build), 'Поставьте на плацдарм 2 контроллера, 8 стали и 2 силовых модуля.');
      transferMaterials(store.stock, build, -1);
      world.regionalLines.push({ sector: sector.id, faction, recipe: command.recipe });
      publish(state, `Развёрнута производственная линия · ${sector.name} · ${recipe.label}.`, faction);
      return;
    }
    case 'mine': {
      const sector = world.sectors.find(entry => entry.id === command.sector);
      check(sector?.owner === faction && sector.material, 'Месторождение не контролируется фракцией.');
      const field = state.warehouses.find(store => store.id === operationWarehouse(faction, sector.id));
      check(field && command.quantity + warehouseLoad(field) <= field.capacity, 'Нужен свободный склад на месторождении.');
      const operation = world.operations.find(entry => entry.sector === sector.id && entry.faction === faction);
      check(operation && operation.strength >= command.quantity && command.quantity <= extractionQuota(sector),
        `Квота добычи на складе: ${operation?.strength ?? 0} ед. Обновляется каждый цикл на удерживаемом месторождении.`);
      transferMaterials(field.stock, { [sector.material]: command.quantity }, 1);
      operation.strength -= command.quantity;
      return;
    }
    case 'research': {
      const research = getResearch(command.technology);
      check(!unlocked.includes(command.technology) && !world.trials.some(trial => trial.technology === command.technology && trial.faction === faction),
        'Технология открыта или уже испытывается.');
      check(research.requires.every(need => unlocked.some(id => id === need)) && hasMaterials(hub.stock, research.inputs),
        'Нужны предшествующие технологии и образцы в исследовательском центре хаба.');
      transferMaterials(hub.stock, research.inputs, -1);
      world.trials.push({ faction, technology: command.technology, completion: state.minute + 30 });
      publish(state, `Начались испытания: ${research.name}.`, faction);
      return;
    }
    case 'project-site': {
      const [name, tech] = PROJECTS[command.project];
      const sector = world.sectors.find(entry => entry.id === command.sector);
      check(unlocked.includes(tech), 'Откройте технологию мегапроекта.');
      check(!hasProject(state, faction, command.project), 'Мегапроект уже завершён.');
      check(!projectWarehouse(state, faction, command.project), 'У проекта уже есть действующая стройплощадка.');
      check(sector && sector.owner === faction, 'Площадку можно открыть только в подконтрольном секторе.');
      check(canSupplyProjectSector(state, faction, sector), 'Флот фракции не может снабжать этот сектор.');
      const progress = [...installedProjectModules(state, faction, command.project)];
      const existing = state.warehouses.filter(store => store.sector === sector.id && store.faction === faction && store.project === command.project)
        .sort((a, b) => (b.projectModules?.length ?? 0) - (a.projectModules?.length ?? 0))[0];
      const store = existing ?? { id: `${faction}-project-${command.project}-${state.nextId++}`, label: `Стройплощадка · ${name}`,
        faction, sector: sector.id, project: command.project, projectModules: progress, capacity: 512, stock: {} };
      if (!existing) state.warehouses.push(store);
      (world.projectSites ??= { foundry: {}, relay: {} })[faction][command.project] = { sector: sector.id, warehouse: store.id };
      world.projects[faction][command.project] = store.projectModules ?? progress;
      if (hasProject(state, faction, command.project)) completeProject(state, player, command.project);
      publish(state, `${name}: ${existing ? 'принята под управление' : 'открыта'} стройплощадка · ${sector.name}.`, faction);
      return;
    }
    case 'project': {
      const [name, tech, modules] = PROJECTS[command.project];
      const spec = modules[command.module];
      const installed = installedProjectModules(state, faction, command.project);
      check(spec && !installed.includes(command.module) && unlocked.includes(tech), 'Требуется технология и ещё не установленный модуль.');
      const site = projectWarehouse(state, faction, command.project);
      check(site, 'Модуль можно собрать только на действующей стройплощадке.');
      check(hasMaterials(site.stock, spec), 'Доставьте материалы модуля на стройплощадку.');
      transferMaterials(site.stock, spec, -1);
      site.projectModules = [...installed, command.module];
      world.projects[faction][command.project] = site.projectModules;
      recordContribution(player, state.minute + 1, 'modules', 1);
      publish(state, `${name}: установлен модуль ${command.module + 1}/${modules.length}.`, faction);
      if (site.projectModules.length === modules.length) completeProject(state, player, command.project);
      return;
    }
    case 'assemble': {
      const [, , , , , , tech, cost] = TRANSPORT[command.vehicle];
      check(!tech || unlocked.some(id => id === tech), 'Транспорт ещё не исследован.');
      check(state.drones.filter(drone => drone.faction === faction).length < 32, 'Ангары заняты.');
      check(hasMaterials(hub.stock, cost), 'Доставьте комплект сборки в хаб.');
      transferMaterials(hub.stock, cost, -1);
      assembleVehicle(state, faction, command.vehicle, hub.id);
      return;
    }
    case 'outpost-contract':
    case 'project-contract': {
      let to: string;
      if (command.action === 'project-contract') {
        const site = projectWarehouse(state, faction, command.project);
        const installed = installedProjectModules(state, faction, command.project);
        const needed = PROJECTS[command.project][2].some((module, index) => !installed.includes(index) && Object.hasOwn(module, command.good));
        check(site && needed, 'Выберите материал для незавершённого модуля на действующей стройплощадке.');
        check(command.quantity <= site.capacity, 'Партия превышает вместимость склада стройплощадки.');
        to = site.id;
      } else {
        to = operationWarehouse(faction, command.sector);
        check(state.warehouses.some(store => store.id === to && store.faction === faction), 'Нет склада операции.');
      }
      const money = command.price * command.quantity;
      if (command.factionFunds) {
        check(world.treasury[faction] >= money, 'В казне недостаточно средств для контракта.');
        world.treasury[faction] -= money;
      } else {
        check(player.factory.credits >= money, 'Недостаточно средств для оплаты.');
        player.factory.credits -= money;
      }
      state.contracts.push({ id: `С-${state.nextId++}`, buyer: player.id, faction,
        ...(command.action === 'project-contract' ? { project: command.project } : {}),
        good: command.good, quantity: command.quantity, accepted: 0, price: command.price,
        deadline: Math.min(world.duration, state.minute + command.hours * 60), to, factionFunds: command.factionFunds });
      return;
    }
    case 'rebase': {
      const vehicle = state.drones.find(asset => asset.id === command.vehicle && asset.faction === faction);
      const destination = state.warehouses.find(store => store.id === command.to && store.faction === faction);
      check(vehicle?.phase === 'idle' && destination && destination.id !== vehicle.home, 'Выберите свободный борт и другой склад.');
      const current = warehouseFor(state, vehicle.home);
      const to = world.sectors[destination.sector]!;
      const profile = TRANSPORT[vehicle.vehicle ?? 'cargo'];
      const leg = planTransportLeg(state, vehicle, current, destination);
      check(to.owner === faction && (to.kind === 'base' || to.kind === 'logistic' || hasProject(state, faction, 'hub')),
        'Нужен подконтрольный логистический узел или столичный склад.');
      check(leg.distance <= profile[3] && leg.connected, 'Путь до новой базы перекрыт или превышает дальность.');
      releaseRouteReservations(state, vehicle);
      vehicle.route = null;
      vehicle.pendingHome = destination.id;
      vehicle.phase = 'repositioning';
      startFlight(vehicle, state.minute, current, [destination, leg.minutes, leg.waypoints]);
      return;
    }
    case 'recall': {
      const drone = state.drones.find(asset => asset.id === command.vehicle && asset.faction === faction);
      check(drone?.route && drone.phase === 'blocked', 'Разгрузка ещё не заблокирована.');
      const from = warehouseFor(state, drone.route.to);
      const to = warehouseFor(state, drone.route.from);
      const leg = planTransportLeg(state, drone, from, to);
      check(leg.connected, 'Путь к складу отправления перекрыт. Выберите доступный склад.');
      releaseRouteReservations(state, drone);
      drone.route = { ...drone.route, to: drone.route.from, repeat: false, contract: null, backhaul: undefined };
      drone.phase = 'outbound';
      drone.recalled = true;
      startFlight(drone, state.minute, from, [to, leg.minutes, leg.waypoints]);
      return;
    }
    default: return;
  }
}

export function updateWorldMinute(state: CampaignState): void {
  const world = state.world;
  if (!world) return;
  updateFrontMinute(state);
  world.trials = world.trials.filter(trial => {
    if (trial.completion > state.minute) return true;
    world.technologies[trial.faction].push(trial.technology);
    publish(state, `Технология открыта: ${getResearch(trial.technology).name}.`, trial.faction);
    return false;
  });
  recordWorldFinances(state);
  for (const line of world.regionalLines) {
    const sector = world.sectors[line.sector]!;
    if (sector.owner !== line.faction) continue;
    const recipe = RECIPES[line.recipe];
    if (!recipe.output || state.minute % Math.ceil(recipe.seconds * 1.5)) continue;
    const store = warehouseFor(state, line.warehouse ?? operationWarehouse(line.faction, line.sector));
    const input = Object.fromEntries(recipeInputs(recipe));
    if (!hasMaterials(store.stock, input) || warehouseLoad(store) - cargoSize(input) + 1 > store.capacity) continue;
    transferMaterials(store.stock, input, -1);
    transferMaterials(store.stock, { [recipe.output]: 1 }, 1);
  }
}

export function resolveWorldCycle(state: CampaignState): void {
  const world = state.world!;
  const center = world.sectors.find(sector => sector.q === 0 && sector.r === 0)!;
  for (const { sector, faction } of resolveFrontCycle(state)) {
    publish(state, `${sector.name}: ${FACTION_NAMES[faction]} установил контроль.`);
    transferCapturedSites(state, sector.id, faction);
  }
  for (const operation of world.operations) {
    const sector = world.sectors[operation.sector]!;
    operation.strength = sector.owner === operation.faction && sector.held ? extractionQuota(sector) : 0;
  }
  ensureParkDepots(state);
  closeInactiveParkOrders(state);
  state.owner = center.owner;
  state.streak = center.held;
  const contenders: { faction: Faction; strategic: number }[] = [];
  for (const faction of FACTIONS) {
    const deposits = world.sectors.filter(sector => sector.owner === faction && sector.material === 'lithium').length;
    state.quota[faction] = 24 * deposits;
    world.treasury[faction] += world.sectors.filter(sector => sector.owner === faction).length * 32;
    const plants = state.players.filter(player => player.faction === faction).sort((a, b) =>
      (b.produced.controller ?? 0) - (a.produced.controller ?? 0));
    const leader = plants[0];
    const total = plants.reduce((sum, plant) => sum + (plant.produced.controller ?? 0), 0);
    if (leader && plants.length > 1 && total >= 20 && (leader.produced.controller ?? 0) >= 0.65 * total
      && !world.achievements[leader.id]?.includes('Отец отечественной микроэлектроники')) {
      recordAchievement(state, leader.id, 'Отец отечественной микроэлектроники');
      publish(state, `${leader.name} объявлен системно значимым предприятием. На его столе выпускают ${Math.round(100 * (leader.produced.controller ?? 0) / total)}% контроллеров фракции.`, faction);
    }
    const strategic = world.sectors.filter(sector => sector.owner === faction && sector.held >= 2 && (sector.kind === 'strategic' || sector === center)).length;
    if (strategic >= 3 && hasProject(state, faction, 'elevator')) contenders.push({ faction, strategic });
  }
  contenders.sort((a, b) => b.strategic - a.strategic);
  const winner = contenders[0];
  if (winner && winner.strategic > (contenders[1]?.strategic ?? 0)) {
    state.winner = winner.faction;
    state.ended = true;
    publish(state, `${FACTION_NAMES[winner.faction]} удержал стратегические объекты и ввёл космический лифт в строй.`);
  }
}

export function canExportBuilding(player: Player, id: string): boolean {
  const building = player.factory.buildings.find(item => item.id === id);
  return !!building && (building.type === 'processor' && isCampaignProduct(recipeOf(building).output) || building.type === 'extractor');
}

export function startMaterials(state: CampaignState): void {
  if (!state.world) return;
  ensureParkDepots(state);
  for (const faction of FACTIONS) {
    const hub = warehouseFor(state, hubId(faction));
    transferMaterials(hub.stock, { coal: 24, bauxite: 24, crude: 24, rare: 12, fuel: 20 }, 1);
    const base = capital(state, faction)!;
    hub.sector = base.id;
    const priorField = state.warehouses.find(store => store.id === fieldId(faction));
    if (priorField) {
      priorField.label = 'Склад старой экспедиции';
      priorField.sector = state.world.sectors.find(sector => sector.q === 0 && sector.r === 0)!.id;
    }
  }
}
