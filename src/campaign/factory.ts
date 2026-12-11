import { BUILDING_SPECS, FIXED_DT } from '../core/constants';
import { createDroneDemo } from '../core/drone-demo';
import { getEnergyStats } from '../core/economy';
import { acceptsItem, ITEM_LABELS, recipeInputs, recipeOf } from '../core/recipes';
import { simulateStep } from '../core/simulation';
import type { Building, Direction, ItemType, PlaceCommand } from '../core/types';
import { recordContribution } from './contribution';
import { EQUIPMENT, type EquipmentId } from './content';
import { plantConditions } from './plant';
import { factoryPolicy, type FactoryPolicy, type MachineSetup } from './world-model';
import { isCampaignProduct, warehouseLoad, type CampaignState, type Good, type Player, type Role, type StarterBlueprint, type Warehouse } from './model';

const starterSites: Record<Role, { x: number; z: number; level: number; rotation: Direction }> = {
  airframe: { x: 4, z: 5, level: 2, rotation: 1 },
  battery: { x: 8, z: 5, level: 1, rotation: 3 },
  controller: { x: 6, z: 3, level: 1, rotation: 0 },
};

const specializationEquipment: Record<Role, readonly EquipmentId[]> = {
  airframe: ['furnace', 'mill', 'lathe', 'press'],
  battery: ['reactor', 'passive', 'liquid', 'capacitor'],
  controller: ['testbench', 'lithography', 'controller', 'cleanroom'],
};
const specializationDiscountPercent = 20;

export function starterAssembly(role: Role): PlaceCommand & Required<Pick<PlaceCommand, 'level'>> {
  return { type: 'place', buildingType: 'processor', recipe: role, ...starterSites[role] };
}

export function equipmentPurchasePrice(role: Role | undefined, equipment: EquipmentId): number {
  const cost = EQUIPMENT[equipment].cost;
  return role && specializationEquipment[role].includes(equipment)
    ? Math.ceil(cost * (100 - specializationDiscountPercent) / 100) : cost;
}

export function specializationBenefit(role: Role): string {
  return `Скидка ${specializationDiscountPercent}% на покупку оборудования: ${specializationEquipment[role].map(id => EQUIPMENT[id].name.toLowerCase()).join(', ')}.`;
}

type StarterObjective = {
  title: string;
  detail: string;
  cell?: { x: number; z: number; level: number };
  complete?: boolean;
};

export function starterObjective(player: Pick<Player, 'role' | 'starterBlueprint' | 'factory' | 'ports' | 'produced'>): StarterObjective | undefined {
  if (player.starterBlueprint !== 'incomplete') return undefined;
  const title = `Первый выпуск · ${ITEM_LABELS[player.role]}`;
  if ((player.produced[player.role] ?? 0) > 0) {
    return { title, detail: 'Первая продукция на складе. Проверяйте муниципальные заказы по специализации на доске задач.', complete: true };
  }
  const stations = player.factory.buildings.filter(building => building.type === 'processor' && building.recipe === player.role);
  if (!stations.length) {
    const cell = starterSites[player.role];
    return { title, detail: `Поставьте станцию «${ITEM_LABELS[player.role]}» на ${cell.level + 1}-м этаже, клетка ${cell.x + 1}, ${cell.z + 1}.`, cell };
  }
  const assigned = stations.filter(building => player.ports.includes(building.id));
  if (!assigned.length) {
    const station = stations[0]!;
    return { title, detail: 'Выберите станцию сборки и включите отгрузку в её инспекторе.', cell: { x: station.x, z: station.z, level: station.level ?? 0 } };
  }
  return { title, detail: 'Отгрузка включена. Дождитесь первой партии или проверьте подачу ингредиентов и питание станции.' };
}

function belongsToLine(building: Building, role: Role): boolean {
  // Reuse the three independent production branches from the tabletop drone demo.
  const { x, z, level, recipe } = building;
  switch (role) {
    case 'airframe':
      return (level === 1 && x <= 5)
        || (level === 2 && ['4,4', '3,5', '4,6', '4,5'].includes(`${x},${z}`));
    case 'battery':
      return level === 1 && x >= 7
        && (recipe === 'cell' || recipe === 'wire' || recipe === 'battery' || building.resource === 'copper');
    case 'controller':
      return level === 0 || (level === 1 && x === 6 && (z === 2 || z === 3));
  }
}

export function makePlayer(id: string, name: string, faction: Player['faction'], role: Role, starter: StarterBlueprint = 'complete'): Player {
  const factory = createDroneDemo();
  const generators = factory.buildings.filter(building => building.type === 'generator');
  factory.buildings = factory.buildings.filter(building => building.type !== 'generator' && belongsToLine(building, role));
  const generatorsNeeded = Math.ceil(getEnergyStats(factory).demand / BUILDING_SPECS.generator.power);
  factory.buildings.push(...generators.slice(0, generatorsNeeded));
  factory.factoryId = id;
  factory.credits = 900;
  if (starter === 'incomplete') {
    factory.buildings = factory.buildings.filter(building => building.recipe !== role);
    factory.starterInventory.processor = Math.max(1, factory.starterInventory.processor);
  }
  const ports = factory.buildings.filter(building => building.recipe === role).map(building => building.id);
  return { id, name, faction, role, factory, starterBlueprint: starter, revision: 0, ports, produced: {} };
}

