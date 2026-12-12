import { factoryId, type CampaignState, type Faction, type Player, type Warehouse } from './model';
import { releaseReservation } from './reservations';

export const PLOTS_PER_PARK = 96;
export const PARKS_PER_SECTOR = 4;
const PLOTS_PER_SECTOR = PLOTS_PER_PARK * PARKS_PER_SECTOR;
const factoryPrefix = factoryId('');

export function isFactorySite(store: Warehouse): boolean {
  return store.id.startsWith(factoryPrefix);
}

export function canWithdrawCargo(store: Warehouse, player: string): boolean {
  return !isFactorySite(store) || store.id === factoryId(player);
}

export function parkIsOpen(state: Pick<CampaignState, 'world'>, store: Warehouse, faction: Faction): boolean {
  return store.park !== undefined && store.faction === faction && state.world?.sectors[store.sector]?.owner === faction;
}

export function ensureParkDepots(state: CampaignState): void {
  const sectors = state.world?.sectors.filter(sector => sector.r === 0 && Math.abs(sector.q) >= 3) ?? [];
  for (const sector of sectors) {
    if (!sector.owner) continue;
    for (let park = 0; park < PARKS_PER_SECTOR; park++) {
      const id = `park-${sector.id}-${park}`;
      const current = state.warehouses.find(store => store.id === id);
      if (!current) {
        state.warehouses.push({ id, label: `${sector.name} · Промпарк ${park + 1}`, faction: sector.owner,
          sector: sector.id, park, capacity: 384, stock: {} });
      } else if (current.faction !== sector.owner) {
        for (const reservation of Object.keys(current.reservations ?? {})) releaseReservation(current, reservation);
        current.faction = sector.owner;
      }
    }
  }
}

export const STARTER_LITHIUM = 10;

export function newFactoryWarehouse(player: Player, location: Pick<Warehouse, 'sector' | 'plot'>, full: boolean): Warehouse {
  return { id: factoryId(player.id), label: `Завод «${player.name}»`, faction: player.faction, ...location,
    capacity: full ? 144 : 36, stock: player.role === 'battery' ? { lithium: STARTER_LITHIUM } : {} };
}

function parkPlot(index: number): number {
  return (index % PARKS_PER_SECTOR) * PLOTS_PER_PARK + Math.floor(index / PARKS_PER_SECTOR);
}

function factorySectors(state: CampaignState, faction: Faction) {
  return state.world?.sectors.filter(sector => sector.owner === faction && sector.r === 0
    && (faction === 'foundry' ? sector.q <= -3 : sector.q >= 3))
    .sort((a, b) => Math.abs(b.q) - Math.abs(a.q)) ?? [];
}

export function availableFactorySites(state: CampaignState, faction: Faction): number {
  const sectors = new Set(factorySectors(state, faction).map(sector => sector.id));
  const plots = new Set(state.warehouses.filter(store => sectors.has(store.sector) && store.plot !== undefined)
    .map(store => `${store.sector}:${store.plot}`));
  return Math.max(0, sectors.size * PLOTS_PER_SECTOR - plots.size);
}

export function nextFactorySite(state: CampaignState, faction: Faction): Pick<Warehouse, 'sector' | 'plot'> | undefined {
  const sectors = factorySectors(state, faction);
  const occupied = new Set(state.warehouses.filter(store => store.plot !== undefined).map(store => `${store.sector}:${store.plot}`));
  // Open one plot in every park before filling its next row of plots.
  for (let index = 0; index < PLOTS_PER_SECTOR; index++) {
    const plot = parkPlot(index);
    for (const { id: sector } of sectors) {
      if (!occupied.has(`${sector}:${plot}`)) return { sector, plot };
    }
  }
  return undefined;
}

export function assignExistingPlots(state: CampaignState): void {
  const factories = state.warehouses.filter(isFactorySite);
  const occupied = new Map<number, Set<number>>();
  for (const store of factories) {
    if (store.plot === undefined) continue;
    const used = occupied.get(store.sector) ?? new Set<number>();
    used.add(store.plot);
    occupied.set(store.sector, used);
  }
  for (const store of factories) {
    if (store.plot !== undefined) continue;
    const used = occupied.get(store.sector) ?? new Set<number>();
    occupied.set(store.sector, used);
    for (let index = 0; index < PLOTS_PER_SECTOR; index++) {
      const plot = parkPlot(index);
      if (used.has(plot)) continue;
      used.add(plot);
      store.plot = plot;
      break;
    }
  }
}
