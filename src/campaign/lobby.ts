import { availableFactorySites } from './factory-sites';
import { FACTION_PLAYER_LIMIT, ROLES, type CampaignState, type Faction, type Role } from './model';

export function factionCapacity(state: Pick<CampaignState, 'world'>): number {
  return state.world ? FACTION_PLAYER_LIMIT : 4;
}

/** Only aggregate recruitment data can cross the pre-enrollment boundary. */
export function campaignLobby(state: CampaignState) {
  function summary(faction: Faction) {
    const members = state.players.filter(player => player.faction === faction);
    const roles: Record<Role, number> = { airframe: 0, battery: 0, controller: 0 };
    for (const member of members) roles[member.role]++;
    const capacity = Math.max(0, factionCapacity(state) - members.length);
    const free = state.ended ? 0 : state.world ? Math.min(capacity, availableFactorySites(state, faction)) : capacity;
    return { members: members.length, free, roles };
  }
  return {
    season: state.world?.season ?? 1, started: state.startedAt !== null, ended: state.ended,
    teams: { foundry: summary('foundry'), relay: summary('relay') },
  };
}

export type CampaignLobby = ReturnType<typeof campaignLobby>;

export function suggestedRoles(counts: Record<Role, number>): Role[] {
  const values = ROLES.map(role => counts[role]);
  if (Math.min(...values) === Math.max(...values)) return [];
  return ROLES.filter(role => counts[role] === Math.min(...values));
}
