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
    const index = stops.findIndex((stop, i) => i > 0 && stop.minute >= minute);
    const to = index > 0 ? stops[index]! : stops.at(-1)!;
    const from = index > 0 ? stops[index - 1]! : to;
    const progress = to.minute === from.minute ? 1 : Math.max(0, Math.min(1, (minute - from.minute) / (to.minute - from.minute)));
    return { from: from.warehouse, to: to.warehouse, progress, ...(index > 0 && to.waypoints ? { waypoints: to.waypoints } : {}) };
  }
  const location = drone.phase === 'outbound' || drone.phase === 'blocked' ? drone.route?.to : drone.inboundTo;
  const warehouse = location ?? drone.home;
  return { from: warehouse, to: warehouse, progress: 1 };
}
