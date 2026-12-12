import { assignmentVehicle, controlledVehicle, controlTarget, inspectDispatch } from './dispatch';
import { PlanError, quoteLeg, reviewPlan, runningPlan, stopPlan, supplyRoute, type SupplyProgress } from './supply-plan';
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
  finalSides?: { faction: Faction; tally: Tally }[];
  dispatchTerms?: string;
  createdVehicle?: string;
  plan?: SupplyProgress;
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

export function jointDecision(command: CampaignCommand): boolean {
  return command.type === 'launch' || isNextSeasonCommand(command);
}

export function requiresFactionVote(state: Pick<CampaignState, 'world'>, command: CampaignCommand): boolean {
  if (!state.world) return false;
  if (command.type === 'launch') return true;
  if (command.type === 'world') {
    const shared = command.command;
    if (shared.action === 'outpost-contract' || shared.action === 'project-contract') return shared.factionFunds;
    return ['operation', 'fortify', 'deploy-units', 'recover-units', 'mine', 'rail', 'regional-line', 'research',
      'project', 'project-site', 'assemble', 'funding', 'loan', 'insurance', 'recall', 'rebase', 'next'].includes(shared.action);
  }
  return ['supply-plan', 'stop-plan', 'route', 'cancel-route', 'divert', 'commission', 'module'].includes(command.type);
}

export function proposalStatus(proposal: FactionProposal, state: Pick<CampaignState, 'minute' | 'ended'>): RecordedStatus | 'expired' {
  if (jointDecision(proposal.command)) return proposal.status;
  if (proposal.status === 'pending' && (state.ended || state.minute >= proposal.expiresMinute)) return 'expired';
  return proposal.status;
}

type VoteBoard = Pick<CampaignState, 'world' | 'minute' | 'ended' | 'factionProposals'>;

export function waitingVotes(state: VoteBoard, player: Member) {
  return (state.factionProposals ?? []).filter(entry => entry.season === state.world?.season
    && (entry.faction === player.faction || jointDecision(entry.command))
    && proposalStatus(entry, state) === 'pending' && !entry.votes.some(vote => vote.player === player.id))
    .sort((a, b) => a.expiresMinute - b.expiresMinute);
}

function assignedLegs(entry: FactionProposal, state: VoteBoard) {
  if (entry.command.type !== 'supply-plan' || !entry.plan) return [];
  return runningPlan(entry) || proposalStatus(entry, state) === 'pending' ? entry.command.legs.slice(entry.plan.delivered) : [];
}

export function vehicleBallot(state: VoteBoard, vehicle: string, faction: Faction) {
  return state.factionProposals?.find(entry => entry.faction === faction && entry.season === state.world?.season
    && (assignmentVehicle(entry.command) === vehicle && proposalStatus(entry, state) === 'pending'
      || assignedLegs(entry, state).some(leg => leg.drone === vehicle)));
}

export function orderBallot(state: VoteBoard, order: string, faction: Faction) {
  return state.factionProposals?.find(entry => entry.faction === faction && entry.season === state.world?.season
    && (entry.command.type === 'route' && entry.command.contract === order && proposalStatus(entry, state) === 'pending'
      || assignedLegs(entry, state).some(leg => leg.contract === order)));
}

export function missingPayers(proposal: FactionProposal) {
  const payers = new Set(proposal.plan?.quotes.map(quote => quote.payer));
  return [...payers].filter((payer): payer is string => payer !== null
    && !proposal.votes.some(vote => vote.player === payer && vote.approve));
}

function targetPlan(state: CampaignState, faction: Faction, id: string) {
  return state.factionProposals?.find(entry => entry.id === id && entry.season === state.world?.season
    && entry.faction === faction && runningPlan(entry));
}

function failDispatch(state: CampaignState, proposal: FactionProposal, reason: string): void {
  proposal.status = 'failed';
  proposal.reason = reason;
  proposal.resultTally = proposalTally(proposal, state.players);
  state.events.push({ minute: state.minute, faction: proposal.faction,
    message: `${proposal.id} · ${assignmentVehicle(proposal.command) ?? controlledVehicle(proposal.command) ?? 'план снабжения'} · решение снято. ${reason}` });
  if (state.events.length > 200) state.events.shift();
}

