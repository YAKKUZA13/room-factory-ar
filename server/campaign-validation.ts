import { BUILDING_TYPES } from '../src/core/constants';
import { isRawResource, isRecipe, readConveyorRouting } from '../src/core/recipes';
import type { ConveyorRouting, RawResource, RecipeId } from '../src/core/types';
import type { CampaignCommand, Inventory } from '../src/campaign/model';
import { CampaignError } from '../src/campaign/engine';
import { EQUIPMENT, PROJECTS, RESEARCH, TRANSPORT } from '../src/campaign/content';
import type { WorldCommand } from '../src/campaign/world-model';
import { FRONT_BATCH_LIMIT } from '../src/campaign/front';
import { GOODS, MODULES, PLAN_LIMIT, isGood } from '../src/campaign/model';

export function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}

function invalid(): never {
  throw new CampaignError('Проверьте параметры команды.');
}

function integer(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) invalid();
  return value;
}

function str(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 80) invalid();
  return value;
}

function bool(value: unknown): boolean {
  if (typeof value !== 'boolean') invalid();
  return value;
}

function optional<T>(value: unknown, check: (val: unknown) => T): T | undefined {
  return value === undefined ? undefined : check(value);
}

function parseEdit(value: unknown): Extract<CampaignCommand, { type: 'edit' }>['command'] {
  const edit = record(value);
  const x = () => integer(edit.x, 0, 9);
  const z = () => integer(edit.z, 0, 9);
  const level = optional(edit.level, val => integer(val, 0, 5));
  const rotation = optional(edit.rotation, val => integer(val, 0, 3) as 0 | 1 | 2 | 3);
  const configure = (): { recipe?: RecipeId; resource?: RawResource; liftDirection?: 'up' | 'down'; conveyorRouting?: ConveyorRouting } => {
    const { recipe, resource, liftDirection, conveyorRouting } = edit;
    if (recipe !== undefined && !isRecipe(recipe)) invalid();
    if (resource !== undefined && !isRawResource(resource)) invalid();
    if (liftDirection !== undefined && liftDirection !== 'up' && liftDirection !== 'down') invalid();
    const routing = readConveyorRouting(conveyorRouting);
    if (conveyorRouting !== undefined && !routing) invalid();
    return { recipe, resource, liftDirection, conveyorRouting: routing };
  };
  switch (edit.type) {
    case 'place': {
      const buildingType = BUILDING_TYPES.find(type => type === edit.buildingType);
      if (!buildingType || rotation === undefined) invalid();
      return { type: 'place', buildingType, x: x(), z: z(), level, rotation, ...configure() };
    }
    case 'move': return { type: 'move', id: str(edit.id), x: x(), z: z(), level, rotation };
    case 'rotate': return { type: 'rotate', id: str(edit.id), clockwise: bool(edit.clockwise) };
    case 'remove': return { type: 'remove', id: str(edit.id) };
    case 'toggle': return { type: 'toggle', id: str(edit.id), enabled: bool(edit.enabled) };
    case 'configure': return { type: 'configure', id: str(edit.id), ...configure() };
    case 'pause': return { type: 'pause', paused: bool(edit.paused) };
    default: return invalid();
  }
}

function knownKey<T extends object>(table: T, value: unknown): keyof T {
  if (typeof value !== 'string' || !Object.hasOwn(table, value)) invalid();
  return value as keyof T;
}

function manifest(value: unknown): Inventory {
  const input = record(value);
  const items: Inventory = {};
  for (const good of GOODS) {
    if (input[good] !== undefined) items[good] = integer(input[good], 0, 1024);
  }
  if (Object.keys(input).some(key => !isGood(key))) invalid();
  return items;
}

