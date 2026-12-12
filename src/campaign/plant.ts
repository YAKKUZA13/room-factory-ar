import { BUILDING_SPECS } from '../core/constants';
import { recipeOf } from '../core/recipes';
import type { Building, FactoryState, ItemType } from '../core/types';
import type { SimulationConditions } from '../core/simulation';
import { EQUIPMENT, type EquipmentId } from './content';
import { hasProject } from './projects';
import { factoryPolicy, type FactoryPolicy } from './world-model';
import type { CampaignState, Player } from './model';

export function footprintCells(building: Pick<Building, 'x' | 'z' | 'rotation' | 'level'>, size: number) {
  return Array.from({ length: size }, (_, index) => {
    const dx = index % 2;
    const dz = Math.floor(index / 2);
    const shifts = [[dx, dz], [dz, -dx], [-dx, -dz], [-dz, dx]] as const;
    const [x, z] = shifts[building.rotation];
    return { x: building.x + x, z: building.z + z, level: building.level ?? 0 };
  });
}

export function reservedCells(factory: Readonly<FactoryState>, policy: FactoryPolicy) {
  return factory.buildings.flatMap(building => {
    const size = EQUIPMENT[policy.machinery[building.id]?.equipment ?? 'standard'].footprint;
    return size > 1 ? footprintCells(building, size).slice(1) : [];
  });
}

export function footprintFits(factory: FactoryState, policy: FactoryPolicy, changedId?: string, equipment?: EquipmentId): boolean {
  const cells = new Set<string>();
  for (const building of factory.buildings) {
    const setup = building.id === changedId && equipment ? equipment : policy.machinery[building.id]?.equipment ?? 'standard';
    for (const { x, z, level } of footprintCells(building, EQUIPMENT[setup].footprint)) {
      if (x < 0 || x >= factory.width || z < 0 || z >= factory.height) return false;
      const cell = `${level}:${x}:${z}`;
      if (cells.has(cell)) return false;
      cells.add(cell);
    }
  }
  return true;
}

export function equipmentFits(building: Building, id: EquipmentId): boolean {
  if (id === 'standard') return true;
  if (id === 'belt') return building.type === 'conveyor';
  if (id === 'lift') return building.type === 'lift';
  if (id === 'terminal' || id === 'buffer') return building.type === 'processor' || building.type === 'extractor';
  if (EQUIPMENT[id].speed === 0) return building.type === 'generator';
  if (building.type !== 'processor') return false;
  const output = recipeOf(building).output;
  return output !== undefined && machineOutputs[id]?.includes(output) === true;
}

const machineOutputs: Partial<Record<EquipmentId, readonly ItemType[]>> = {
  furnace: ['plate', 'alloy', 'steel', 'aluminium', 'titanium'],
  arc: ['plate', 'alloy', 'steel', 'aluminium', 'titanium'],
  mill: ['plate', 'steel', 'copper-foil', 'wire', 'shaft', 'frame'],
  lathe: ['gears', 'bearings', 'shaft', 'motors', 'rotors'],
  precision: ['gears', 'bearings', 'shaft', 'motors', 'rotors', 'hydraulics'],
  additive: ['shaft', 'gears', 'frame', 'rotors', 'composite', 'airframe'],
  press: ['plate', 'copper-foil', 'composite', 'frame', 'airframe'],
  reactor: ['pellets', 'plastic', 'alloy', 'composite', 'electrolyte', 'cell'],
  refinery: ['fuel', 'lubricant', 'electrolyte'],
  extruder: ['pellets', 'plastic', 'insulated-wire', 'composite', 'rotors'],
  reclaimer: ['steel', 'aluminium', 'fuel', 'bearings', 'motors', 'processor', 'battery'],
  lithography: ['silicon', 'chip', 'sensor', 'processor', 'board'],
  assembler: ['airframe', 'avionics', 'motors', 'battery', 'powercell', 'transformer', 'drone'],
  testbench: ['sensor', 'navigation', 'controller', 'battery', 'avionics'],
  avionics: ['avionics', 'navigation', 'radio', 'controller', 'relay'],
  cleanroom: ['silicon', 'chip', 'board', 'programmable-board', 'processor', 'sensor'],
  lab: ['satellite', 'relay', 'server', 'navigation'],
  controller: ['board', 'programmable-board', 'controller', 'sensor', 'processor'],
};

export function ratedPower(building: Pick<Building, 'type'>, equipment: EquipmentId, speed: number): number {
  if (building.type === 'generator') return 0;
  const powerMultiplier = speed <= 1 ? speed : 1 + 2 * (speed - 1);
  return (Math.abs(BUILDING_SPECS[building.type].power) + EQUIPMENT[equipment].power) * powerMultiplier;
}

