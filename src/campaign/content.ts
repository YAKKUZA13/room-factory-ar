import { ITEM_LABELS } from '../core/recipes';
import type { CampaignState, Faction, Inventory } from './model';
import type { ItemType } from '../core/types';

export const FULL_DURATION = 21 * 24 * 60;
export const EXCHANGE_DELIVERY_MINUTES = 20;
export const SOLO_BUY_LIMIT = 30;
export const STARTING_RESEARCH = ['metallurgy', 'chemistry', 'machining'] as const;
export type Material = ItemType;
export const MATERIALS = Object.keys(ITEM_LABELS) as Material[];
export const MATERIAL_NAMES = ITEM_LABELS;

interface Research {
  name: string;
  requires: readonly string[];
  inputs: Inventory;
}
export const RESEARCH = {
  metallurgy: ['Металлургия', [], { plate: 8 }],
  chemistry: ['Промышленная химия', [], { plastic: 8 }],
  machining: ['Механообработка', [], { plate: 8 }],
  alloying: ['Легирование', ['metallurgy'], { steel: 10, aluminium: 6 }],
  composites: ['Композиты', ['chemistry'], { aluminium: 8, plastic: 8 }],
  'machine-tools': ['Станкостроение', ['machining'], { gears: 8, bearings: 6 }],
  metrology: ['Метрология', ['machining'], { gears: 6, 'programmable-board': 5 }],
  telemetry: ['Телеметрия', ['metrology'], { sensor: 6, controller: 6 }],
  computing: ['Вычислительная техника', ['metrology'], { sensor: 6, chip: 10 }],
  grid: ['Промышленная электросеть', ['metallurgy'], { steel: 8, battery: 6 }],
  storage: ['Накопители энергии', ['grid', 'chemistry'], { transformer: 6, electrolyte: 8 }],
  'distributed-control': ['Распределённое управление', ['computing', 'storage', 'telemetry'], { processor: 6, powercell: 4, radio: 6 }],
  guidance: ['Автономная навигация', ['telemetry'], { radio: 8, sensor: 8 }],
  networks: ['Ретрансляционные сети', ['telemetry', 'storage', 'composites'], { radio: 8, powercell: 5, composite: 6 }],
  spaceflight: ['Космическая индустрия', ['networks', 'guidance', 'distributed-control'], { relay: 6, navigation: 8, server: 5 }],
  recycling: ['Промышленная переработка', ['machine-tools'], { shaft: 8, lubricant: 8 }],
  thermal: ['Теплотехника', ['chemistry'], { electrolyte: 6, aluminium: 8 }],
  additive: ['Аддитивное производство', ['alloying', 'composites'], { titanium: 6, composite: 8 }],
  precision: ['Прецизионная сборка', ['machine-tools', 'metrology'], { bearings: 8, sensor: 8 }],
  airframes: ['Авиационные конструкции', ['composites'], { composite: 10, airframe: 8 }],
  polymers: ['Полимерная химия', ['chemistry'], { pellets: 12, electrolyte: 6 }],
  'fuel-systems': ['Топливные системы', ['chemistry'], { fuel: 10, lubricant: 6 }],
  miniaturization: ['Миниатюризация', ['precision', 'computing'], { titanium: 8, processor: 6 }],
  fusion: ['Термоядерная энергетика', ['storage', 'alloying'], { powercell: 10, titanium: 8, electrolyte: 10 }],
  'orbital-nav': ['Орбитальная навигация', ['spaceflight'], { satellite: 4, navigation: 8 }],
  'mobile-plants': ['Мобильные заводы', ['networks', 'machine-tools'], { hydraulics: 8, relay: 5 }],
  rail: ['Железнодорожная инфраструктура', ['grid', 'machine-tools'], { steel: 18, gears: 10, transformer: 6 }],
  'orbital-assembly': ['Орбитальная сборка', ['orbital-nav', 'airframes'], { satellite: 6, composite: 10 }],
  automation: ['Роботизация производства', ['computing'], { processor: 6, sensor: 6 }],
  'heavy-haul': ['Тяжёлые перевозки', ['airframes', 'machine-tools'], { hydraulics: 8, airframe: 10 }],
  maintenance: ['Предиктивный ремонт', ['metrology'], { sensor: 8, lubricant: 8 }],
  'high-voltage': ['Высоковольтная сеть', ['grid', 'precision'], { transformer: 10, titanium: 6 }],
  terminals: ['Грузовые терминалы', ['heavy-haul'], { steel: 14, navigation: 6 }],
  stratosphere: ['Стратосферные рейсы', ['guidance', 'heavy-haul'], { navigation: 10, airframe: 8, powercell: 8 }],
} as const satisfies Record<string, readonly [string, readonly string[], Inventory]>;
export type ResearchId = keyof typeof RESEARCH;
export function getResearch(id: ResearchId): Research {
  const [name, requires, inputs] = RESEARCH[id];
  return { name, requires, inputs };
}