function invalidDispatch(state: CampaignState, proposal: FactionProposal): string | null {
  if (proposal.command.type === 'stop-plan')
    return targetPlan(state, proposal.faction, proposal.command.proposal) ? null : 'План уже закрыт.';
  if (proposal.command.type === 'supply-plan') {
    try {
      const review = reviewPlan(state, proposal.faction, proposal.author, proposal.command);
      if (review.quotes.some((quote, index) => quote.terms !== proposal.plan?.quotes[index]?.terms))
        return 'Условия плана изменились. Нужно новое согласование.';
      return null;
    } catch (error) {
      if (!(error instanceof PlanError)) throw error;
      return error.message;
    }
  }
  if (proposal.command.type !== 'route') {
    return proposal.dispatchTerms && proposal.dispatchTerms !== controlTarget(state, proposal.command)
      ? 'Рейс или его этап изменился. Если действие ещё нужно, предложите его заново.' : null;
  }
  const check = inspectDispatch(state, proposal.faction, proposal.author, proposal.command);
  if (check.reason) return check.reason;
  if (proposal.dispatchTerms && proposal.dispatchTerms !== check.terms)
    return 'Условия рейса изменились. Проверьте стоимость и время, затем согласуйте рейс заново.';
  if (state.minute >= proposal.expiresMinute || state.ended) return 'Срок голосования истёк. Борт освобождён.';
  return null;
}

function dispatchProposal(entry: FactionProposal): boolean {
  return entry.command.type === 'route' || entry.command.type === 'stop-plan' || !!entry.plan || !!entry.dispatchTerms;
}

export function refreshDispatchVotes(state: CampaignState): void {
  if (!state.factionProposals?.length) return;
  for (const entry of state.factionProposals) {
    if (entry.status !== 'pending' || entry.season !== state.world?.season || !dispatchProposal(entry)) continue;
    const reason = invalidDispatch(state, entry);
    if (reason) failDispatch(state, entry, reason);
  }
}

function factionTally(proposal: FactionProposal, members: readonly Member[], faction: Faction): Tally {
  const eligible = new Set(members.filter(member => member.faction === faction).map(member => member.id));
  const votes = proposal.votes.filter(vote => eligible.has(vote.player));
  const approval = votes.filter(vote => vote.approve).length;
  return { approval, opposition: votes.length - approval, required: Math.ceil(eligible.size * 51 / 100), total: eligible.size };
}

export function seasonTallies(proposal: FactionProposal, members: readonly Member[]): { faction: Faction; tally: Tally }[] {
  if (proposal.finalSides) return proposal.finalSides;
  return jointDecision(proposal.command) ? FACTIONS.map(faction => ({ faction, tally: factionTally(proposal, members, faction) })) : [];
}

