import { getResearch, neighbors, PROJECTS, RESEARCH, TRANSPORT, type ResearchId, type Sector } from './content';
import { canWithdrawCargo } from './factory-sites';
import { frontDeploymentSources } from './front';
import { cargoSize, factoryId, hubId, operationWarehouse, warehouseLoad, type CampaignState,
  type Good, type Inventory, type Player, type Role, type Warehouse } from './model';
import { municipalOffer } from './municipal';
import { hasProject, installedProjectModules, projectWarehouse } from './projects';
import { factoryStore, resumeSoloFactory, runSoloCommand as command } from './solo-factories';
import { hasRoom, planTransportLeg, routeInRange } from './transport';
import { hasMaterials } from './world-model';
import { isRecipe, recipeInputs, RECIPES } from '../core/recipes';
import type { Building, FactoryCommand, RawResource, RecipeId } from '../core/types';

export const rivalWorkshop = 'solo-rival-workshop';
export const soloRivalMembers: readonly { id: string; name: string; role: Role }[] = [
  { id: 'solo-rival-mechanics', name: 'Механика Реле', role: 'airframe' },
  { id: 'solo-rival-energy', name: 'Энергетика Реле', role: 'battery' },
  { id: 'solo-rival-electronics', name: 'Электроника Реле', role: 'controller' },
  { id: rivalWorkshop, name: 'Опытный цех Реле', role: 'battery' },
];
export const rivalDecisionMinutes = 6;

const experimentalFloor = 5;
const rawAtWorkshop = ['ore', 'copper', 'resin', 'sand'] as const;

function edit(state: CampaignState, player: Player, action: FactoryCommand): boolean {
  return command(state, player, { type: 'edit', revision: player.revision, command: action });
}

function store(state: CampaignState, id: string): Warehouse | undefined {
  return state.warehouses.find(warehouse => warehouse.id === id);
}

function ship(state: CampaignState, operator: Player, from: Warehouse, to: Warehouse, cargo: Inventory, contract: string | null = null): boolean {
  const volume = cargoSize(cargo);
  if (!volume || from.id === to.id || !hasRoom(to, cargo)) return false;
  const fleet = state.drones.filter(drone => drone.faction === operator.faction && TRANSPORT[drone.vehicle ?? 'cargo'][1] >= volume);
  const ready = fleet.filter(drone => drone.phase === 'idle' && !drone.route);
  const vehicle = ready.find(drone => routeInRange(state, drone, from, to));
  if (vehicle) {
    return command(state, operator, { type: 'route', drone: vehicle.id, from: from.id, to: to.id, cargo,
      repeat: false, contract, batteryBelow: null });
  }
  if (!ready.length || fleet.some(drone => routeInRange(state, { ...drone, home: drone.pendingHome ?? drone.home }, from, to))) return false;

  const world = state.world!;
  const bases = world.sectors.filter(sector => sector.owner === operator.faction && (sector.kind === 'logistic' || sector.kind === 'base'
    || hasProject(state, operator.faction, 'hub')));
  for (const transport of ready.reverse()) {
    const home = store(state, transport.home)!;
    for (const sector of bases) {
      if (sector.id === home.sector) continue;
      const current = state.warehouses.find(warehouse => warehouse.faction === operator.faction && warehouse.sector === sector.id);
      const forward = current ?? { id: operationWarehouse(operator.faction, sector.id), label: sector.name, sector: sector.id,
        faction: operator.faction, capacity: 256, stock: {} };
      const leg = planTransportLeg(state, transport, home, forward);
      if (!leg.connected || leg.distance > TRANSPORT[transport.vehicle ?? 'cargo'][3]) continue;
      const network = current ? state : { world, warehouses: [...state.warehouses, forward] };
      if (!routeInRange(network, { ...transport, home: forward.id }, from, to)) continue;
      if (!current) return command(state, operator, { type: 'world', command: { action: 'fortify', sector: sector.id } });
      return command(state, operator, { type: 'world', command: { action: 'rebase', vehicle: transport.id, to: current.id } });
    }
  }
  return false;
}

function onWay(state: CampaignState, destination: Warehouse, good: Good): number {
  return state.drones.reduce((total, drone) => total + (drone.route?.to === destination.id ? drone.route.cargo[good] ?? 0 : 0), 0);
}

function setWork(state: CampaignState, player: Player, active: Building | undefined): void {
  for (const building of player.factory.buildings) {
    if (building.type === 'generator') continue;
    const enabled = active?.id === building.id;
    if (building.enabled !== enabled) edit(state, player, { type: 'toggle', id: building.id, enabled });
  }
}

