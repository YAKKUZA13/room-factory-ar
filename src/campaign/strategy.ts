import { PROJECTS, type Sector } from './content';
import { CYCLE_MINUTES, FACTIONS, type CampaignState, type Faction } from './model';
import { hasProject, installedProjectModules } from './projects';

export const REQUIRED_GOALS = 3;
export const HOLD_CYCLES = 2;
export const TERRITORY_INCOME = 32;
export const TRIAL_MINUTES = 30;

type Scenario = Pick<CampaignState, 'world' | 'warehouses'>;
export const isCenter = (s: Sector) => s.q === 0 && s.r === 0;
export const isGoal = (s: Sector) => s.kind === 'strategic' || isCenter(s);
export const nextCycle = (minute: number) => (Math.floor(minute / CYCLE_MINUTES) + 1) * CYCLE_MINUTES;
export const claimCycle = (since: number) => Math.ceil((since + CYCLE_MINUTES) / CYCLE_MINUTES) * CYCLE_MINUTES;

export function goalState(state: Scenario, faction: Faction, sector: Sector) {
  const presence = state.world?.front?.sectors[sector.id];
  const present = FACTIONS.filter(side => (presence?.units[side] ?? 0) > 0);
  const contested = present.length > 1;
  const interrupted = !!presence?.interrupted || present.some(side => side !== faction);
  const held = sector.owner === faction && !interrupted ? Math.min(sector.held,HOLD_CYCLES) : 0;
  return { sector, held, contested, interrupted, counted:held >= HOLD_CYCLES };
}

// Works on a faction's private snapshot too. Only the authoritative world
// can compare contenders, after transfers of land and construction sites.
export function seasonProgress(state: Scenario, faction: Faction) {
  const goals = (state.world?.sectors ?? []).filter(isGoal).map(s => goalState(state,faction,s));
  const held = goals.filter(g => g.counted).length;
  const installed = installedProjectModules(state,faction,'elevator').length;
  const total = PROJECTS.elevator[2].length;
  const elevator = hasProject(state,faction,'elevator');
  return {goals, held, installed, total, elevator, eligible: held >= REQUIRED_GOALS && elevator};
}

export function seasonWinner(state: Scenario): Faction | null {
  const contenders = FACTIONS.map(faction => ({faction,...seasonProgress(state,faction)}))
    .filter(side => side.eligible).sort((a,b) => b.held - a.held);
  const first = contenders[0];
  return first && first.held !== contenders[1]?.held ? first.faction : null;
}
