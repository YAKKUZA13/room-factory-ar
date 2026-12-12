import { CONVEYOR_MOVE_SECONDS } from '../core/constants';
import { conveyorAcceptsFrom, outletOrder, sideOutput } from '../core/conveyor-topology';
import { buildOccupancy, cellKey, neighbor } from '../core/grid';
import { planTransfers } from '../core/logistics';
import { hasIngredients, recipeOf } from '../core/recipes';
import type { Building, FactoryState } from '../core/types';
import type { MachineSetup } from './world-model';

export const signals = {
  wrong: ['≠','Неверный ингредиент','#b23a21'],
  full: ['▤','Склад заполнен','#99431e'],
  jam: ['▶▏','Выход занят','#a5450d'],
  power: ['ϟ','Нет питания','#873426'],
  repair: ['✚','Нужен ремонт','#ab2529'],
  off: ['×','Модуль выключен','#3c4950'],
  idle: ['Ⅱ','Завод остановлен','#435558'],
  hot: ['°↑','Перегрев · снижена скорость','#b33d15'],
  empty: ['∅','Ожидает сырьё','#265977'],
} as const;
export type Signal = keyof typeof signals;

export function lineSignals(state: Readonly<FactoryState>, machinery: Readonly<Record<string, MachineSetup>>,
  shed: ReadonlySet<string>, brownout: boolean, ports: readonly string[], full: boolean, stopped: boolean) {
  const result = new Map<string,Signal>();
  const occupancy = buildOccupancy(state.buildings);
  const leaving = new Set(planTransfers(state, brownout, shed).map(t => t.sourceId));
  function status(b: Building): Signal | undefined {
    const setup = machinery[b.id];
    if (!b.enabled) return 'off';
    if (stopped || state.isPaused) return 'idle';
    if (brownout || shed.has(b.id)) return 'power';
    if ((setup?.wear ?? 0) >= 100) return 'repair';
    const item = (b.type === 'processor' ? b.output : b.buffer)?.[0];
    const belt = b.type === 'lift' || b.type === 'conveyor';
    if (item && (!belt || b.progress >= CONVEYOR_MOVE_SECONDS) && !leaving.has(b.id)) {
      if (ports.includes(b.id)) return full ? 'full' : undefined;
      const incompatible = outletOrder(b,item).every(direction => {
        const { x,z } = neighbor(b,direction);
        const next = occupancy.get(cellKey(x,z,b.level));
        return next?.type === 'processor' && !recipeOf(next).inputs.includes(item);
      });
      return incompatible ? 'wrong' : 'jam';
    }
    if (b.type === 'processor') {
      if (b.buffer.some(input => !recipeOf(b).inputs.includes(input))) return 'wrong';
      if (!hasIngredients(b)) return 'empty';
    }
    if ((setup?.heat ?? 0) >= 75) return 'hot';
  }
  for (const b of state.buildings) {
    const signal = status(b);
    if (signal) result.set(b.id,signal);
  }
  return result;
}

// Follow physical links in both directions. Keep empty belts and branches in the
// highlight even when the next transfer is blocked or the line is paused.
export function connectedLine(buildings: Building[], selected: string) {
  const occupancy = buildOccupancy(buildings);
  const edges = new Map<string,Set<string>>();
  function connect(a: Building, b: Building) {
    for (const [source, target] of [[a,b],[b,a]] as const) {
      const links = edges.get(source.id) ?? new Set<string>();
      links.add(target.id);
      edges.set(source.id,links);
    }
  }
  for (const source of buildings) {
    if (source.type === 'generator') continue;
    for (const direction of [source.rotation,sideOutput(source)]) {
      if (direction === undefined) continue;
      const {x,z} = neighbor(source,direction);
      const target = occupancy.get(cellKey(x,z,source.level));
      if (target && (target.type === 'processor' || target.type === 'lift'
        || target.type === 'conveyor' && conveyorAcceptsFrom(source,target,occupancy))) connect(source,target);
    }
    if (source.type === 'lift') {
      const next = occupancy.get(cellKey(source.x,source.z,(source.level ?? 0)+(source.liftDirection === 'down' ? -1 : 1)));
      if (next?.type === 'lift') connect(source,next);
    }
  }
  const found = new Set([selected]);
  for (const id of found) for (const other of edges.get(id) ?? []) found.add(other);
  return found;
}
