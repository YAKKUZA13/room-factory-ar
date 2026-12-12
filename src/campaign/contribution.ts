import type { ProjectId } from './content';
import { CYCLE_MINUTES, type Faction, type Player } from './model';

export interface ContributionTotals {
  produced: number;
  delivered: number;
  orders: number;
  modules: number;
}

export type WorkRecord = { minute:number } & (
  | { kind:'delivery'; units:number; destination:string; vehicle:string; order?:string; paid:number; project?:ProjectId }
  | { kind:'module'; project:ProjectId; module:number }
);

export interface Contribution {
  recent?: WorkRecord[];
  emptyReturns?: number;
  total: ContributionTotals;
  cycles: Record<number, ContributionTotals>;
}

export interface SeasonReport {
  factions: Record<Faction, ContributionTotals>;
  personal: Record<string, ContributionTotals>;
}

export function emptyContribution(): ContributionTotals {
  return { produced: 0, delivered: 0, orders: 0, modules: 0 };
}

export function makeSeasonReport(players: readonly Player[]): SeasonReport {
  const report: SeasonReport = { factions: { foundry: emptyContribution(), relay: emptyContribution() }, personal: {} };
  for (const player of players) {
    const total = player.contribution?.total ?? emptyContribution();
    report.personal[player.id] = { ...total };
    const faction = report.factions[player.faction];
    for (const metric of Object.keys(faction) as (keyof ContributionTotals)[]) faction[metric] += total[metric];
  }
  return report;
}

export function personalSeasonReport(report: SeasonReport | undefined, player: string): SeasonReport | undefined {
  if (!report) return undefined;
  const total = report.personal[player];
  return { factions: report.factions, personal: total ? { [player]: total } : {} };
}

export function recordContribution(player: Player, minute: number, metric: keyof ContributionTotals, amount: number): void {
  if (!amount) return;
  const record = player.contribution ??= { total: emptyContribution(), cycles: {} };
  const cycle = Math.ceil(Math.max(1, minute) / CYCLE_MINUTES);
  (record.cycles[cycle] ??= emptyContribution())[metric] += amount;
  record.total[metric] += amount;
}

// A short, private trail of completed work. Totals remain authoritative
// even after older receipts roll out of this window.
export function recordWork(player:Player, work:WorkRecord):void {
  if (!player.contribution) return;
  const recent = player.contribution.recent ??= [];
  recent.push(work);
  if (recent.length > 12) recent.shift();
}
