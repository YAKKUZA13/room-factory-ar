import { isGood, type CampaignView, type Inventory } from './model';
import { canWithdrawCargo } from './factory-sites';

export interface Draft {
  from: string | null; to: string | null; cargo: Inventory; backhaul: Inventory;
  repeat: boolean; threshold: string; contract: string;
}

export type RouteEdit = { stage: 'from' | 'to' | 'cargo'; drone: string; draft: Draft };
const key = 'room-factory:route-edit:v1';

function scope(view: CampaignView, network: boolean) {
  return JSON.stringify([network, view.world?.season, view.startedAt, view.player.faction, view.player.id]);
}

export function saveRouteEdit(view: CampaignView, network: boolean, edit?: RouteEdit) {
  try {
    if (edit) sessionStorage.setItem(key,JSON.stringify({ scope:scope(view,network), edit }));
    else sessionStorage.removeItem(key);
  } catch { /* Storage is optional. The active form still works. */ }
}

function validItems(items: Inventory) {
  return items && typeof items === 'object' && !Array.isArray(items) &&
    Object.entries(items).every(([id,n]) => isGood(id) && Number.isSafeInteger(n) && n > 0);
}

export function clearOldRoute(view: CampaignView, network: boolean) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    if (!saved) return;
    const [remote, season, , side, owner] = JSON.parse(saved.scope);
    if (network === remote && owner === view.player.id && (season < (view.world?.season ?? 0)
      || season === view.world?.season && (view.ended || side !== view.player.faction))) sessionStorage.removeItem(key);
  } catch { /* An unreadable draft is never restored. */ }
}

export function readRouteEdit(view: CampaignView, network: boolean): RouteEdit | undefined {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    if (saved?.scope !== scope(view,network) || view.ended || view.startedAt === null) return;
    const {stage,drone,draft}: RouteEdit = saved.edit;
    if (!['from','to','cargo'].includes(stage) || !view.drones.some(d => d.id === drone && d.faction === view.player.faction)) return;
    const source = view.warehouses.find(store => store.id === draft.from && store.faction === view.player.faction);
    const target = view.warehouses.find(store => store.id === draft.to && store.faction === view.player.faction);
    if (draft.from !== null && (!source || !canWithdrawCargo(source,view.player.id))
      || draft.to !== null && (!target || target === source)
      || stage !== 'from' && !source || stage === 'cargo' && !target
      || !validItems(draft.cargo) || !validItems(draft.backhaul)
      || Object.keys(draft.backhaul).length && (!target || !canWithdrawCargo(target,view.player.id))
      || typeof draft.repeat !== 'boolean' || typeof draft.threshold !== 'string' || !/^\d{0,4}$/.test(draft.threshold)
      || draft.contract !== '' && !view.contracts.some(c => c.id === draft.contract && c.faction === view.player.faction)) return;
    return {stage,drone,draft};
  } catch { return; }
}
