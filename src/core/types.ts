import type { IndustrialItem, IndustrialRecipeId } from './industry-catalog';

/**
 * Core domain types. This module must stay free of Three.js / DOM / XR imports.
 * See SPEC.md §5.1 and §5.2.
 */

export type BuildingType = 'generator' | 'extractor' | 'conveyor' | 'processor' | 'lift';

/** 0 = +Z, 1 = +X, 2 = -Z, 3 = -X. */
export type Direction = 0 | 1 | 2 | 3;

export const RAW_RESOURCES = ['ore', 'copper', 'resin', 'sand', 'lithium'] as const;
export type RawResource = (typeof RAW_RESOURCES)[number];
export type ItemType =
  | RawResource | 'plate' | 'wire' | 'alloy' | 'module'
  | 'pellets' | 'plastic' | 'copper-foil' | 'insulated-wire' | 'silicon' | 'chip' | 'board' | 'programmable-board' | 'controller'
  | 'frame' | 'motors' | 'rotors' | 'cell' | 'battery' | 'airframe' | 'avionics' | 'drone' | IndustrialItem;
export type RecipeId =
  | Exclude<ItemType, RawResource | IndustrialItem> | IndustrialRecipeId | 'parts' | 'export' | 'ship-drone';

export type ConveyorSide = 'left' | 'right';
export type ConveyorRouting =
  | { mode: 'straight' | 'buffer' }
  | { mode: 'split' | 'priority'; side: ConveyorSide }
  | { mode: 'filter'; side: ConveyorSide; item: ItemType };

export interface DailyProduction {
  day: string;
  sales: number;
  dronesBuilt: number;
  dronesSold: number;
}

export interface ProductionProgress {
  dronesBuilt: number;
  dronesSold: number;
  daily: DailyProduction | null;
}

export type BuildingId = string;

export interface GridPoint {
  x: number;
  z: number;
}

export interface Building {
  id: BuildingId;
  type: BuildingType;
  /** Integer grid coordinate, 0..9. */
  x: number;
  /** Integer grid coordinate, 0..9. */
  z: number;
  rotation: Direction;
  /** Absent in older saves; the ground floor is level 0. */
  level?: number;
  resource?: RawResource;
  recipe?: RecipeId;
  output?: ItemType[];
  liftDirection?: 'up' | 'down';
  conveyorRouting?: ConveyorRouting;
  nextSplitSide?: boolean;
  /** Seconds accumulated in the current production operation. */
  progress: number;
  /** Capacity is enforced per building type and recipe. */
  buffer: ItemType[];
  purchaseSource: 'starter' | 'credits';
  enabled: boolean;
}

export interface FactoryState {
  schemaVersion: 1;
  factoryId: string;
  width: 10;
  height: 10;
  /** Physical size of one grid cell in metres. 0.05..0.10 (UI scale 0.5..1.0). */
  cellSizeMeters: number;
  credits: number;
  totalPartsSold: number;
  production: ProductionProgress;
  buildings: Building[];
  starterInventory: Record<BuildingType, number>;
  simulationTimeSeconds: number;
  isPaused: boolean;
  nextBuildingOrdinal: number;
}

export type DomainErrorCode =
  | 'invalid-command'
  | 'invalid-building-type'
  | 'invalid-coordinate'
  | 'invalid-rotation'
  | 'out-of-bounds'
  | 'occupied'
  | 'insufficient-credits'
  | 'building-not-found'
  | 'size-limit'
  | 'invalid-state'
  | 'corrupt-save'
  | 'unsupported-save-version'
  | 'storage-unavailable'
  | 'invalid-import'
  | 'slam-not-tracking'
  | 'marker-mismatch'
  | 'marker-not-stable'
  | 'no-factory-pose'
  | 'internal-error';

export interface DomainError {
  code: DomainErrorCode;
  /** Human readable Russian fallback. UI should prefer `ui/strings.ts` by code. */
  message: string;
  details?: Record<string, unknown>;
}

export type Result<T, E = DomainError> =
  | { ok: true; value: T }
  | { ok: false; error: E };

export function ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

export function err<T = never>(error: DomainError): Result<T, DomainError> {
  return { ok: false, error };
}

export function domainError(
  code: DomainErrorCode,
  message: string,
  details?: Record<string, unknown>,
): DomainError {
  return details === undefined ? { code, message } : { code, message, details };
}

export type EditTool = { mode: 'inspect' } | { mode: 'delete' }
    | { mode: 'place'; buildingType: BuildingType; rotation: Direction }
    | { mode: 'move'; id: string; buildingType: BuildingType; rotation: Direction };

export interface PlaceCommand {
  type: 'place';
  buildingType: BuildingType;
  x: number;
  z: number;
  rotation: Direction;
  level?: number;
  resource?: RawResource;
  recipe?: RecipeId;
  liftDirection?: 'up' | 'down';
  conveyorRouting?: ConveyorRouting;
}

export type FactoryCommand =
  | PlaceCommand
  | { type: 'move'; id: BuildingId; x: number; z: number; level?: number; rotation?: Direction }
  | { type: 'rotate'; id: BuildingId; clockwise: boolean }
  | { type: 'remove'; id: BuildingId }
  | { type: 'toggle'; id: BuildingId; enabled: boolean }
  | { type: 'configure'; id: BuildingId; resource?: RawResource; recipe?: RecipeId; liftDirection?: 'up' | 'down'; conveyorRouting?: ConveyorRouting }
  | { type: 'pause'; paused: boolean }
  | { type: 'reset-factory' };

export type Unsubscribe = () => void;

export interface FactoryEngine {
  readonly state: Readonly<FactoryState>;
  dispatch(command: FactoryCommand): Result<void, DomainError>;
  step(dtSeconds: number, day?: string): void;
  subscribe(listener: (state: Readonly<FactoryState>) => void): Unsubscribe;
}

export type SimulationEvent =
  | { type: 'ore-produced'; buildingId: BuildingId; at: number }
  | {
      type: 'part-sold';
      buildingId: BuildingId;
      credits: number;
      totalPartsSold: number;
      at: number;
    }
  | { type: 'transfer'; fromId: BuildingId; toId: BuildingId; item: ItemType };

export interface EnergyStats {
  supply: number;
  demand: number;
  brownout: boolean;
  generators: number;
  activeExtractors: number;
  activeProcessors: number;
}
