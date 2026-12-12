import { buildOccupancy, cellKey, forwardCell } from './grid';
import { conveyorAcceptsFrom } from './conveyor-topology';
import type { Building, FactoryState, RecipeId } from './types';

export interface LineTrace {
  source: Building;
  tail: Building;
  belts: number;
  next?: Building;
  station?: Building;
}

/** Follow actual belt inputs, including bends. Prefer a finished line over a longer dead end. */
export function traceFirstLine(state: Readonly<FactoryState>, recipe: RecipeId, ports?: ReadonlySet<string>): LineTrace | undefined {
  const occupancy = buildOccupancy(state.buildings);
  let best: LineTrace | undefined;
  for (const source of state.buildings) {
    if (source.type !== 'extractor' || !source.enabled || (source.resource ?? 'ore') !== 'ore') continue;
    const visited = new Set([source.id]);
    const line: LineTrace = { source, tail: source, belts: 0 };
    while (true) {
      const point = forwardCell(line.tail);
      const next = occupancy.get(cellKey(point.x, point.z, line.tail.level ?? 0));
      line.next = next;
      if (!next?.enabled || visited.has(next.id)) break;
      if (next.type === 'processor' && line.belts && (next.recipe ?? 'parts') === recipe) {
        line.station = next;
        if (!ports || ports.has(next.id)) return line;
        break;
      }
      if (next.type !== 'conveyor' || !conveyorAcceptsFrom(line.tail, next, occupancy)) break;
      visited.add(next.id);
      line.belts++;
      line.tail = next;
    }
    if (!best || line.station || (!best.station && line.belts > best.belts)) best = line;
  }
  return best;
}

/** Current first-line objective, derived from the factory rather than placement order. */
export function firstLineStep(state: Readonly<FactoryState>, placed: boolean, recipe: RecipeId = 'parts', ports?: ReadonlySet<string>): number {
  if (recipe === 'parts' && state.totalPartsSold > 0) return 5;
  if (!placed) return 0;
  if (!state.buildings.some(b => b.type === 'generator' && b.enabled)) return 1;
  const line = traceFirstLine(state, recipe, ports);
  if (!line) return 2;
  return line.station && (!ports || ports.has(line.station.id)) ? 4 : 3;
}