function parseWorld(input: unknown): WorldCommand {
  const value = record(input);
  const sector = () => integer(value.sector, 0, 60);
  const quantity = () => integer(value.quantity, 1, 2000);
  switch (value.action) {
    case 'operation':
    case 'fortify':
    case 'rail':
      return { action: value.action, sector: sector() };
    case 'deploy-units':
      return { action: value.action, from: str(value.from), sector: sector(), quantity: integer(value.quantity, 1, FRONT_BATCH_LIMIT) };
    case 'recover-units':
      return { action: value.action, to: str(value.to), sector: sector(), quantity: integer(value.quantity, 1, FRONT_BATCH_LIMIT) };
    case 'regional-line':
      if (!isRecipe(value.recipe)) invalid();
      return { action: 'regional-line', sector: sector(), recipe: value.recipe };
    case 'mine':
      return { action: 'mine', sector: sector(), quantity: integer(value.quantity, 1, 96) };
    case 'research':
      return { action: 'research', technology: knownKey(RESEARCH, value.technology) };
    case 'project':
      return { action: 'project', project: knownKey(PROJECTS, value.project), module: integer(value.module, 0, 3) };
    case 'project-site':
      return { action: 'project-site', project: knownKey(PROJECTS, value.project), sector: sector() };
    case 'assemble':
      return { action: 'assemble', vehicle: knownKey(TRANSPORT, value.vehicle) };
    case 'factory':
      if (typeof value.speed !== 'number' || !Number.isFinite(value.speed) || value.speed < 0.5 || value.speed > 2) invalid();
      return { action: 'factory', building: str(value.building), equipment: knownKey(EQUIPMENT, value.equipment), speed: value.speed };
    case 'extract-cargo': {
      if ((value.slot !== 'input' && value.slot !== 'output') || !isGood(value.item)) invalid();
      return { action: 'extract-cargo', building: str(value.building), slot: value.slot, item: value.item };
    }
    case 'claim-salvage': return { action: 'claim-salvage' };
    case 'power-priority': return { action: 'power-priority', building: str(value.building), interruptible: bool(value.interruptible) };
    case 'repair':
      return { action: 'repair', building: str(value.building) };
    case 'import':
      return { action: 'import', building: str(value.building), enabled: bool(value.enabled) };
    case 'order':
      if (!isGood(value.good) || (value.side !== 'ask' && value.side !== 'bid')) invalid();
      return { action: 'order', side: value.side, good: value.good, price: integer(value.price, 1, 1000), quantity: quantity(), market: optional(value.market, str) };
    case 'cancel-order':
      return { action: 'cancel-order', order: str(value.order) };
    case 'investment':
    case 'funding':
    case 'loan':
      return { action: value.action, quantity: quantity() };
    case 'repay':
      return { action: 'repay' };
    case 'insurance':
    case 'reserve-contract':
      return { action: value.action, contract: str(value.contract) };
    case 'recall':
      return { action: 'recall', vehicle: str(value.vehicle) };
    case 'rebase':
      return { action: 'rebase', vehicle: str(value.vehicle), to: str(value.to) };
    case 'municipal-order':
      return { action: 'municipal-order', season: integer(value.season, 1, Number.MAX_SAFE_INTEGER),
        cycle: integer(value.cycle, 0, Number.MAX_SAFE_INTEGER) };
    case 'outpost-contract':
    case 'project-contract': {
      if (!isGood(value.good)) invalid();
      const terms = { good: value.good, quantity: quantity(), price: integer(value.price, 1, 1000),
        hours: integer(value.hours, 1, 72), factionFunds: bool(value.factionFunds) };
      return value.action === 'project-contract' ? { action: value.action, project: knownKey(PROJECTS, value.project), ...terms }
        : { action: value.action, sector: sector(), ...terms };
    }
    case 'next':
      return { action: 'next', weeks: integer(value.weeks, 2, 4) };
    case 'offer-swap':
      return { action: value.action, season: integer(value.season, 2, Number.MAX_SAFE_INTEGER), target: str(value.target) };
    case 'accept-swap':
    case 'cancel-swap':
      return { action: value.action, season: integer(value.season, 2, Number.MAX_SAFE_INTEGER), offer: str(value.offer) };
    case 'switch-faction':
      if (value.faction !== 'foundry' && value.faction !== 'relay') invalid();
      return { action: 'switch-faction', faction: value.faction };
    default: return invalid();
  }
}

export function parseCampaignCommand(input: unknown): CampaignCommand {
  const value = record(input);
  switch (value.type) {
    case 'world': return { type: 'world', command: parseWorld(value.command) };
    case 'stop-plan': return { type: 'stop-plan', proposal: str(value.proposal) };
    case 'supply-plan': {
      if (!Array.isArray(value.legs) || value.legs.length < 2 || value.legs.length > PLAN_LIMIT) invalid();
      const legs = value.legs.map(item => {
        const leg = record(item);
        if (!isGood(leg.good)) invalid();
        return { drone: str(leg.drone), from: str(leg.from), to: str(leg.to), good: leg.good,
          quantity: integer(leg.quantity, 1, 1024), contract: leg.contract === null ? null : str(leg.contract) };
      });
      return { type: 'supply-plan', legs, deadline: integer(value.deadline, 1, Number.MAX_SAFE_INTEGER),
        budget: integer(value.budget, 0, 1000000) };
    }
    case 'vote': return { type: 'vote', proposal: str(value.proposal), approve: bool(value.approve) };
    case 'launch': return { type: 'launch', season: integer(value.season, 1, Number.MAX_SAFE_INTEGER) };
    case 'start': return { type: 'start' };
    case 'commission':
      if (value.source === undefined) return { type: 'commission' };
      if (value.source !== 'factory' && value.source !== 'hub') invalid();
      return { type: 'commission', source: value.source };
    case 'edit':
      return { type: 'edit', revision: integer(value.revision, 0, Number.MAX_SAFE_INTEGER), command: parseEdit(value.command) };
    case 'port':
      return { type: 'port', building: str(value.building), enabled: bool(value.enabled) };
    case 'route': {
      const cargo = manifest(value.cargo);
      const backhaul = optional(value.backhaul, manifest);
      return { type: 'route', drone: str(value.drone), from: str(value.from), to: str(value.to), cargo, backhaul,
        repeat: bool(value.repeat), batteryBelow: value.batteryBelow === null ? null : integer(value.batteryBelow, 1, 2048),
        contract: value.contract === null ? null : str(value.contract) };
    }
    case 'cancel-route': return { type: 'cancel-route', drone: str(value.drone) };
    case 'divert': return { type: 'divert', drone: str(value.drone), to: str(value.to) };
    case 'contract':
      if (!isGood(value.good)) invalid();
      return { type: 'contract', good: value.good, quantity: integer(value.quantity, 1, 150),
        price: integer(value.price, 1, 1000), hours: integer(value.hours, 1, 24), supplier: optional(value.supplier, str) };
    case 'lithium': return { type: 'lithium', quantity: integer(value.quantity, 1, 32) };
    case 'module': {
      const module = Object.keys(MODULES).find(key => key === value.module) as keyof typeof MODULES | undefined;
      if (!module) invalid();
      return { type: 'module', module };
    }
    default: return invalid();
  }
}
