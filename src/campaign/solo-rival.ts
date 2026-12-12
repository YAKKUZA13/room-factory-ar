import { seasonProgress, REQUIRED_GOALS } from './strategy';
import { getResearch, neighbors, PROJECTS, RESEARCH, TRANSPORT, type ResearchId, type Sector } from './content';
import { canWithdrawCargo } from './factory-sites';
import { frontDeploymentSources } from './front';
import { cargoSize, CYCLE_MINUTES, factoryId, hubId, operationWarehouse, warehouseLoad, type CampaignState,
  type Good, type Inventory, type Player, type Role, type Warehouse } from './model';
import { municipalOffer } from './municipal';
import { hasProject, installedProjectModules, projectWarehouse } from './projects';
import { factoryStore, resumeSoloFactory, runSoloCommand as command } from './solo-factories';
import { freightPlan, hasRoom, planTransportLeg, routeInRange } from './transport';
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
  const order = contract ? state.contracts.find(entry => entry.id === contract) : undefined;
  const vehicle = ready.find(drone => !freightPlan(state, drone, from, to, cargo, operator.id, order).reason);
  if (vehicle) {
    return command(state, operator, { type: 'route', drone: vehicle.id, from: from.id, to: to.id, cargo,
      repeat: false, contract, batteryBelow: null });
  }
  if (!ready.length || fleet.some(drone => routeInRange(state, { ...drone, home: drone.pendingHome ?? drone.home }, from, to))) return false;

  const world = state.world!;
  const bases = world.sectors.filter(sector => sector.owner === operator.faction && (sector.kind === 'logistic' || sector.kind === 'base'
    || hasProject(state, operator.faction, 'hub')));
  for (const transport of ready.reverse()) {
    const home = store(state, transport.home);
    if (!home) continue;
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
  return state.drones.reduce((total, drone) => {
    if (drone.faction !== destination.faction || drone.recalled) return total;
    if (drone.inboundTo === destination.id) return total + (drone.cargo[good] ?? 0);
    if (drone.route?.to !== destination.id) return total;
    const cargo = drone.phase === 'pickup' || drone.phase === 'idle'
      ? store(state, drone.route.from)?.reservations?.[drone.id] : drone.cargo;
    return total + (cargo?.[good] ?? 0);
  }, 0);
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
  // The destination owns the delivered part of its bill. A nested job can
  // withdraw only surplus, even when its recipe uses the exact same good.
  const hubDemand: Inventory = {};
  const wait = (reason: string) => {
    if (tracking && engineer.rivalPlan) engineer.rivalPlan.reason = reason;
  };
  const stagnant = () => tracking && !!engineer.rivalPlan && state.minute - engineer.rivalPlan.since >= CYCLE_MINUTES;
  let tracking = false;
  function checkpoint(goal: string, destination: Warehouse, goods: Inventory) {
    // A sub-research may also request parts on this turn. Do not let it
    // restart the strategic objective's stall clock.
    if (tracking) return;
    tracking = true;
    const deficit = (Object.entries(goods) as [Good, number][]).reduce((sum, [item, amount]) =>
      sum + Math.max(0, amount - (destination.stock[item] ?? 0)), 0);
    const plan = engineer.rivalPlan;
    if (!plan || plan.goal !== goal || deficit < plan.deficit) {
      engineer.rivalPlan = { goal, deficit, since: state.minute };
    } else {
      delete plan.reason;
    }
  }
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
    if (cargoSize(manifest)) wait('fleet');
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
      const started = command(state, engineer, { type: 'world', command: { action: 'research', technology } });
      if (started && engineer.rivalPlan?.goal === technology) delete engineer.rivalPlan;
      return started;
    }
    checkpoint(technology, hub, spec.inputs);
    for (const [item, count] of Object.entries(spec.inputs) as [Good, number][])
      hubDemand[item] = Math.max(hubDemand[item] ?? 0, count);
    return supply(hub, spec.inputs, next);
  }

  function obtain(item: Good, count: number, visited: ReadonlySet<string>, excludedSource?: string): boolean {
    const goal = `produce:${item}`;
    if (visited.has(goal)) return false;
    const incoming = onWay(state, own, item);
    const missing = Math.min(12, count - (own.stock[item] ?? 0) - incoming);
    if (missing <= 0) {
      if (incoming) wait('transit:' + item);
      return false;
    }
    const completed = engineer.factory.buildings.find(machine => machine.level === experimentalFloor && machine.output?.includes(item));
    if (completed && warehouseLoad(own) < own.capacity) {
      return command(state, engineer, { type: 'world', command: { action: 'extract-cargo', building: completed.id, slot: 'output', item } });
    }
    wait('material:' + item);
    if (rawAtWorkshop.some(raw => raw === item)) return manufacture(state, engineer, item);
    const mineSites = controlled.filter(sector => sector.material === item && sector.kind === 'mine');
    // Keep a small working stock of mined inputs to avoid one flight per
    // component. Leave room for intermediate products and incoming freight.
    const room = own.capacity - warehouseLoad(own);
    const batch = Math.min(room, mineSites.length && room > own.capacity / 2 ? Math.max(missing, 8) : missing);
    if (batch <= 0) wait('warehouse');
    const mineSupply = mineSites.flatMap(sector => {
      const field = store(state, operationWarehouse(engineer.faction, sector.id));
      return field ? [field] : [];
    });
    for (const source of [hub, ...allies.filter(ally => ally.id !== engineer.id).map(ally => factoryStore(state, ally)), ...mineSupply]) {
      if (source.id === excludedSource) continue;
      const committed = source === hub ? hubDemand[item] ?? 0 : 0;
      const available = Math.min(Math.max(0, (source.stock[item] ?? 0) - committed), batch, 32);
      if (!available) continue;
      const owner = allies.find(ally => factoryId(ally.id) === source.id) ?? engineer;
      if (ship(state, owner, source, own, { [item]: available })) return true;
    }
    if (mineSites.length) {
      for (const sector of mineSites) {
        const field = store(state, operationWarehouse(engineer.faction, sector.id));
        if (!field && command(state, engineer, { type: 'world', command: { action: 'fortify', sector: sector.id } })) return true;
        const quota = world.operations.find(operation => operation.faction === engineer.faction && operation.sector === sector.id)?.strength ?? 0;
        const quantity = field ? Math.min(batch - (field.stock[item] ?? 0), quota, 32, field.capacity - warehouseLoad(field)) : 0;
        if (quantity > 0 && command(state, engineer, { type: 'world', command: { action: 'mine', sector: sector.id, quantity } })) return true;
      }
    }
    if (!isRecipe(item) || RECIPES[item].output !== item) {
      if (world.sectors.some(sector => sector.kind === 'mine' && sector.material === item) && !mineSites.length) {
        miningNeeds.add(item);
        wait('mine:' + item);
      } else if (mineSites.length) wait('quota-or-transport:' + item);
      return false;
    }
    const opticalSupply = (own.stock.rare ?? 0) + (hub.stock.rare ?? 0) + (own.stock.processor ?? 0) + onWay(state, own, 'rare');
    let recipeId: RecipeId = item === 'drone' ? 'drone-field' : item === 'radio' ? 'radio-analog'
      : item === 'server' && technologies.includes('distributed-control') ? 'server-modular'
      : item === 'powercell' && technologies.includes('composites') && technologies.includes('storage') ? 'powercell-solid'
      : item === 'satellite' && technologies.includes('orbital-nav') ? 'satellite-cubesat'
      : item === 'sensor' && technologies.includes('computing') && opticalSupply > 0 ? 'sensor-optical'
      : item === 'steel' && technologies.includes('grid') ? 'steel-electric' : item;
    if (stagnant()) {
      // Reconsider the recipe when a full strategic cycle did not reduce
      // the deficit. Only switch to a researched path with a viable source.
      const unlocked = (id: RecipeId) => !RECIPES[id].research || technologies.some(t => t === RECIPES[id].research);
      const available = (input: Good) => (own.stock[input] ?? 0) + onWay(state, own, input)
        + Math.max(0, (hub.stock[input] ?? 0) - (hubDemand[input] ?? 0)) > 0
        || controlled.some(sector => sector.material === input);
      if (item === 'server' && !available('rare') && available('lithium')) recipeId = 'server';
      if (item === 'powercell' && !available('bauxite') && unlocked('powercell')) recipeId = 'powercell';
      if (item === 'sensor' && !available('bauxite') && available('rare') && unlocked('sensor-optical')
        && technologies.includes('computing')) recipeId = 'sensor-optical';
      if (item === 'gears' && !available('crude') && unlocked('gears-cast')) recipeId = 'gears-cast';
    }
    const recipe = RECIPES[recipeId];
    if (recipe.research && Object.hasOwn(RESEARCH, recipe.research) && !technologies.some(entry => entry === recipe.research)) {
      return research(recipe.research as ResearchId, new Set(visited).add(goal));
    }
    const active = engineer.factory.buildings.find(building => building.level === experimentalFloor && building.recipe === recipeId);
    const path = new Set(visited).add(goal);
    for (const [input, amount] of recipeInputs(recipe)) {
      const buffered = active?.buffer.filter(good => good === input).length ?? 0;
      const present = (own.stock[input] ?? 0) + buffered;
      if (present < amount * missing && obtain(input, amount * missing - buffered, path)) return true;
      if (present < amount) return false;
    }
    wait('produce:' + recipeId);
    const started = manufacture(state, engineer, item, recipeId);
    if (!started) wait(!world.treasury[engineer.faction] && engineer.factory.credits < 100 ? 'treasury' : 'workshop');
    return started;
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
  const progress = seasonProgress(state,engineer.faction);
  const strategic = progress.goals.map(goal => goal.sector);
  if (progress.held >= REQUIRED_GOALS && !progress.elevator) {
    const [, prerequisite, modules] = PROJECTS.elevator;
    if (!technologies.includes(prerequisite)) {
      if (research(prerequisite, new Set())) return true;
    } else {
      const site = projectWarehouse(state, engineer.faction, 'elevator');
      if (!site) {
        checkpoint('site', hub, {});
        const candidates = [hub.sector, ...controlled.map(sector => sector.id)];
        for (const sector of new Set(candidates)) {
          if (command(state, engineer, { type: 'world', command: { action: 'project-site', project: 'elevator', sector } })) {
            delete engineer.rivalPlan;
            return true;
          }
        }
        wait('site');
        return false;
      }
      const installed = installedProjectModules(state, engineer.faction, 'elevator');
      const module = modules.findIndex((_, index) => !installed.includes(index));
      const bill = modules[module]!;
      if (hasMaterials(site.stock, bill)) {
        const installedNow = command(state, engineer, { type: 'world', command: { action: 'project', project: 'elevator', module } });
        if (installedNow) delete engineer.rivalPlan;
        return installedNow;
      }
      checkpoint('elevator:' + module, site, bill);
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
  for (const ally of allies) {
    const treasury = state.world.treasury[ally.faction];
    if (ally.factory.credits < 100 && treasury > 0) {
      command(state, ally, { type: 'world', command: { action: 'funding', quantity: Math.min(240, treasury) } });
    }
  }
  if (planIndustry(state, engineer, allies)) return;
  setWork(state, engineer, undefined);
  for (const player of allies.filter(ally => ally.id !== engineer.id)) {
    const offer = municipalOffer(state, player);
    if (offer.active && !offer.claimed && offer.supply >= offer.quantity && offer.remaining >= offer.cost) {
      command(state, player, { type: 'world', command: { action: 'municipal-order', season: offer.season, cycle: offer.cycle } });
    }
    const order = state.contracts.find(entry => entry.municipal?.cycle === offer.cycle && entry.supplier === player.id
      && entry.accepted < entry.quantity && entry.deadline > state.minute);
    if (!order || state.drones.some(drone => drone.route?.contract === order.id)) continue;
    const from = store(state, factoryId(player.id));
    const to = store(state, order.to ?? hubId(player.faction));
    if (from && to && ship(state, player, from, to, { [order.good]: order.quantity - order.accepted }, order.id)) return;
  }
}
