import {
  BUILDING_SPECS,
  BUILDING_TYPES,
  FIXED_DT,
  GRID_HEIGHT,
  GRID_WIDTH,
  MAX_BUILDING_ID_LENGTH,
  MAX_FACTORY_ID_LENGTH,
  MAX_BUILDINGS,
  MAX_LEVELS,
} from './constants';
import { conveyorCapacity, isItem, isRawResource, isRecipe, readConveyorRouting, RECIPES } from './recipes';
import { initialProduction } from './production';
import {
  cellKey,
  isDirection,
  isInsideGrid,
  validateCellSize,
} from './grid';
import type {
  Building,
  BuildingType,
  DomainError,
  FactoryState,
  ItemType,
  ProductionProgress,
} from './types';
import { domainError, err, ok, type Result } from './types';

const MAX_CREDITS = 1_000_000_000_000;
const MAX_STARTER_PER_TYPE = 100;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function isIntegerInRange(
  value: unknown,
  min: number,
  max: number,
): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
  );
}

function invalid(message: string, details?: Record<string, unknown>): Result<never> {
  return err(domainError('invalid-state', message, details));
}

function parseProduction(input: unknown, totalSales: number): Result<ProductionProgress> {
  if (input === undefined) return ok(initialProduction());
  if (!isRecord(input) ||
      !isIntegerInRange(input.dronesBuilt, 0, MAX_CREDITS) ||
      !isIntegerInRange(input.dronesSold, 0, Math.min(input.dronesBuilt, totalSales))) {
    return invalid('Некорректные показатели производства дронов.');
  }
  const { dronesBuilt, dronesSold, daily } = input;
  if (daily === null) return ok({ dronesBuilt, dronesSold, daily });
  if (!isRecord(daily) || typeof daily.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(daily.day)) {
    return invalid('Некорректная дата ежедневных заданий.');
  }
  const date = new Date(`${daily.day}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== daily.day) {
    return invalid('Некорректная дата ежедневных заданий.');
  }
  if (!isIntegerInRange(daily.sales, 0, totalSales) ||
      !isIntegerInRange(daily.dronesBuilt, 0, dronesBuilt) ||
      !isIntegerInRange(daily.dronesSold, 0, Math.min(dronesSold, daily.sales))) {
    return invalid('Некорректный прогресс ежедневных заданий.');
  }
  return ok({
    dronesBuilt,
    dronesSold,
    daily: { day: daily.day, sales: daily.sales, dronesBuilt: daily.dronesBuilt, dronesSold: daily.dronesSold },
  });
}

function parseBuilding(
  input: unknown,
  index: number,
): Result<Building, DomainError> {
  if (!isRecord(input)) return invalid(`Здание #${index} не является объектом.`);
  const { id, type, x, z, rotation, progress, buffer, purchaseSource, enabled } = input;

  if (typeof id !== 'string' || id.length === 0 || id.length > MAX_BUILDING_ID_LENGTH) {
    return invalid(`Некорректный ID здания #${index}.`);
  }
  if (!BUILDING_TYPES.includes(type as BuildingType)) {
    return invalid(`Некорректный тип здания #${index}.`, { type });
  }
  if (!isInsideGrid(x as number, z as number)) {
    return invalid(`Координаты здания ${id} вне сетки.`, { x, z });
  }
  if (!isDirection(rotation)) {
    return invalid(`Некорректный поворот здания ${id}.`, { rotation });
  }
  const spec = BUILDING_SPECS[type as BuildingType];
  const level = input.level ?? 0;
  if (!isIntegerInRange(level, 0, MAX_LEVELS - 1)) return invalid(`Некорректный этаж здания ${id}.`);
  if (input.resource !== undefined && (type !== 'extractor' || !isRawResource(input.resource))) return invalid(`Некорректный ресурс здания ${id}.`);
  if (input.recipe !== undefined && (type !== 'processor' || !isRecipe(input.recipe))) return invalid(`Некорректный рецепт здания ${id}.`);
  if (input.liftDirection !== undefined && (type !== 'lift' || !['up', 'down'].includes(String(input.liftDirection)))) return invalid(`Некорректное направление подъёмника ${id}.`);
  const routing = readConveyorRouting(input.conveyorRouting);
  if (input.conveyorRouting !== undefined && (type !== 'conveyor' || !routing)) return invalid(`Некорректная разводка конвейера ${id}.`);
  if (input.nextSplitSide !== undefined && (routing?.mode !== 'split' || typeof input.nextSplitSide !== 'boolean')) return invalid(`Некорректный выход развилки ${id}.`);
  const recipe = RECIPES[isRecipe(input.recipe) ? input.recipe : 'parts'];
  const capacity = type === 'processor' ? recipe.inputs.length : type === 'conveyor' ? conveyorCapacity(routing) : spec.bufferCapacity;
  if (
    !isFiniteNumber(progress) ||
    progress < -1e-9 ||
    progress > (type === 'processor' ? recipe.seconds : spec.cycleSeconds) + FIXED_DT
  ) {
    return invalid(`Некорректный progress здания ${id}.`, { progress });
  }
  if (!Array.isArray(buffer)) {
    return invalid(`Некорректный буфер здания ${id}.`);
  }
  if (buffer.length > capacity) {
    return invalid(`Буфер здания ${id} превышает ёмкость.`, {
      length: buffer.length,
      capacity,
    });
  }
  const normalizedBuffer: ItemType[] = [];
  for (const item of buffer) {
    if (!isItem(item) || (type === 'processor' && !recipe.inputs.includes(item))) {
      return invalid(`Неизвестный предмет в буфере здания ${id}.`, { item });
    }
    normalizedBuffer.push(item);
  }
  if (type === 'processor' && recipe.inputs.some(item => normalizedBuffer.filter(x => x === item).length > recipe.inputs.filter(x => x === item).length)) return invalid(`Буфер не соответствует рецепту ${id}.`);
  const output = input.output ?? [];
  if (!Array.isArray(output) || output.length > 1 || output.some(item => !isItem(item) || type !== 'processor' || item !== recipe.output)) return invalid(`Некорректный выходной буфер ${id}.`);
  if (purchaseSource !== 'starter' && purchaseSource !== 'credits') {
    return invalid(`Некорректный источник покупки здания ${id}.`, { purchaseSource });
  }
  if (typeof enabled !== 'boolean') {
    return invalid(`Некорректный флаг enabled здания ${id}.`);
  }

  return ok({
    id,
    type: type as BuildingType,
    x: x as number,
    z: z as number,
    rotation,
    level,
    ...(type === 'extractor' ? { resource: isRawResource(input.resource) ? input.resource : 'ore' } : {}),
    ...(type === 'processor' ? { recipe: (input.recipe ?? 'parts') as Building['recipe'], output: output as ItemType[] } : {}),
    ...(type === 'lift' ? { liftDirection: (input.liftDirection ?? 'up') as 'up' | 'down' } : {}),
    ...(routing && routing.mode !== 'straight' ? { conveyorRouting: routing } : {}),
    ...(typeof input.nextSplitSide === 'boolean' ? { nextSplitSide: input.nextSplitSide } : {}),
    progress: Math.max(0, progress),
    buffer: normalizedBuffer,
    purchaseSource,
    enabled,
  });
}

/**
 * Runtime validation for FactoryState. Returns a freshly constructed state so
 * unknown properties from imported JSON never leak into the game model.
 */
export function validateFactoryState(input: unknown): Result<FactoryState, DomainError> {
  if (!isRecord(input)) return invalid('Сохранение не является объектом.');

  if (input.schemaVersion !== 1) {
    return err(
      domainError('unsupported-save-version', 'Неподдерживаемая версия сохранения.', {
        schemaVersion: input.schemaVersion,
      }),
    );
  }
  if (
    typeof input.factoryId !== 'string' ||
    input.factoryId.length === 0 ||
    input.factoryId.length > MAX_FACTORY_ID_LENGTH
  ) {
    return invalid('Некорректный factoryId.');
  }
  if (input.width !== GRID_WIDTH || input.height !== GRID_HEIGHT) {
    return invalid('Ожидается сетка 10×10.', {
      width: input.width,
      height: input.height,
    });
  }
  if (!validateCellSize(input.cellSizeMeters)) {
    return invalid('Некорректный физический размер клетки.', {
      cellSizeMeters: input.cellSizeMeters,
    });
  }
  if (!isIntegerInRange(input.credits, 0, MAX_CREDITS)) {
    return invalid('Кредиты должны быть целым неотрицательным числом.', {
      credits: input.credits,
    });
  }
  if (!isIntegerInRange(input.totalPartsSold, 0, MAX_CREDITS)) {
    return invalid('Некорректный счётчик проданных деталей.');
  }
  const production = parseProduction(input.production, input.totalPartsSold);
  if (!production.ok) return production;
  if (!isFiniteNumber(input.simulationTimeSeconds) || input.simulationTimeSeconds < 0) {
    return invalid('Некорректное время симуляции.');
  }
  if (typeof input.isPaused !== 'boolean') {
    return invalid('Некорректный флаг паузы.');
  }
  if (!isIntegerInRange(input.nextBuildingOrdinal, 1, MAX_CREDITS)) {
    return invalid('Некорректный nextBuildingOrdinal.');
  }
  if (!isRecord(input.starterInventory)) {
    return invalid('Некорректный стартовый комплект.');
  }
  if (!Array.isArray(input.buildings)) {
    return invalid('Список зданий должен быть массивом.');
  }
  if (input.buildings.length > MAX_BUILDINGS) {
    return invalid('Слишком много зданий.');
  }

  const starterInventory = {} as Record<BuildingType, number>;
  for (const type of BUILDING_TYPES) {
    const value = input.starterInventory[type] ?? (type === 'lift' ? 0 : undefined);
    if (!isIntegerInRange(value, 0, MAX_STARTER_PER_TYPE)) {
      return invalid(`Некорректный стартовый запас для ${type}.`, { value });
    }
    starterInventory[type] = value;
  }

  const buildings: Building[] = [];
  const ids = new Set<string>();
  const cells = new Set<string>();
  for (let i = 0; i < input.buildings.length; i += 1) {
    const parsed = parseBuilding(input.buildings[i], i);
    if (!parsed.ok) return parsed;
    const building = parsed.value;
    if (ids.has(building.id)) {
      return invalid(`Дублирующийся ID здания: ${building.id}.`);
    }
    ids.add(building.id);
    const key = cellKey(building.x, building.z, building.level ?? 0);
    if (cells.has(key)) {
      return invalid(`Две постройки в одной клетке: ${key}.`);
    }
    cells.add(key);
    buildings.push(building);
  }

  return ok({
    schemaVersion: 1,
    factoryId: input.factoryId,
    width: GRID_WIDTH,
    height: GRID_HEIGHT,
    cellSizeMeters: input.cellSizeMeters,
    credits: input.credits,
    totalPartsSold: input.totalPartsSold,
    production: production.value,
    buildings,
    starterInventory,
    simulationTimeSeconds: input.simulationTimeSeconds,
    isPaused: input.isPaused,
    nextBuildingOrdinal: input.nextBuildingOrdinal,
  });
}

export function serializeFactory(state: FactoryState, pretty = false): string {
  return JSON.stringify(state, null, pretty ? 2 : undefined);
}

export function deserializeFactory(json: string): Result<FactoryState, DomainError> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return err(domainError('corrupt-save', 'JSON сохранения повреждён.'));
  }
  return validateFactoryState(parsed);
}