export const CARGO_COMPONENTS = { frame: 1, motors: 1, battery: 1, radio: 1 } as const;

export const TRANSPORT = {
  scout: ['Scout-01', 4, 4, 4, 3, 5, 'telemetry', { sensor: 2, battery: 1, airframe: 1 }],
  cargo: ['Cargo-02', 32, 6, 6, 9, 4, '', CARGO_COMPONENTS],
  heavy: ['Heavy-03', 128, 9, 5, 15, 3, 'heavy-haul', { airframe: 8, hydraulics: 6, battery: 6, navigation: 3 }],
  train: ['Грузовой поезд', 1024, 4, 8, 24, 6, 'rail', { steel: 22, shaft: 12, gears: 14, transformer: 6 }],
  stratospheric: ['Стратосферный транспорт', 256, 3, 12, 24, 3, 'stratosphere', { airframe: 16, navigation: 8, powercell: 10 }],
  crawler: ['Карьерный тягач', 60, 12, 3, 12, 6, 'machine-tools', { hydraulics: 4, gears: 6, fuel: 8 }],
  courier: ['Сверхлёгкий курьер', 12, 3, 5, 8, 6, 'guidance', { navigation: 2, battery: 2, composite: 2 }],
  tanker: ['Промышленный танкер', 160, 9, 6, 16, 5, 'fuel-systems', { steel: 8, hydraulics: 5, fuel: 10 }],
  service: ['Ремонтная платформа', 48, 7, 5, 12, 8, 'maintenance', { lubricant: 8, gears: 6, controller: 3 }],
  modular: ['Модульный шаттл', 96, 6, 7, 12, 5, 'terminals', { airframe: 10, navigation: 6, transformer: 4 }],
  orbital: ['Орбитальный челнок', 64, 2, 15, 28, 4, 'orbital-assembly', { satellite: 4, powercell: 8, relay: 8 }],
} as const satisfies Record<string, readonly [string, number, number, number, number, number, string, Inventory]>;
export type TransportId = keyof typeof TRANSPORT;

interface Equipment {
  name: string;
  footprint: number;
  power: number;
  cooling: number;
  speed: number;
  cost: number;
  research: string;
}
const equipment = (name: string, footprint: number, power: number, cooling: number, speed: number, cost: number, research = ''): Equipment =>
  ({ name, footprint, power, cooling, speed, cost, research });