export function invalidateLaunch(state: CampaignState): void {
  if (state.startedAt !== null) return;
  for (const ballot of state.factionProposals ?? []) {
    if (ballot.command.type === 'launch' && ballot.status === 'pending') {
      ballot.finalSides = seasonTallies(ballot, state.players);
      ballot.status = 'failed';
      ballot.reason = 'Состав изменился. Предложите запуск заново.';
    }
  }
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
    refreshDispatchVotes(state);
    return;
  }

  requireRule(state.world && (state.startedAt !== null || command.type === 'vote' || command.type === 'launch'), 'Голосования доступны после запуска кампании.');
  requireRule(state.players.some(player => player.id === actor.id && player.faction === actor.faction), 'Вы не входите в эту фракцию.');
  const season = state.world.season;
  const proposals = state.factionProposals ?? [];
  let proposal: FactionProposal;

  if (command.type === 'vote') {
    const current = proposals.find(entry => entry.id === command.proposal && entry.season === season
      && (entry.faction === actor.faction || jointDecision(entry.command)));
    requireRule(current, 'Предложение вашей фракции не найдено.');
    requireRule(current.command.type === 'launch' ? state.startedAt === null : state.startedAt !== null,
      'Этап кампании изменился. Обновите список голосований.');
    const recorded = current.votes.find(vote => vote.player === actor.id);
    if (recorded?.approve === command.approve) return;
    if (current.status === 'pending' && dispatchProposal(current)) {
      const reason = invalidDispatch(state, current);
      if (reason) { failDispatch(state, current, reason); return; }
    }
    requireRule(proposalStatus(current, state) === 'pending', current.reason ?? 'Голосование завершено.');
    requireRule(!recorded, 'Ваш голос уже учтён.');
    current.votes.push({ player: actor.id, approve: command.approve });
    proposal = current;
  } else {
    const seasonVote = isNextSeasonCommand(command);
    requireRule(seasonVote ? state.ended : !state.ended, seasonVote ? 'Дождитесь завершения сезона.' : 'Кампания завершена.');
    const factionProposals = proposals.filter(entry => entry.season === season && entry.faction === actor.faction);
    const open = factionProposals.filter(entry => proposalStatus(entry, state) === 'pending');
    if (matchingProposal(open, actor.id, command)) return;
    if (command.type === 'supply-plan' && matchingProposal(factionProposals, actor.id, command)?.status === 'executed')
      throw new GovernanceError('Такой план уже утверждён. Для новой серии укажите новый срок.');
    if (jointDecision(command)) {
      requireRule(FACTIONS.every(side => state.players.some(member => member.faction === side)), 'Нужны участники обеих фракций.');
      requireRule(!proposals.some(entry => entry.season === season && entry.status === 'pending' && jointDecision(entry.command)),
        'Общее голосование уже идёт.');
    }
    requireRule(open.length < maxPendingPerFaction, 'Сначала завершите открытые голосования фракции.');
    const assignments = command.type === 'supply-plan' ? command.legs
      : [{ drone: assignmentVehicle(command), contract: command.type === 'route' ? command.contract : null }];
    for (const { drone, contract } of assignments) {
      const conflict = drone && vehicleBallot(state, drone, actor.faction);
      requireRule(!conflict, conflict ? `${drone} уже на голосовании или в плане ${conflict.id}. Выберите другой борт или дождитесь решения.` : '');
      const order = contract && orderBallot(state, contract, actor.faction);
      if (order && (command.type === 'supply-plan' || order.plan || state.contracts.some(item => item.id === contract && item.municipal)))
        throw new GovernanceError('Рейс по этому заказу уже на голосовании или в плане.');
    }
    let plan: SupplyProgress | undefined;
    let cutoff = Infinity;
    if (command.type === 'supply-plan') {
      try {
        const review = reviewPlan(state, actor.faction, actor.id, command);
        cutoff = review.expires;
        plan = { quotes: review.quotes, phase: 'ballot', spent: 0, delivered: 0 };
      } catch (error) {
        if (!(error instanceof PlanError)) throw error;
        throw new GovernanceError(error.message);
      }
    } else if (command.type === 'stop-plan') {
      const target = targetPlan(state, actor.faction, command.proposal);
      requireRule(target?.command.type === 'supply-plan', 'Нет действующего плана вашей фракции.');
      requireRule(!open.some(entry => entry.command.type === 'stop-plan' && entry.command.proposal === command.proposal),
        'Отзыв этого плана уже на голосовании.');
      cutoff = target.command.deadline;
    } else {
      const draft = structuredClone(state);
      const proposer = draft.players.find(player => player.id === actor.id)!;
      execute(draft, proposer, command, now);
    }
    const dispatch = command.type === 'route' ? inspectDispatch(state, actor.faction, actor.id, command) : undefined;
    requireRule(!dispatch?.reason, dispatch?.reason ?? '');
    const dispatchTerms = dispatch?.terms ?? controlTarget(state, command);
    const expiresMinute = Math.min(cutoff, state.minute + ballotMinutes, state.world.duration, (dispatch?.lastStart ?? Infinity) + 1);
    proposal = {
      id: `Г-${state.nextId++}`, faction: actor.faction, author: actor.id, command: structuredClone(command), season, ...(plan ? { plan } : {}),
      createdMinute: state.minute, expiresMinute, ...(dispatchTerms ? { dispatchTerms } : {}),
      votes: [{ player: actor.id, approve: true }], status: 'pending',
    };
    const previous = new Set(factionProposals.filter(entry => proposalStatus(entry, state) !== 'pending').slice(-historyLimit));
    state.factionProposals = proposals.filter(entry => entry.season === season && (entry.faction !== actor.faction || open.includes(entry) || runningPlan(entry) || previous.has(entry)));
    state.factionProposals.push(proposal);
  }

  const tally = proposalTally(proposal, state.players);
  const seasonVotes = seasonTallies(proposal, state.players);
  const thresholds = seasonVotes.length ? seasonVotes.map(entry => entry.tally) : [tally];
  const missing = missingPayers(proposal);
  if (missing.some(id => proposal.votes.some(vote => vote.player === id && !vote.approve))) {
    proposal.status = 'declined';
    proposal.reason = 'Плательщик отказался от личного расхода.';
    proposal.resultTally = tally;
    return;
  }
  if (missing.length || thresholds.some(entry => entry.approval < entry.required)) {
    if (thresholds.some(entry => entry.total - entry.opposition < entry.required)) {
      proposal.status = 'declined';
      if (seasonVotes.length) proposal.finalSides = seasonVotes;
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
    if (proposal.command.type === 'supply-plan') {
      draft.factionProposals!.find(entry => entry.id === proposal.id)!.plan!.phase = 'queued';
    } else if (proposal.command.type === 'stop-plan') {
      stopPlan(draft, targetPlan(draft, proposal.faction, proposal.command.proposal)!,
        'Отозвано большинством. Уже оплаченный рейс продолжается.');
    } else execute(draft, author, proposal.command, now);
  } catch (error) {
    if (!(error instanceof rejected)) throw error;
    if (proposal.command.type === 'route') { failDispatch(state, proposal, error.message); return; }
    proposal.status = 'failed';
    proposal.reason = error.message;
    proposal.resultTally = tally;
    return;
  }
  const executed = draft.factionProposals?.find(entry => entry.id === proposal.id);
  if (executed) {
    executed.status = 'executed';
    executed.resultTally = tally;
    if (seasonVotes.length) executed.finalSides = seasonVotes;
    const motion = executed.command;
    if (motion.type === 'commission' || motion.type === 'world' && motion.command.action === 'assemble') {
      executed.createdVehicle = draft.drones.find(d => d.faction === executed.faction && !state.drones.some(old => old.id === d.id))?.id;
    }
  }
  Object.assign(state, draft);
  refreshDispatchVotes(state);
}

