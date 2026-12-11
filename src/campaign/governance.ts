import { FACTIONS, type CampaignCommand, type CampaignState, type Faction, type Member, type Player } from './model';

export interface FactionVoteCommand { type: 'vote'; proposal: string; approve: boolean }
type Motion = Exclude<CampaignCommand, FactionVoteCommand>;
type RecordedStatus = 'pending' | 'executed' | 'declined' | 'failed';
interface Tally { approval: number; opposition: number; required: number; total: number }

export interface FactionProposal {
  id: string;
  faction: Faction;
  author: string;
  command: Motion;
  season: number;
  createdMinute: number;
  expiresMinute: number;
  votes: { player: string; approve: boolean }[];
  status: RecordedStatus;
  reason?: string;
  resultTally?: Tally;
}

export class GovernanceError extends Error {}

const ballotMinutes = 360;
const maxPendingPerFaction = 24;
const historyLimit = 40;

function requireRule(condition: unknown, message: string): asserts condition {
  if (!condition) throw new GovernanceError(message);
}

export function isNextSeasonCommand(command: CampaignCommand): boolean {
  return command.type === 'world' && command.command.action === 'next';
}

export function requiresFactionVote(state: Pick<CampaignState, 'world'>, command: CampaignCommand): boolean {
  if (!state.world) return false;
  if (command.type === 'world') {
    const shared = command.command;
    if (shared.action === 'outpost-contract' || shared.action === 'project-contract') return shared.factionFunds;
    return ['operation', 'fortify', 'deploy-units', 'recover-units', 'mine', 'rail', 'regional-line', 'research',
      'project', 'project-site', 'assemble', 'funding', 'loan', 'insurance', 'recall', 'rebase', 'next'].includes(shared.action);
  }
  return ['route', 'cancel-route', 'divert', 'commission', 'module'].includes(command.type);
}

export function proposalStatus(proposal: FactionProposal, state: Pick<CampaignState, 'minute' | 'ended'>): RecordedStatus | 'expired' {
  if (isNextSeasonCommand(proposal.command)) return proposal.status;
  if (proposal.status === 'pending' && (state.ended || state.minute >= proposal.expiresMinute)) return 'expired';
  return proposal.status;
}

function factionTally(proposal: FactionProposal, members: readonly Member[], faction: Faction): Tally {
  const eligible = new Set(members.filter(member => member.faction === faction).map(member => member.id));
  const votes = proposal.votes.filter(vote => eligible.has(vote.player));
  const approval = votes.filter(vote => vote.approve).length;
  return { approval, opposition: votes.length - approval, required: Math.ceil(eligible.size * 51 / 100), total: eligible.size };
}

export function seasonTallies(proposal: FactionProposal, members: readonly Member[]): { faction: Faction; tally: Tally }[] {
  return isNextSeasonCommand(proposal.command) ? FACTIONS.map(faction => ({ faction, tally: factionTally(proposal, members, faction) })) : [];
}

export function proposalTally(proposal: FactionProposal, members: readonly Member[]): Tally {
  if (proposal.resultTally) return proposal.resultTally;
  const season = seasonTallies(proposal, members);
  if (!season.length) return factionTally(proposal, members, proposal.faction);
  return season.reduce((total, { tally }) => ({
    approval: total.approval + tally.approval,
    opposition: total.opposition + tally.opposition,
    required: total.required + tally.required,
    total: total.total + tally.total,
  }), { approval: 0, opposition: 0, required: 0, total: 0 });
}

function commandKey(command: Motion): string {
  return JSON.stringify(command, (_key, value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([first], [second]) => first.localeCompare(second)));
  });
}

export function matchingProposal(proposals: readonly FactionProposal[], member: string, command: CampaignCommand): FactionProposal | undefined {
  if (command.type === 'vote') return proposals.find(proposal => proposal.id === command.proposal);
  const key = commandKey(command);
  return [...proposals].reverse().find(proposal => proposal.author === member && commandKey(proposal.command) === key);
}

type Execute = (state: CampaignState, actor: Player, command: CampaignCommand, now: number) => void;
type RuleError = abstract new (...args: never[]) => Error;