export const EQUIPMENT = {
  standard: equipment('Стандартный модуль', 1, 0, 0, 1, 0),
  furnace: equipment('Доменная печь', 4, 4, 0, 1.6, 75),
  arc: equipment('Дуговая печь', 2, 8, 0, 1.8, 100, 'grid'),
  mill: equipment('Прокатный стан', 3, 4, 0, 1.45, 80),
  lathe: equipment('Токарный станок', 2, 2, 0, 1.25, 55),
  precision: equipment('Прецизионный центр', 1, 5, 0, 1.6, 95, 'precision'),
  additive: equipment('Аддитивный принтер', 2, 7, 0, 1.75, 120, 'additive'),
  press: equipment('Формовочный пресс', 3, 4, 0, 1.45, 80, 'composites'),
  reactor: equipment('Химический реактор', 4, 5, 0, 1.55, 85),
  refinery: equipment('Нефтеперегонная установка', 4, 6, 0, 1.8, 100, 'fuel-systems'),
  extruder: equipment('Экструдер полимеров', 2, 3, 0, 1.4, 65, 'polymers'),
  reclaimer: equipment('Станция переработки', 3, 2, 0, 1.3, 60, 'recycling'),
  lithography: equipment('Литографический комплекс', 4, 8, 0, 1.9, 135, 'computing'),
  assembler: equipment('Роботизированная сборка', 3, 7, 0, 2, 125, 'automation'),
  testbench: equipment('Испытательный стенд', 2, 3, 0, 1.5, 80, 'metrology'),
  avionics: equipment('Станция авионики', 2, 4, 0, 1.55, 95, 'guidance'),
  cleanroom: equipment('Чистая камера', 2, 6, 2, 1.75, 130, 'miniaturization'),
  lab: equipment('Орбитальная сборочная камера', 4, 9, 0, 2, 170, 'orbital-assembly'),
  passive: equipment('Радиатор', 2, -3, 6, 0, 45),
  liquid: equipment('Жидкостное охлаждение', 3, -6, 13, 0, 90, 'thermal'),
  cryogenic: equipment('Криогенная установка', 4, -10, 25, 0, 150, 'fusion'),
  generator: equipment('Промышленный генератор', 3, 12, 0, 0, 110, 'grid'),
  capacitor: equipment('Пиковый накопитель', 2, 8, 0, 0, 95, 'storage'),
  transformer: equipment('Высоковольтный узел', 3, 20, 0, 0, 160, 'high-voltage'),
  terminal: equipment('Экспортный терминал', 2, 2, 0, 1, 80, 'terminals'),
  buffer: equipment('Терминал с накопителем', 3, 3, 0, 1, 100, 'storage'),
  belt: equipment('Скоростная лента', 1, 2, 0, 1.8, 24, 'machine-tools'),
  lift: equipment('Грузовой подъёмник', 2, 3, 0, 2, 45, 'terminals'),
  controller: equipment('Диагностический модуль', 1, 3, 0, 1, 70, 'automation'),
} as const;
export type EquipmentId = keyof typeof EQUIPMENT;

export const PROJECTS = {
  orbit: ['Орбитальная группировка', 'spaceflight', [{ satellite: 8, relay: 6 }, { navigation: 10, server: 6 }, { powercell: 12, composite: 10 }]],
  mobile: ['Мобильный промышленный комплекс', 'mobile-plants', [{ steel: 22, hydraulics: 10 }, { relay: 8, controller: 12 }, { airframe: 14, powercell: 10 }]],
  fusion: ['Термоядерная электростанция', 'fusion', [{ titanium: 18, steel: 24 }, { transformer: 16, powercell: 16 }, { server: 8, lubricant: 9 }]],
  hub: ['Стратегический воздушный хаб', 'stratosphere', [{ airframe: 22, composite: 16 }, { navigation: 14, relay: 12 }, { fuel: 32, battery: 20 }]],
  elevator: ['Космический лифт', 'orbital-assembly', [{ titanium: 25, composite: 30 }, { navigation: 18, satellite: 12 }, { powercell: 26, server: 14 }, { relay: 20, hydraulics: 18 }]],
  rail: ['Континентальная магистраль', 'rail', [{ steel: 35, shaft: 18 }, { transformer: 15, gears: 12 }, { controller: 10, lubricant: 14 }]],
} as const satisfies Record<string, readonly [string, ResearchId, readonly Inventory[]]>;
export type ProjectId = keyof typeof PROJECTS;

export const FIELD_KIND = {
  plains: 'Промышленная периферия', mine: 'Месторождение', power: 'Энергетический узел',
  industrial: 'Промышленный центр', logistic: 'Логистический узел', strategic: 'Стратегический объект', base: 'Столица',
} as const;
export type FieldKind = keyof typeof FIELD_KIND;
export type Sector = { id: number; q: number; r: number; name: string; kind: FieldKind; material?: Material; owner: Faction | null; held: number; rail: boolean };
const deposits = [
  [-3, -1, 'coal'],
  [-3, 1, 'crude'],
  [-2, 0, 'bauxite'],
  [-2, 1, 'lithium'],
  [-1, -2, 'rare'],
  [-4, 2, 'copper'],
  [-3, 3, 'ore'],
] as const satisfies readonly (readonly [number, number, Material])[];

