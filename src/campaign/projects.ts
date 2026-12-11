import { PROJECTS, type ProjectId } from './content';
import type { CampaignState, Faction, Warehouse } from './model';

export interface ProjectSite {
  sector: number;
  warehouse: string;
}

type ProjectState = Pick<CampaignState, 'world' | 'warehouses'>;

export function projectWarehouse(state: ProjectState, faction: Faction, project: ProjectId): Warehouse | undefined {
  const site = state.world?.projectSites?.[faction][project];
  if (!site || state.world?.sectors[site.sector]?.owner !== faction) return undefined;
  return state.warehouses.find(store => store.id === site.warehouse && store.faction === faction);
}

export function installedProjectModules(state: ProjectState, faction: Faction, project: ProjectId): readonly number[] {
  const legacy = state.world?.projects[faction][project] ?? [];
  if (!state.world?.projectSites?.[faction][project]) return legacy;
  const store = projectWarehouse(state, faction, project);
  return store ? store.projectModules ?? legacy : [];
}

export function hasProject(state: ProjectState, faction: Faction, project: ProjectId): boolean {
  return installedProjectModules(state, faction, project).length === PROJECTS[project][2].length;
}