/** Execute an authorized motion using its original proposer, not the last voter. */
export function applyGovernedCampaignCommand(
  state: CampaignState, actor: Player, command: CampaignCommand, now: number, execute: Execute, rejected: RuleError,
): void {
  if (command.type !== 'vote' && !requiresFactionVote(state, command)) {
    execute(state, actor, command, now);
    return;
  }

  requireRule(state.world && state.startedAt !== null, 'Голосования доступны после запуска кампании.');
  requireRule(state.players.some(player => player.id === actor.id && player.faction === actor.faction), 'Вы не входите в эту фракцию.');
  const season = state.world.season;
  const proposals = state.factionProposals ?? [];
  let proposal: FactionProposal;

  if (command.type === 'vote') {
    const current = proposals.find(entry => entry.id === command.proposal && entry.season === season
      && (entry.faction === actor.faction || isNextSeasonCommand(entry.command)));
    requireRule(current, 'Предложение вашей фракции не найдено.');
    const recorded = current.votes.find(vote => vote.player === actor.id);
    if (recorded?.approve === command.approve) return;
    requireRule(proposalStatus(current, state) === 'pending', 'Голосование завершено.');
    requireRule(!recorded, 'Ваш голос уже учтён.');
    current.votes.push({ player: actor.id, approve: command.approve });
    proposal = current;
  } else {
    const seasonVote = isNextSeasonCommand(command);
    requireRule(seasonVote ? state.ended : !state.ended, seasonVote ? 'Дождитесь завершения сезона.' : 'Кампания завершена.');
    const factionProposals = proposals.filter(entry => entry.season === season && entry.faction === actor.faction);
    const open = factionProposals.filter(entry => proposalStatus(entry, state) === 'pending');
    if (matchingProposal(open, actor.id, command)) return;
    if (seasonVote) requireRule(!open.some(entry => isNextSeasonCommand(entry.command)), 'Голосование о следующем сезоне уже идёт.');
    requireRule(open.length < maxPendingPerFaction, 'Сначала завершите открытые голосования фракции.');
    // Validate the proposal without reserving goods, spending credits, or committing any effects.
    const draft = structuredClone(state);
    const proposer = draft.players.find(player => player.id === actor.id)!;
    execute(draft, proposer, command, now);
    proposal = {
      id: `Г-${state.nextId++}`, faction: actor.faction, author: actor.id, command, season,
      createdMinute: state.minute, expiresMinute: Math.min(state.minute + ballotMinutes, state.world.duration),
      votes: [{ player: actor.id, approve: true }], status: 'pending',
    };
    const previous = new Set(factionProposals.filter(entry => proposalStatus(entry, state) !== 'pending').slice(-historyLimit));
    state.factionProposals = proposals.filter(entry => entry.season === season && (entry.faction !== actor.faction || open.includes(entry) || previous.has(entry)));
    state.factionProposals.push(proposal);
  }

  const tally = proposalTally(proposal, state.players);
  const seasonVotes = seasonTallies(proposal, state.players);
  const thresholds = seasonVotes.length ? seasonVotes.map(entry => entry.tally) : [tally];
  if (thresholds.some(entry => entry.approval < entry.required)) {
    if (thresholds.some(entry => entry.total - entry.opposition < entry.required)) {
      proposal.status = 'declined';
      proposal.resultTally = tally;
    }
    return;
  }

  // Recheck balances and availability against the live state and commit only a complete execution.
  const draft = structuredClone(state);
  const author = draft.players.find(player => player.id === proposal.author && player.faction === proposal.faction);
  if (!author) {
    proposal.status = 'failed';
    proposal.reason = 'Автор больше не состоит во фракции.';
    proposal.resultTally = tally;
    return;
  }
  try {
    execute(draft, author, proposal.command, now);
  } catch (error) {
    if (!(error instanceof rejected)) throw error;
    proposal.status = 'failed';
    proposal.reason = error.message;
    proposal.resultTally = tally;
    return;
  }
  const executed = draft.factionProposals?.find(entry => entry.id === proposal.id);
  if (executed) {
    executed.status = 'executed';
    executed.resultTally = tally;
  }
  Object.assign(state, draft);
}