function depositAt(q: number, r: number): Material | undefined {
  if (q === 0 && r === 0) return 'lithium';
  return deposits.find(([x, y]) => y === r && (x === q || -x - y === q))?.[2];
}

/** Give older maps a source of each material without replacing their existing deposits. */
export function ensureContinentDeposits(sectors: Sector[]): boolean {
  const existing = new Set(sectors.flatMap(sector => sector.material ? [sector.material] : []));
  let changed = false;
  for (const [q, r, material] of deposits) {
    if (existing.has(material)) continue;
    for (const sector of sectors.filter(entry => entry.r === r && (entry.q === q || entry.q === -q - r))) {
      if (sector.kind === 'base' || sector.kind === 'strategic' || sector.material) continue;
      sector.kind = 'mine';
      sector.material = material;
      sector.name = `${FIELD_KIND.mine} ${sector.id + 1}`;
      changed = true;
    }
  }
  return changed;
}

export function continent(): Sector[] {
  const sectors: Sector[] = [];
  for (let r = -4; r <= 4; r++) {
    for (let q = Math.max(-4, -r - 4); q <= Math.min(4, -r + 4); q++) {
      const id = sectors.length;
      const core = q === 0 && r === 0;
      const capital = r === 0 && Math.abs(q) === 4;
      const mirror = Math.abs(q + r / 2);
      const pair = (r + 4) * 11 + Math.floor(mirror);
      const target = r === -1 && mirror === 2.5 || r === 2 && mirror === 2;
      const material = depositAt(q, r);
      const kind: FieldKind = capital ? 'base' : target ? 'strategic'
        : material ? 'mine' : pair % 7 === 0 ? 'power' : pair % 5 === 0 ? 'logistic'
          : pair % 3 === 0 ? 'industrial' : 'plains';
      const name = capital ? (q < 0 ? 'Литейная бухта' : 'Порт Реле') : core ? 'Литиевая котловина'
        : kind === 'strategic' ? `Объект ${id + 1}` : `${FIELD_KIND[kind]} ${id + 1}`;
      const owner = capital || (r === 0 && Math.abs(q) === 3) ? q < 0 ? 'foundry' : 'relay' : null;
      sectors.push({ id, q, r, name, kind, material, owner, held: owner ? 1 : 0, rail: r === 0 });
    }
  }
  return sectors;
}
export const neighbors = (a: Sector, b: Sector): number =>
  (Math.abs(a.q - b.q) + Math.abs(a.r - b.r) + Math.abs(a.q + a.r - b.q - b.r)) / 2;
export const capital = (state: CampaignState, faction: Faction): Sector | undefined =>
  state.world?.sectors.find(sector => sector.kind === 'base' && sector.owner === faction);

export function connectedRoute(sectors: readonly Sector[], start: number, end: number): Sector[] | undefined {
  const byId = new Map(sectors.map(sector => [sector.id, sector]));
  if (!byId.has(start) || !byId.has(end)) return undefined;
  const preceding = new Map<number, number | null>([[start, null]]);
  const queue = [start];
  for (const id of queue) {
    if (id === end) {
      const path: Sector[] = [];
      for (let cursor: number | null = end; cursor !== null; cursor = preceding.get(cursor)!) path.push(byId.get(cursor)!);
      return path.reverse();
    }
    const current = byId.get(id)!;
    for (const neighbor of byId.values()) {
      if (!preceding.has(neighbor.id) && neighbors(current, neighbor) === 1) {
        preceding.set(neighbor.id, id);
        queue.push(neighbor.id);
      }
    }
  }
  return undefined;
}

export function railConnected(state: Pick<CampaignState, 'world'>, faction: Faction, start: number, end: number): boolean {
  return !!connectedRoute(state.world?.sectors.filter(sector => sector.rail && (!sector.owner || sector.owner === faction)) ?? [], start, end);
}
