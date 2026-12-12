import { describe, expect, it } from 'vitest';
import type { Sector, TransportId } from '../../src/campaign/content';
import { flightEndpoints, reverseLoadedLeg, startFlight } from '../../src/campaign/flight';
import type { Drone, Faction, Warehouse } from '../../src/campaign/model';
import { departureBlock, estimateTrip, plannedFlightLeg, routeInRange } from '../../src/campaign/transport';
import { createWorld } from '../../src/campaign/world-model';

const sector = (id: number, q: number, r: number, rail: boolean, owner: Faction | null = null): Sector => ({
  id, q, r, rail, owner, name: String(id), kind: 'plains', held: 0,
});

function network(vehicle: TransportId) {
  const world = createWorld();
  world.sectors = [sector(0, 0, 0, true, 'foundry'), sector(1, 1, 0, false), sector(2, 2, 0, true, 'foundry'),
    sector(3, 0, 1, true), sector(4, 1, 1, true)];
  const home: Warehouse = { id: 'home', label: 'База', sector: 0, faction: 'foundry', capacity: 100, stock: { fuel: 100, ore: 1 } };
  const to: Warehouse = { id: 'destination', label: 'Приёмка', sector: 2, faction: 'foundry', capacity: 100, stock: {} };
  const drone: Drone = { id: 'vehicle', faction: 'foundry', home: home.id, phase: 'idle', until: 0, trips: 0, vehicle, cargo: {}, route: null };
  return { state: { world, warehouses: [home, to] }, home, to, drone };
}

describe('terrain-aware transport', () => {
  it('charges for crossing opposing sectors by air while preserving the flight time', () => {
    const { state, home, to, drone } = network('cargo');
    const safe = estimateTrip(state, drone, home, to);
    expect(safe).toMatchObject({ baseFee: 5, fee: 5, minutes: 18, surcharges: [], inRange: true });
    state.world.sectors[1]!.owner = 'relay';
    const exposed = estimateTrip(state, drone, home, to);
    expect(exposed).toMatchObject({ fee: 9, minutes: 18, inRange: true,
      surcharges: [{ label: 'Воздушная опасность', credits: 4 }] });
    expect(departureBlock(state, drone, home, to, { ore: 1 }, 8, null)).toContain('9 кр.');
  });

  it('prices opposing deployed units in a contested sector before ownership changes', () => {
    const { state, home, to, drone } = network('cargo');
    state.world.front = { sectors: { 1: { units: { foundry: 1, relay: 2 } } }, marches: [] };
    expect(state.world.sectors[1]?.owner).toBeNull();
    expect(estimateTrip(state, drone, home, to).surcharges).toEqual([{ label: 'Воздушная опасность', credits: 4 }]);
    drone.vehicle = 'crawler';
    expect(estimateTrip(state, drone, home, to).surcharges).toEqual([{ label: 'Близость фронта', credits: 4 }]);
  });

  it('charges for ground travel near the frontier and detours around hostile territory', () => {
    const { state, home, to, drone } = network('crawler');
    const safe = estimateTrip(state, drone, home, to);
    expect(safe.surcharges).toEqual([]);
    state.world.sectors[4]!.owner = 'relay';
    const frontier = estimateTrip(state, drone, home, to);
    expect(frontier).toMatchObject({ minutes: safe.minutes, inRange: true,
      surcharges: [{ label: 'Близость фронта', credits: 6 }] });
    state.world.sectors[1]!.owner = 'relay';
    expect(routeInRange(state, drone, home, to)).toBe(false);
    expect(departureBlock(state, drone, home, to, { ore: 1 }, 100, null)).toBe('Наземный путь перекрыт.');
    state.world.sectors[4]!.owner = null;
    const detour = estimateTrip(state, drone, home, to);
    expect(detour.loaded.waypoints).toEqual([3, 4]);
    expect(detour.minutes).toBeGreaterThan(safe.minutes);
    expect(detour.surcharges.map(fee => fee.label)).toContain('Наземный объезд');
  });

  it('uses physically connected rail and charges both for detours and turns', () => {
    const { state, home, to, drone } = network('train');
    const detour = estimateTrip(state, drone, home, to);
    expect(detour).toMatchObject({ baseFee: 10, fee: 16, minutes: 22, loaded: { waypoints: [3, 4] }, inRange: true,
      surcharges: [{ label: 'Обход по путям', credits: 2 }, { label: 'Сложность путей', credits: 4 }] });
    const leg = plannedFlightLeg(state, drone, home, to);
    startFlight(drone, 10, home, leg);
    drone.phase = 'outbound';
    expect(flightEndpoints(drone, 21)).toEqual({ from: home.id, to: to.id, progress: .5, waypoints: [3, 4] });
    state.world.sectors[4]!.rail = false;
    expect(routeInRange(state, drone, home, to)).toBe(false);
    expect(flightEndpoints(drone, 21).waypoints).toEqual([3, 4]);
    state.world.sectors[1]!.rail = true;
    expect(estimateTrip(state, drone, home, to)).toMatchObject({ fee: 10, minutes: 14, inRange: true, surcharges: [] });
  });

  it('turns the loaded leg around at its current position with reversed railway waypoints', () => {
    const { state, home, to, drone } = network('train');
    startFlight(drone, 10, home, plannedFlightLeg(state, drone, home, to));
    drone.phase = 'outbound';
    const before = flightEndpoints(drone, 16);
    expect(reverseLoadedLeg(drone, 16)).toBe(true);
    drone.phase = 'returning';
    const after = flightEndpoints(drone, 16);
    expect(after).toMatchObject({ from: to.id, to: home.id, waypoints: [4, 3] });
    expect(after.progress).toBeCloseTo(1 - before.progress);
    expect(drone.until).toBe(22);
    expect(flightEndpoints(drone, 22).progress).toBe(1);
  });

  it('keeps the legacy simplified campaign fare and travel time', () => {
    const { home, to, drone } = network('cargo');
    expect(estimateTrip({ warehouses: [home, to] }, drone, home, to)).toMatchObject({ fee: 0, minutes: 22, fuel: 0, inRange: true });
  });
});