// Queue position and the outstanding flight are persisted in the same snapshot as the debit.
export function advanceSupplyPlans(state: CampaignState, now: number, execute: Execute, rejected: RuleError): void {
  for (const entry of state.factionProposals ?? []) {
    const { plan, command } = entry;
    if (!plan || command.type !== 'supply-plan' || !runningPlan(entry)) continue;
    const leg = command.legs[plan.delivered]!;
    const drone = state.drones.find(asset => asset.id === leg.drone && asset.faction === entry.faction);
    const stop = (reason: string) => stopPlan(state, entry, reason);
    if (state.ended || state.minute >= command.deadline || entry.season !== state.world?.season) {
      stop('Истёк срок плана. Новых отправок не будет.');
      continue;
    }
    if (plan.phase === 'flying') {
      if (!drone?.route || drone.route.planId !== entry.id || drone.route.to !== leg.to || drone.route.contract !== leg.contract)
        stop('Рейс отменён, отозван или перенаправлен.');
      continue;
    }
    const author = state.players.find(member => member.id === entry.author && member.faction === entry.faction);
    const live = factionTally(entry, state.players, entry.faction);
    if (!author || live.approval < live.required || missingPayers(entry).length) {
      stop('Состав изменился. Для продолжения нужно новое согласование.');
      continue;
    }
    if (!drone) {
      stop('Назначенный борт недоступен.');
      continue;
    }
    if (['returning', 'charging', 'maintenance'].includes(drone.phase)) continue;
    try {
      const quote = quoteLeg(state, entry.faction, entry.author, leg);
      if (quote.terms !== plan.quotes[plan.delivered]?.terms || plan.spent + quote.fee > command.budget)
        throw new PlanError('Условия или лимит затрат изменились. Согласуйте заново.');
      if (state.minute + quote.minutes >= command.deadline) throw new PlanError('Рейс не успеет до срока плана.');
      execute(state, author, supplyRoute(leg), now);
      drone.route!.planId = entry.id;
      plan.phase = 'flying';
      plan.spent += quote.fee;
    } catch (error) {
      if (!(error instanceof PlanError || error instanceof rejected)) throw error;
      stop(`Рейс ${plan.delivered + 1} · ${error.message}`);
    }
  }
}
