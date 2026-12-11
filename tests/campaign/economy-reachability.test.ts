import { describe, expect, it } from 'vitest';
import { continent, ensureContinentDeposits, MATERIALS, PROJECTS, RESEARCH, STARTING_RESEARCH } from '../../src/campaign/content';
import { RECIPES } from '../../src/core/recipes';
import { RAW_RESOURCES, type ItemType } from '../../src/core/types';

describe('campaign resource access', () => {
  it('has mirrored renewable deposits and a path from raw materials to the entire technology and project catalog', () => {
    const sectors = continent();
    const mines = sectors.filter(sector => sector.kind === 'mine');
    for (const mine of mines) {
      expect(sectors.find(sector => sector.q === -mine.q - mine.r && sector.r === mine.r))
        .toMatchObject({ kind: 'mine', material: mine.material });
    }

    const materials = new Set<ItemType>(RAW_RESOURCES.filter(item => item !== 'lithium'));
    for (const mine of mines) if (mine.material) materials.add(mine.material);
    const technologies = new Set<string>(STARTING_RESEARCH);
    let previousSize = -1;
    while (previousSize !== materials.size + technologies.size) {
      previousSize = materials.size + technologies.size;
      for (const recipe of Object.values(RECIPES)) {
        if (recipe.output && (!recipe.research || technologies.has(recipe.research))
          && recipe.inputs.every(item => materials.has(item))) materials.add(recipe.output);
      }
      for (const [id, [, prerequisites, samples]] of Object.entries(RESEARCH)) {
        if (prerequisites.every(technology => technologies.has(technology)) && Object.keys(samples).every(item => materials.has(item as ItemType))) {
          technologies.add(id);
        }
      }
    }
    expect(MATERIALS.filter(item => !materials.has(item))).toEqual([]);
    expect(Object.keys(RESEARCH).filter(technology => !technologies.has(technology))).toEqual([]);
    for (const [, technology, modules] of Object.values(PROJECTS)) {
      expect(technologies.has(technology)).toBe(true);
      expect(modules.flatMap(bill => Object.keys(bill)).every(item => materials.has(item as ItemType))).toBe(true);
    }
  });

  it('adds missing deposits to old maps without resetting sector ownership or railways', () => {
    const sectors = continent();
    const oil = sectors.filter(sector => sector.material === 'crude');
    for (const sector of oil) {
      delete sector.material;
      sector.kind = 'industrial';
      sector.owner = 'relay';
      sector.rail = true;
      sector.held = 4;
    }
    const otherSites = structuredClone(sectors.filter(sector => !oil.includes(sector)));
    expect(ensureContinentDeposits(sectors)).toBe(true);
    expect(oil).toHaveLength(2);
    oil.forEach(sector => expect(sector).toMatchObject({ kind: 'mine', material: 'crude', owner: 'relay', rail: true, held: 4 }));
    expect(sectors.filter(sector => !oil.includes(sector))).toEqual(otherSites);
    expect(ensureContinentDeposits(sectors)).toBe(false);
  });
});
