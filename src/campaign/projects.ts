import { PROJECTS, type ProjectId } from './content';
import type { CampaignState, CampaignView, Good, Faction, Warehouse } from './model';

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

// An assigned shipment can also be part of an open order. Subtract the
// commitment only once, and never treat stock in transit as ready to install.
export function projectSupply(view: CampaignView, site:Warehouse, good:Good, required:number) {
  const available = site.stock[good] ?? 0;
  const orders = view.contracts.filter(c=>c.faction===view.player.faction && c.to===site.id && c.good===good
    && c.deadline>view.minute && c.accepted<c.quantity);
  const ordered = orders.reduce((n,c)=>n+c.quantity-c.accepted,0);
  let loaded = 0, reserved = 0;
  const assigned = new Map<string,number>();
  for (const d of view.drones) {
    if (d.faction !== view.player.faction) continue;
    const inbound = d.inboundTo===site.id && (d.phase==='returning' || d.phase==='return-blocked');
    const outbound = d.route?.to===site.id && (d.phase==='outbound' || d.phase==='blocked');
    const pickup = d.route?.to===site.id && (d.phase==='pickup' || d.phase==='idle');
    if (!inbound && !outbound && !pickup) continue;
    const amount = pickup ? view.warehouses.find(w=>w.id===d.route?.from)?.reservations?.[d.id]?.[good] ?? 0 : d.cargo[good] ?? 0;
    if (pickup) reserved += amount;
    else loaded += amount;
    const contract = !inbound && d.route?.contract;
    if (contract) assigned.set(contract,(assigned.get(contract) ?? 0)+amount);
  }
  const overlap = orders.reduce((sum,c)=>sum+Math.min(c.quantity-c.accepted,assigned.get(c.id) ?? 0),0);
  const missing = Math.max(0,required-available-loaded-reserved-ordered+overlap);
  return {available,loaded,reserved,ordered,orders,missing};
}