/** Run one configurable processor or one raw extractor in the industrial workshop. */
function manufacture(state: CampaignState, player: Player, item: Good, recipe?: RecipeId): boolean {
  const rawIndex = rawAtWorkshop.findIndex(raw => raw === item);
  const raw = rawIndex >= 0;
  if (!raw && !recipe) return false;
  const x = raw ? rawIndex : 5;
  let machine = player.factory.buildings.find(building => building.level === experimentalFloor && building.x === x && building.z === 0);
  const own = factoryStore(state, player);
  const wear = machine ? player.policy?.machinery[machine.id]?.wear ?? 0 : 0;
  if (machine && wear >= 70) {
    if (hasMaterials(own.stock, { lubricant: 1, gears: 1 })) {
      command(state, player, { type: 'world', command: { action: 'repair', building: machine.id } });
    } else if (wear >= 95 && edit(state, player, { type: 'remove', id: machine.id })) {
      machine = undefined;
    }
  }
  if (!machine) {
    setWork(state, player, undefined);
    if (!edit(state, player, { type: 'place', x, z: 0, level: experimentalFloor, rotation: 0,
      ...(raw ? { buildingType: 'extractor', resource: item as RawResource } : { buildingType: 'processor', recipe }) })) return false;
    machine = player.factory.buildings.at(-1)!;
    command(state, player, { type: 'port', building: machine.id, enabled: true });
    if (!raw) command(state, player, { type: 'world', command: { action: 'import', building: machine.id, enabled: true } });
  }
  if (recipe && machine.recipe !== recipe) {
    const id = machine.id;
    for (const input of machine.buffer.slice()) {
      command(state, player, { type: 'world', command: { action: 'extract-cargo', building: id, slot: 'input', item: input } });
    }
    for (const output of machine.output?.slice() ?? []) {
      command(state, player, { type: 'world', command: { action: 'extract-cargo', building: id, slot: 'output', item: output } });
    }
    if (!edit(state, player, { type: 'configure', id, recipe })) return false;
    machine = player.factory.buildings.find(building => building.id === id)!;
  }
  setWork(state, player, machine);
  return true;
}

