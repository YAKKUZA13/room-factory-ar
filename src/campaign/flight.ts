import type { Drone, Warehouse } from './model';

export interface FlightStop {
  warehouse: string;
  minute: number;
  waypoints?: number[];
}

export type FlightLeg = [stop: Warehouse, duration: number, waypoints?: readonly number[]];

export function startFlight(drone: Drone, minute: number, from: Warehouse, ...legs: FlightLeg[]): void {
  drone.flight = [{ warehouse: from.id, minute }];
  for (const [stop, duration, waypoints] of legs) {
    if (duration <= 0) continue;
    minute += duration;
    drone.flight.push({ warehouse: stop.id, minute, ...(waypoints?.length ? { waypoints: [...waypoints] } : {}) });
  }
  drone.until = minute;
}

export function flightEndpoints(drone: Drone, minute: number): { from: string; to: string; progress: number; waypoints?: readonly number[] } {
  const stops = drone.flight;
  if (stops?.length && ['pickup', 'outbound', 'returning', 'repositioning', 'blocked', 'return-blocked'].includes(drone.phase)) {
    // Interpolation may reach the next tick before its snapshot. Only the server
    // can move a vehicle from the empty leg to the loaded leg or clear a block.
    if (drone.phase === 'blocked' || drone.phase === 'return-blocked') {
      const dock = stops.at(-1)!.warehouse;
      return { from:dock, to:dock, progress:1 };
    }
    const index = drone.phase === 'pickup' && stops.length > 1 ? 1
      : drone.phase === 'outbound' && stops.length === 3 && (drone.vehicle || stops[1]!.minute <= minute) ? 2
      : stops.findIndex((stop, i) => i > 0 && stop.minute >= minute);
    const to = index > 0 ? stops[index]! : stops.at(-1)!;
    const from = index > 0 ? stops[index - 1]! : to;
    const progress = to.minute === from.minute ? 1 : Math.max(0, Math.min(1, (minute - from.minute) / (to.minute - from.minute)));
    return { from: from.warehouse, to: to.warehouse, progress, ...(index > 0 && to.waypoints ? { waypoints: to.waypoints } : {}) };
  }
  const location = drone.phase === 'outbound' || drone.phase === 'blocked' ? drone.route?.to : drone.inboundTo;
  const warehouse = location ?? drone.home;
  return { from: warehouse, to: warehouse, progress: 1 };
}

// Reverse the loaded segment at the current position. The synthetic start of the
// reverse leg keeps interpolation continuous, including railway waypoints.
export function reverseLoadedLeg(drone: Drone, minute: number): boolean {
  const end = drone.flight?.at(-1);
  const start = drone.flight?.at(-2);
  if (!start || !end || minute < start.minute || minute >= end.minute) return false;
  if (minute === start.minute) {
    drone.flight = [{ warehouse: start.warehouse, minute }];
    drone.until = minute + 1;
    return true;
  }
  const until = minute + (minute - start.minute);
  drone.flight = [{ warehouse: end.warehouse, minute: until - (end.minute - start.minute) },
    { warehouse: start.warehouse, minute: until, ...(end.waypoints ? { waypoints: [...end.waypoints].reverse() } : {}) }];
  drone.until = until;
  return true;
}
