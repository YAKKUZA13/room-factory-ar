import { CONVEYOR_MOVE_SECONDS } from './constants';
import { buildOccupancy, cellKey, neighbor, sortedBuildings } from './grid';
import { conveyorAcceptsFrom, outletOrder, type Occupancy } from './conveyor-topology';
import { acceptsItem } from './recipes';
import type {
  Building,
  FactoryState,
  ItemType,
  SimulationEvent,
} from './types';

const EPSILON = 1e-9;

export interface TransferIntent {
  sourceId: string;
  targetId: string;
  item: ItemType;
  sourceX: number;
  sourceZ: number;
  targetX: number;
  targetZ: number;
  nextSplitSide?: boolean;
}

function targetAccepts(source: Building, target: Building, item: ItemType, occupancy: Occupancy): boolean {
  if (!target.enabled) return false;
  if (!acceptsItem(target, item)) return false;
  if (target.type === 'lift') return true;
  if (target.type === 'processor') {
    // Processors accept from any orthogonal side; source is guaranteed adjacent.
    return true;
  }
  if (target.type === 'conveyor') {
    return conveyorAcceptsFrom(source, target, occupancy);
  }
  return false;
}

/** Valid only while stepping the same draft with a fixed building layout. */
export function transferLayout(state: FactoryState) {
  return {
    sorted: sortedBuildings(state.buildings),
    occupancy: buildOccupancy(state.buildings),
    byId: new Map(state.buildings.map(building => [building.id, building])),
  };
}

/**
 * Two-phase logistics: read the current state, produce intents, resolve conflicts
 * deterministically by source ID, then commit. No item moves more than one edge
 * per fixed step. See SPEC.md §6.3.
 */
export function planTransfers(
  state: FactoryState,
  brownout: boolean,
  unpowered?: ReadonlySet<string>,
  layout?: ReturnType<typeof transferLayout>,
): TransferIntent[] {
  if (brownout) return [];
  const occupancy = layout?.occupancy ?? buildOccupancy(state.buildings);
  const intents: TransferIntent[] = [];
  const claimed = new Set<string>();

  for (const source of layout?.sorted ?? sortedBuildings(state.buildings)) {
    const item = (source.type === 'processor' ? source.output : source.buffer)?.[0];
    if (!source.enabled || !item || unpowered?.has(source.id)) continue;

    if (source.type === 'extractor') {
      // ready immediately when it holds ore
    } else if (source.type === 'conveyor' || source.type === 'lift') {
      if (source.progress + EPSILON < CONVEYOR_MOVE_SECONDS) continue;
    } else if (source.type !== 'processor') {
      continue;
    }

    const level = source.level ?? 0;
    let target: Building | undefined;
    let nextSplitSide: boolean | undefined;
    for (const direction of outletOrder(source, item)) {
      const cell = neighbor(source, direction);
      const candidate = occupancy.get(cellKey(cell.x, cell.z, level));
      if (!candidate || unpowered?.has(candidate.id) || !targetAccepts(source, candidate, item, occupancy)) continue;
      if (claimed.has(candidate.id) && source.conveyorRouting) continue;
      target = candidate;
      if (source.conveyorRouting?.mode === 'split') nextSplitSide = direction === source.rotation;
      break;
    }
    if (!target && source.type === 'lift') {
      const otherLevel = level + (source.liftDirection === 'down' ? -1 : 1);
      target = occupancy.get(cellKey(source.x, source.z, otherLevel));
      if (!target || target.type !== 'lift' || unpowered?.has(target.id) || !targetAccepts(source, target, item, occupancy)) continue;
    }
    if (!target || claimed.has(target.id)) continue;

    claimed.add(target.id);
    intents.push({
      sourceId: source.id,
      targetId: target.id,
      item,
      sourceX: source.x,
      sourceZ: source.z,
      targetX: target.x,
      targetZ: target.z,
      ...(nextSplitSide !== undefined ? { nextSplitSide } : {}),
    });
  }
  return intents;
}

/**
 * Commits previously accepted intents into `state` (which must be a draft copy).
 * Returns diagnostic events for UI effects.
 */
export function commitTransfers(
  state: FactoryState,
  intents: readonly TransferIntent[],
  layout?: ReturnType<typeof transferLayout>,
): SimulationEvent[] {
  if (intents.length === 0) return [];
  const byId = layout?.byId ?? new Map(state.buildings.map((building) => [building.id, building]));
  const events: SimulationEvent[] = [];

  for (const intent of intents) {
    const source = byId.get(intent.sourceId);
    const target = byId.get(intent.targetId);
    if (!source || !target) continue;
    const item = (source.type === 'processor' ? source.output : source.buffer)?.shift();
    if (!item) continue;
    const emptyTarget = target.buffer.length === 0;
    target.buffer.push(item);
    if (source.type === 'conveyor' || source.type === 'lift') source.progress = 0;
    if (intent.nextSplitSide !== undefined) source.nextSplitSide = intent.nextSplitSide;
    if (emptyTarget && (target.type === 'conveyor' || target.type === 'lift')) target.progress = 0;
    events.push({
      type: 'transfer',
      fromId: source.id,
      toId: target.id,
      item,
    });
  }
  return events;
}

/** Verifies the item-conservation invariant used by unit tests and diagnostics. */
export function countOre(state: FactoryState): number {
  return state.buildings.reduce((sum, building) => sum + building.buffer.length + (building.output?.length ?? 0), 0);
}
