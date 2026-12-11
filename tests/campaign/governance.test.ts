import { describe, expect, it } from 'vitest';
import { applyCampaignCommand, campaignView, CampaignError, createCampaign, joinCampaign } from '../../src/campaign/engine';
import { applyGovernedCampaignCommand, GovernanceError, matchingProposal, proposalStatus, proposalTally } from '../../src/campaign/governance';
import type { CampaignCommand } from '../../src/campaign/model';

const start = 1_000;
const funding = (quantity: number): CampaignCommand => ({ type: 'world', command: { action: 'funding', quantity } });

function campaign(allies = 4) {
  const state = createCampaign();
  for (let index = 1; index <= allies; index++) joinCampaign(state, `member${index}`, `Завод ${index}`, 'foundry', 'airframe');
  joinCampaign(state, 'rival', 'Соперник', 'relay', 'battery');
  const player = (id: string) => state.players.find(member => member.id === id)!;
  const apply = (id: string, command: CampaignCommand) => applyGovernedCampaignCommand(state, player(id), command,
    start + state.minute * 1000, applyCampaignCommand, CampaignError);
  apply('member1', { type: 'start' });
  const latest = () => state.factionProposals!.at(-1)!;
  const vote = (id: string, approve: boolean, proposal = latest().id) => apply(id, { type: 'vote', proposal, approve });
  const credits = (id: string) => player(id).factory.credits;
  const treasury = () => state.world!.treasury.foundry;
  return { state, apply, latest, vote, credits, treasury, player };
}

describe('faction votes', () => {
  it('requires 51 percent of all members and pays the proposal author even when they are not the first member', () => {
    const world = campaign();
    const original = world.treasury();
    const proposerCredits = world.credits('member2');
    const command = funding(100);
    world.apply('member2', command);
    expect(world.latest().status).toBe('pending');
    expect(proposalTally(world.latest(), world.state.players)).toEqual({ approval: 1, opposition: 0, required: 3, total: 4 });
    expect(world.treasury()).toBe(original);
    expect(world.credits('member2')).toBe(proposerCredits);

    world.vote('member1', true);
    expect(world.latest().status).toBe('pending');
    expect(world.treasury()).toBe(original);
    world.vote('member3', true);
    expect(world.latest().status).toBe('executed');
    expect(world.treasury()).toBe(original - 100);
    expect(world.credits('member2')).toBe(proposerCredits + 100);
    expect(world.credits('member3')).toBe(proposerCredits);
    world.vote('member3', true);
    expect(() => world.vote('member4', true)).toThrow(GovernanceError);
    expect(world.treasury()).toBe(original - 100);
  });

  it('keeps proposals private, skips duplicate proposals, and rejects repeat or rival votes', () => {
    const world = campaign();
    world.apply('member1', funding(1));
    world.apply('member1', { type: 'world', command: { quantity: 1, action: 'funding' } });
    expect(world.state.factionProposals).toHaveLength(1);
    expect(matchingProposal(world.state.factionProposals!, 'member1', funding(1))?.id).toBe(world.latest().id);
    expect(campaignView(world.state, world.player('rival'), 1_000).factionProposals).toEqual([]);
    expect(campaignView(world.state, world.player('member3'), 1_000).factionProposals).toHaveLength(1);
    expect(() => world.vote('rival', true)).toThrow('не найдено');
    world.vote('member1', true);
    expect(() => world.vote('member1', false)).toThrow('уже учтён');
    expect(world.latest().votes).toHaveLength(1);
  });

  it('expires a ballot at its deadline and declines once approvals are impossible', () => {
    const world = campaign();
    world.apply('member1', funding(1));
    world.vote('member2', false);
    world.vote('member3', false);
    expect(world.latest().status).toBe('declined');
    expect(() => world.vote('member4', true)).toThrow('завершено');
    world.apply('member1', funding(1));
    world.state.minute = world.latest().expiresMinute;
    expect(proposalStatus(world.latest(), world.state)).toBe('expired');
    expect(() => world.vote('member2', true)).toThrow('завершено');
    expect(world.latest().votes).toHaveLength(1);
  });

  it('revalidates competing approved proposals without double-spending the fund', () => {
    const world = campaign();
    const available = world.treasury();
    world.apply('member1', funding(available));
    const first = world.latest().id;
    world.apply('member2', funding(available));
    const second = world.latest().id;
    world.vote('member2', true, first);
    world.vote('member3', true, first);
    world.vote('member3', true, second);
    world.vote('member4', true, second);
    expect(world.treasury()).toBe(0);
    expect(world.latest()).toMatchObject({ status: 'failed', reason: 'В казне недостаточно средств.' });
  });

  it('executes at once for a single-player faction while private commands stay direct', () => {
    const world = campaign(1);
    const original = world.treasury();
    world.apply('member1', funding(100));
    expect(world.latest().status).toBe('executed');
    expect(world.treasury()).toBe(original - 100);
    world.apply('member1', { type: 'world', command: { action: 'investment', quantity: 1 } });
    expect(world.treasury()).toBe(original - 99);
    expect(world.state.factionProposals).toHaveLength(1);
  });

  it('counts members who join before the deciding vote', () => {
    const world = campaign(3);
    world.apply('member1', funding(100));
    joinCampaign(world.state, 'member4', 'Поздний завод', 'foundry', 'controller');
    world.vote('member2', true);
    expect(world.latest().status).toBe('pending');
    world.vote('member4', true);
    expect(world.latest().status).toBe('executed');
  });

  it('keeps the original tally for a result when more members join', () => {
    const world = campaign(3);
    world.apply('member1', funding(100));
    world.vote('member2', true);
    joinCampaign(world.state, 'member4', 'Поздний завод', 'foundry', 'controller');
    expect(proposalTally(world.latest(), world.state.players)).toEqual({ approval: 2, opposition: 0, required: 2, total: 3 });
  });
});