function planIndustry(state: CampaignState, engineer: Player, allies: readonly Player[]): boolean {
  const world = state.world!;
  const own = factoryStore(state, engineer);
  const hub = store(state, hubId(engineer.faction))!;
  const technologies = world.technologies[engineer.faction];
  const controlled = world.sectors.filter(sector => sector.owner === engineer.faction);
  const readyVessels = state.drones.filter(drone => drone.faction === engineer.faction);
  const miningNeeds = new Set<Good>();

  function supply(destination: Warehouse, goods: Inventory, visited: ReadonlySet<string>): boolean {
    const missing: Inventory = {};
    for (const [item, amount] of Object.entries(goods) as [Good, number][]) {
      const gap = amount - (destination.stock[item] ?? 0) - onWay(state, destination, item);
      if (gap > 0) missing[item] = gap;
    }
    const manifest: Inventory = {};
    let remaining = 32;
    for (const [item, count] of Object.entries(missing) as [Good, number][]) {
      const loaded = Math.min(own.stock[item] ?? 0, count, remaining);
      if (loaded > 0) manifest[item] = loaded;
      remaining -= loaded;
    }
    if (ship(state, engineer, own, destination, manifest)) {
      setWork(state, engineer, undefined);
      return true;
    }
    for (const [item, count] of Object.entries(missing) as [Good, number][]) {
      if ((own.stock[item] ?? 0) < count && obtain(item, count, visited, destination.id)) return true;
    }
    return false;
  }

  function research(technology: ResearchId, visited: ReadonlySet<string>): boolean {
    if (visited.has(technology) || world.trials.some(trial => trial.faction === engineer.faction && trial.technology === technology)) return false;
    const next = new Set(visited).add(technology);
    const spec = getResearch(technology);
    for (const required of spec.requires) {
      if (!technologies.some(entry => entry === required)) return research(required as ResearchId, next);
    }
    if (hasMaterials(hub.stock, spec.inputs)) {
      return command(state, engineer, { type: 'world', command: { action: 'research', technology } });
    }
    return supply(hub, spec.inputs, next);
  }

  function obtain(item: Good, count: number, visited: ReadonlySet<string>, excludedSource?: string): boolean {
    const goal = `produce:${item}`;
    if (visited.has(goal)) return false;
    const missing = Math.min(12, count - (own.stock[item] ?? 0) - onWay(state, own, item));
    if (missing <= 0) return false;
    if (rawAtWorkshop.some(raw => raw === item)) return manufacture(state, engineer, item);
    const mineSites = controlled.filter(sector => sector.material === item && sector.kind === 'mine');
    const mineSupply = mineSites.flatMap(sector => {
      const field = store(state, operationWarehouse(engineer.faction, sector.id));
      return field ? [field] : [];
    });
    for (const source of [hub, ...allies.filter(ally => ally.id !== engineer.id).map(ally => factoryStore(state, ally)), ...mineSupply]) {
      if (source.id === excludedSource) continue;
      const available = Math.min(source.stock[item] ?? 0, missing, 32);
      if (!available) continue;
      const owner = allies.find(ally => factoryId(ally.id) === source.id) ?? engineer;
      if (ship(state, owner, source, own, { [item]: available })) return true;
    }
    if (mineSites.length) {
      for (const sector of mineSites) {
        const field = store(state, operationWarehouse(engineer.faction, sector.id));
        if (!field && command(state, engineer, { type: 'world', command: { action: 'fortify', sector: sector.id } })) return true;
        const quota = world.operations.find(operation => operation.faction === engineer.faction && operation.sector === sector.id)?.strength ?? 0;
        const quantity = field ? Math.min(missing, quota, 32, field.capacity - warehouseLoad(field)) : 0;
        if (quantity > 0 && command(state, engineer, { type: 'world', command: { action: 'mine', sector: sector.id, quantity } })) return true;
      }
    }
    if (!isRecipe(item) || RECIPES[item].output !== item) {
      if (world.sectors.some(sector => sector.kind === 'mine' && sector.material === item) && !mineSites.length) miningNeeds.add(item);
      return false;
    }
    const opticalSupply = (own.stock.rare ?? 0) + (hub.stock.rare ?? 0) + (own.stock.processor ?? 0) + onWay(state, own, 'rare');
    const recipeId: RecipeId = item === 'drone' ? 'drone-field' : item === 'radio' ? 'radio-analog'
      : item === 'sensor' && technologies.includes('computing') && opticalSupply > 0 ? 'sensor-optical'
      : item === 'steel' && technologies.includes('grid') ? 'steel-electric' : item;
    const recipe = RECIPES[recipeId];
    if (recipe.research && Object.hasOwn(RESEARCH, recipe.research) && !technologies.some(entry => entry === recipe.research)) {
      return research(recipe.research as ResearchId, new Set(visited).add(goal));
    }
    const active = engineer.factory.buildings.find(building => building.level === experimentalFloor && building.recipe === recipeId);
    for (const [input, amount] of recipeInputs(recipe)) {
      const present = (own.stock[input] ?? 0) + (active?.buffer.filter(good => good === input).length ?? 0);
      if (present < amount * missing && obtain(input, amount * missing, new Set(visited).add(goal))) return true;
      if (present < amount) return false;
    }
    return manufacture(state, engineer, item, recipeId);
  }

  function forces(sector: Sector, friendly: boolean): number {
    const side = friendly ? engineer.faction : engineer.faction === 'foundry' ? 'relay' : 'foundry';
    const stationary = world.front?.sectors[sector.id]?.units[side] ?? 0;
    return stationary + (world.front?.marches ?? []).reduce((total, march) =>
      total + (march.faction === side && march.sector === sector.id ? march.quantity : 0), 0);
  }

  function reinforce(target: Sector, quantity: number): boolean {
    const sources = frontDeploymentSources(state, engineer, target.id);
    const units = sources.find(stock => (stock.stock.drone ?? 0) > 0);
    if (units) {
      return command(state, engineer, { type: 'world', command: { action: 'deploy-units', from: units.id,
        sector: target.id, quantity: Math.min(units.stock.drone!, quantity) } });
    }
    const adjacent = controlled.filter(sector => neighbors(sector, target) <= 1);
    if (adjacent.some(sector => sector.id === own.sector)) return obtain('drone', quantity, new Set());
    const launchSite = state.warehouses.find(warehouse => warehouse.faction === engineer.faction && canWithdrawCargo(warehouse, engineer.id)
      && adjacent.some(sector => sector.id === warehouse.sector)
      && readyVessels.some(drone => routeInRange(state, drone, own, warehouse)));
    if (launchSite) return supply(launchSite, { drone: quantity }, new Set());
    const forwardSite = adjacent.find(sector => sector.kind !== 'base' && !store(state, operationWarehouse(engineer.faction, sector.id)));
    return !!forwardSite && command(state, engineer, { type: 'world', command: { action: 'fortify', sector: forwardSite.id } });
  }

  const threatened = controlled.find(sector => forces(sector, false) > 0 && forces(sector, false) >= forces(sector, true));
  if (threatened && reinforce(threatened, Math.min(8, forces(threatened, false) - forces(threatened, true) + 1))) return true;

  const center = world.sectors.find(sector => sector.q === 0 && sector.r === 0)!;
  const strategic = world.sectors.filter(sector => sector.kind === 'strategic' || sector === center);
  const heldObjectives = strategic.filter(sector => sector.owner === engineer.faction && sector.held >= 2).length;
  if (heldObjectives >= 3 && !hasProject(state, engineer.faction, 'elevator')) {
    const [, prerequisite, modules] = PROJECTS.elevator;
    if (!technologies.includes(prerequisite)) {
      if (research(prerequisite, new Set())) return true;
    } else {
      const site = projectWarehouse(state, engineer.faction, 'elevator');
      if (!site) {
        return command(state, engineer, { type: 'world', command: { action: 'project-site', project: 'elevator', sector: hub.sector } });
      }
      const installed = installedProjectModules(state, engineer.faction, 'elevator');
      const module = modules.findIndex((_, index) => !installed.includes(index));
      const bill = modules[module]!;
      if (hasMaterials(site.stock, bill)) {
        return command(state, engineer, { type: 'world', command: { action: 'project', project: 'elevator', module } });
      }
      if (supply(site, bill, new Set())) return true;
    }
  }

  const unlocked = (['telemetry', 'computing', 'guidance'] as const).find(id => !technologies.includes(id));
  const expanded = controlled.some(sector => sector.id !== hub.sector && (sector.r !== 0 || Math.abs(sector.q) < 3));
  if (expanded && unlocked && research(unlocked, new Set())) return true;

  const reachable = world.sectors.filter(sector => sector.kind !== 'base' && sector.owner !== engineer.faction
    && controlled.some(friend => neighbors(friend, sector) === 1));
  if (!reachable.some(sector => forces(sector, true) > 0)) {
    const unclaimedMines = world.sectors.filter(sector => sector.owner !== engineer.faction && sector.material && miningNeeds.has(sector.material));
    const objectives = unclaimedMines.length ? unclaimedMines : center.owner !== engineer.faction
      ? [center] : strategic.filter(sector => sector.owner !== engineer.faction);
    const distance = (sector: Sector) => Math.min(...objectives.map(target => neighbors(sector, target)), 10);
    const target = reachable.sort((a, b) => distance(a) - distance(b)
      || Number(b.kind === 'strategic') - Number(a.kind === 'strategic') || a.id - b.id)[0];
    if (target && reinforce(target, Math.min(8, forces(target, false) + 1))) return true;
  }
  return !!unlocked && research(unlocked, new Set());
}

