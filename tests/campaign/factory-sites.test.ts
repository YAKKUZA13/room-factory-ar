import { describe, expect, it } from 'vitest';
import { campaignView, createCampaign, joinCampaign, warehouse } from '../../src/campaign/engine';
import { assignExistingPlots, nextFactorySite, PLOTS_PER_PARK } from '../../src/campaign/factory-sites';
import { factoryId, FACTIONS } from '../../src/campaign/model';

describe('factory location', () => {
  it('places four players per faction in different plots across two sectors and publishes only rival counts', () => {
    const state = createCampaign();
    for (const faction of FACTIONS) {
      const members = Array.from({ length: 4 }, (_, index) => joinCampaign(state, `${faction}-${index}`, `${faction} ${index}`, faction, 'airframe'));
      const sites = members.map(player => warehouse(state, factoryId(player.id)));
      expect(sites.map(site => site.plot)).toEqual([0, 0, PLOTS_PER_PARK, PLOTS_PER_PARK]);
      expect(new Set(sites.map(site => site.sector)).size).toBe(2);
      expect(sites.every(site => state.world!.sectors[site.sector]?.owner === faction)).toBe(true);
    }
    const view = campaignView(state, state.players[0]!, 60_000);
    expect(view.warehouses.filter(store => store.id.startsWith('factory-'))).toHaveLength(4);
    expect(view.warehouses.every(store => store.faction === 'foundry')).toBe(true);
    expect(Object.values(view.rivalFactories)).toEqual([2, 2]);
  });

  it('fits 700 factories per side into distinct plots without expanding the strategic map', () => {
    const state = createCampaign();
    const plots = new Set<string>();
    for (const faction of FACTIONS) {
      const parks = new Map<string, number>();
      for (let index = 0; index < 700; index++) {
        const { sector, plot } = nextFactorySite(state, faction)!;
        const point = `${sector}:${plot}`;
        expect(plots.has(point)).toBe(false);
        plots.add(point);
        const park = `${sector}:${Math.floor(plot! / PLOTS_PER_PARK)}`;
        parks.set(park, (parks.get(park) ?? 0) + 1);
        state.warehouses.push({ id: factoryId(`${faction}-${index}`), label: point, faction, sector, plot, capacity: 144, stock: {} });
      }
      expect(parks.size).toBe(8);
      expect([...parks.values()].every(count => count === 87 || count === 88)).toBe(true);
    }
    expect(plots.size).toBe(1400);
    expect(state.world?.sectors).toHaveLength(61);
  });

  it('assigns plots to old warehouses in place without moving stock or existing locations', () => {
    const state = createCampaign();
    const first = joinCampaign(state, 'first', 'Первый завод', 'foundry', 'airframe');
    const old = joinCampaign(state, 'old', 'Старый завод', 'foundry', 'battery');
    const existing = warehouse(state, factoryId(first.id));
    const saved = warehouse(state, factoryId(old.id));
    saved.sector = existing.sector;
    delete saved.plot;
    assignExistingPlots(state);
    assignExistingPlots(state);
    expect(existing.plot).toBe(0);
    expect(saved).toMatchObject({ sector: existing.sector, plot: PLOTS_PER_PARK, stock: { lithium: 10 } });
  });
});