export function recoverCargo(policy: FactoryPolicy, warehouse: Warehouse, items: Iterable<ItemType>): void {
  let room = warehouse.capacity - warehouseLoad(warehouse);
  for (const item of items) {
    if (room > 0) {
      warehouse.stock[item] = (warehouse.stock[item] ?? 0) + 1;
      room--;
    } else {
      const tray = (policy.salvage ??= { cargo: {}, equipment: {} }).cargo;
      tray[item] = (tray[item] ?? 0) + 1;
    }
  }
}

export function claimRecoveredCargo(policy: FactoryPolicy, warehouse: Warehouse): number {
  const cargo = policy.salvage?.cargo;
  if (!cargo) return 0;
  let room = Math.max(0, warehouse.capacity - warehouseLoad(warehouse));
  let moved = 0;
  for (const [item, available] of Object.entries(cargo) as [Good, number][]) {
    const count = Math.min(available, room);
    if (!count) continue;
    warehouse.stock[item] = (warehouse.stock[item] ?? 0) + count;
    if (available === count) delete cargo[item];
    else cargo[item] = available - count;
    room -= count;
    moved += count;
  }
  return moved;
}

export function recoverEquipment(policy: FactoryPolicy, setup: MachineSetup | undefined): void {
  if (!setup || setup.equipment === 'standard') return;
  const tray = (policy.salvage ??= { cargo: {}, equipment: {} }).equipment;
  (tray[setup.equipment] ??= []).push(setup.wear);
}

export function factoryOutputInLastHour(policy: FactoryPolicy | undefined, minute: number): number {
  return (policy?.outputLog ?? []).reduce((total, entry) => entry.minute > minute - 60 ? total + entry.units : total, 0);
}

/** A campaign minute advances two seconds of the tabletop engine. */
export function runFactoryMinute(player: Player, warehouse: Warehouse, day: string, campaign?: CampaignState): void {
  if (player.factory.isPaused) return;
  if (campaign && player.lastActiveMinute !== undefined && campaign.minute - player.lastActiveMinute > 24 * 60) return;
  const full = !!campaign?.world;
  const policy = full ? factoryPolicy(player) : undefined;
  const conditions = full && campaign ? plantConditions(campaign, player) : undefined;
  const simulatedSeconds = 2;
  if (conditions?.brownout ?? getEnergyStats(player.factory).brownout) {
    conditions?.finishMinute(simulatedSeconds);
    return;
  }
  const steps = Math.round(simulatedSeconds / FIXED_DT);
  const imports = new Set(policy?.imports);
  const ports = new Set(player.ports);
  const available = (building: Building) => building.enabled && !conditions?.unpowered?.has(building.id);
  const active = full ? player.factory.buildings.filter(available) : [];
  const terminalCount = active.filter(building => ports.has(building.id)
    && ['terminal', 'buffer'].includes(policy?.machinery[building.id]?.equipment ?? '')).length;
  const exportLimit = full ? 3 + terminalCount * 4 : Infinity;
  const importLimit = full ? 4 + active.filter(building => imports.has(building.id)).length : Infinity;
  let sent = 0;
  let received = 0;
  for (let step = 0; step < steps; step++) {
    for (const building of player.factory.buildings) {
      if (!available(building)) continue;
      const isImporter = imports.has(building.id);
      if (building.type === 'processor' && (isImporter || building.recipe === 'cell')) {
        const ingredients = isImporter ? recipeInputs(recipeOf(building)).map(([item]) => item) : ['lithium'] as const;
        for (const item of ingredients) {
          if (received >= importLimit) break;
          if ((warehouse.stock[item] ?? 0) > 0 && acceptsItem(building, item)) {
            warehouse.stock[item] = (warehouse.stock[item] ?? 0) - 1;
            building.buffer.push(item);
            received++;
          }
        }
      }
      const product = (building.type === 'extractor' && full ? building.buffer : building.output)?.[0];
      if (sent < exportLimit && isCampaignProduct(product) && ports.has(building.id) && warehouseLoad(warehouse) < warehouse.capacity) {
        if (building.type === 'extractor') building.buffer.shift();
        else building.output?.shift();
        warehouse.stock[product] = (warehouse.stock[product] ?? 0) + 1;
        player.produced[product] = (player.produced[product] ?? 0) + 1;
        sent++;
      }
    }
    player.factory = simulateStep(player.factory, FIXED_DT, day, conditions).state;
  }
  conditions?.finishMinute(simulatedSeconds);
  if (policy && campaign && sent > 0) {
    recordContribution(player, campaign.minute, 'produced', sent);
    policy.outputLog = (policy.outputLog ?? []).filter(entry => entry.minute > campaign.minute - 60);
    const last = policy.outputLog.at(-1);
    if (last?.minute === campaign.minute) last.units += sent;
    else policy.outputLog.push({ minute: campaign.minute, units: sent });
  }
}