/** One simulation minute. Preview and production share the same thermal and wear model. */
export function machineMinute(gear: EquipmentId, speed: number, heat: number, cooling: number, load: number) {
  const generated = load * Math.max(0, 0.3 + 0.14 * EQUIPMENT[gear].power + 1.8 * (speed - 1));
  const nextHeat = Math.min(100, Math.max(0, heat + generated - 0.4 - cooling / 20));
  const wear = load * (0.025 + 0.075 * Math.max(0, speed - 1)) * (1 + nextHeat / 50);
  return { heat: nextHeat, wear };
}

export function equipmentProfile(type: Building['type'], id: EquipmentId, speed: number, heat: number, cooling: number) {
  const gear = EQUIPMENT[id];
  const generator = type === 'generator';
  const minute = machineMinute(id,speed,heat,cooling,generator ? 0 : 1);
  return {
    area:gear.footprint, cooling:gear.cooling, capacity:id === 'capacitor' ? gear.power * 5 : 0,
    power:generator ? BUILDING_SPECS.generator.power + (id === 'capacitor' ? 0 : gear.power) : ratedPower({type},id,speed),
    speed:generator ? 0 : machineRate(id,speed,heat),
    heat:minute.heat - heat, wear:minute.wear,
  };
}

export function machineRate(id: EquipmentId, speed: number, heat: number) {
  return EQUIPMENT[id].speed * speed * Math.max(.25,1-heat/120);
}

export function plantConditions(state: CampaignState, player: Player): SimulationConditions & { finishMinute(simulatedSeconds: number): void } {
  const policy = factoryPolicy(player);
  const rates: Record<string, number> = Object.create(null);
  const workSeconds = new Map<string, number>();
  for (const building of player.factory.buildings) {
    if (building.type === 'processor' || building.type === 'extractor') {
      policy.machinery[building.id] ??= { equipment: 'standard', speed: 1, heat: 0, wear: 0 };
    }
  }
  const powered = player.factory.buildings.filter(building => building.enabled);
  const owned = state.world?.sectors.filter(sector => sector.owner === player.faction) ?? [];
  const fusion = hasProject(state, player.faction, 'fusion');
  const gridBonus = owned.filter(sector => sector.kind === 'power').length * 2 + (fusion ? 20 : 0);
  let generation = gridBonus;
  let demand = 0;
  let cooling = 0;
  let capacity = 0;
  const interruptible = new Set(policy.interruptible);
  const flexibleLoads: { id: string; power: number; cooling: number }[] = [];
  const unpowered = new Set<string>();
  for (const building of powered) {
    const setup = policy.machinery[building.id];
    const gear = EQUIPMENT[setup?.equipment ?? 'standard'];
    cooling += gear.cooling;
    if (building.type === 'generator') {
      generation += BUILDING_SPECS.generator.power;
      if (setup?.equipment === 'capacitor') capacity += gear.power * 5;
      else generation += gear.power;
    } else {
      const power = ratedPower(building, setup?.equipment ?? 'standard', setup?.speed ?? 1);
      demand += power;
      if (power > 0 && interruptible.has(building.id)) flexibleLoads.push({ id: building.id, power, cooling: gear.cooling });
    }
  }
  policy.charge = Math.min(capacity, policy.charge);
  if (demand - generation > policy.charge) {
    flexibleLoads.sort((a, b) => b.power - a.power);
    for (const load of flexibleLoads) {
      unpowered.add(load.id);
      demand -= load.power;
      cooling -= load.cooling;
      if (demand - generation <= policy.charge) break;
    }
  }
  const shortfall = Math.max(0, demand - generation);
  const buffer = Math.min(policy.charge, shortfall);
  const brownout = shortfall > buffer;
  policy.charge = brownout ? policy.charge : Math.min(capacity, policy.charge - buffer + Math.max(0, generation - demand));
  policy.status = { demand, supply: generation + buffer, cooling, brownout, ...(unpowered.size ? { shed: [...unpowered] } : {}) };
  for (const building of player.factory.buildings) {
    const setup = policy.machinery[building.id];
    if (!setup || building.type === 'generator') continue;
    rates[building.id] = setup.wear >= 100 ? 0 : machineRate(setup.equipment,setup.speed,setup.heat);
  }
  return {
    brownout, rates, unpowered,
    recordWork(id, seconds) { workSeconds.set(id, (workSeconds.get(id) ?? 0) + seconds); },
    finishMinute(simulatedSeconds: number) {
      for (const [id, setup] of Object.entries(policy.machinery)) {
        const load = (workSeconds.get(id) ?? 0) / simulatedSeconds;
        const next = machineMinute(setup.equipment,setup.speed,setup.heat,cooling,load);
        setup.heat = next.heat;
        setup.wear = Math.min(100,setup.wear+next.wear);
      }
    },
  };
}