export function runSoloRivalTurn(state: CampaignState): void {
  if (!state.world || state.ended || state.startedAt === null) return;
  const allies = state.players.filter(player => soloRivalMembers.some(member => member.id === player.id));
  for (const ally of allies) resumeSoloFactory(state, ally);
  const engineer = allies.find(player => player.id === rivalWorkshop);
  if (!engineer) return;
  if (engineer.factory.credits < 100 && state.world.treasury[engineer.faction] >= 240) {
    command(state, engineer, { type: 'world', command: { action: 'funding', quantity: 240 } });
  }
  if (planIndustry(state, engineer, allies)) return;
  setWork(state, engineer, undefined);
  for (const player of allies.filter(ally => ally.id !== engineer.id)) {
    const offer = municipalOffer(state, player);
    if (offer.active && !offer.claimed && offer.supply >= offer.quantity && offer.remaining >= offer.cost) {
      command(state, player, { type: 'world', command: { action: 'municipal-order' } });
    }
    const order = state.contracts.find(entry => entry.municipal?.cycle === offer.cycle && entry.supplier === player.id
      && entry.accepted < entry.quantity && entry.deadline > state.minute);
    if (!order || state.drones.some(drone => drone.route?.contract === order.id)) continue;
    const from = store(state, factoryId(player.id));
    const to = store(state, order.to ?? hubId(player.faction));
    if (from && to && ship(state, player, from, to, { [order.good]: order.quantity - order.accepted }, order.id)) return;
  }
}
