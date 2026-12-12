import { invalidateLaunch } from './governance';
import { newFactoryWarehouse, nextFactorySite } from './factory-sites';
import { makePlayer } from './factory';
import { check } from './market';
import { FACTION_PLAYER_LIMIT, factoryId, type CampaignState, type Faction, type Player } from './model';

export interface SwapOffer { id: string; author: string; target: string; from: Faction }
export type RosterCommand =
  | { action: 'switch-faction'; faction: Faction }
  | { action: 'offer-swap'; season: number; target: string }
  | { action: 'accept-swap' | 'cancel-swap'; season: number; offer: string };

// Plan all plots against the post-departure roster before touching either factory.
export function relocate(state: CampaignState, moves: { member: Player; faction: Faction }[]): void {
  const leaving = new Set(moves.map(({ member }) => factoryId(member.id)));
  const warehouses = state.warehouses.filter(store => !leaving.has(store.id));
  const arrivals = moves.map(({ member, faction }) => {
    const location = nextFactorySite({ ...state, warehouses }, faction);
    check(location, 'Во фракции нет свободных промышленных участков.');
    const starter = makePlayer(member.id, member.name, faction, member.role, 'incomplete');
    warehouses.push(newFactoryWarehouse(starter, location, true));
    return { member, starter };
  });
  invalidateLaunch(state);
  for (const { member, starter } of arrivals) {
    Object.assign(member, starter, { revision: member.revision + 1, policy: undefined, lastActiveMinute: 0,
      offline: undefined, received: undefined, contribution: undefined, rivalPlan: undefined });
  }
  state.warehouses = warehouses;
  const world = state.world!;
  if (world.swaps) world.swaps = world.swaps.filter(entry => !leaving.has(factoryId(entry.author)) && !leaving.has(factoryId(entry.target)));
}

export function changeRoster(state: CampaignState, player: Player, command: RosterCommand): void {
  const world = state.world!;
  check(world.season > 1 && state.startedAt === null && !state.ended, 'Сторону можно сменить в лобби нового сезона.');
  const count = (faction: Faction) => state.players.filter(member => member.faction === faction).length;
  if (command.action === 'switch-faction') {
    check(command.faction !== player.faction, 'Вы уже состоите в этой фракции.');
    check(count(command.faction) < FACTION_PLAYER_LIMIT, 'Во фракции заняты все места. Предложите обмен.');
    relocate(state, [{ member: player, faction: command.faction }]);
    return;
  }
  check(command.season === world.season, 'Это заявка другого сезона.');
  const offers = world.swaps ?? [];
  if (command.action === 'offer-swap') {
    const target = state.players.find(member => member.id === command.target);
    check(target && target.faction !== player.faction, 'Выберите участника другой стороны.');
    check(!offers.some(entry => entry.author === player.id), 'Сначала отзовите предыдущую заявку.');
    world.swaps = [...offers, { id: 'О-' + state.nextId++, author: player.id, target: target.id, from: player.faction }];
    return;
  }
  const offer = offers.find(entry => entry.id === command.offer);
  check(offer && (offer.target === player.id || offer.author === player.id), 'Заявка на обмен недоступна.');
  if (command.action === 'cancel-swap') {
    world.swaps = offers.filter(entry => entry !== offer);
    return;
  }
  const author = state.players.find(member => member.id === offer.author);
  check(offer.target === player.id && author?.faction === offer.from && player.faction !== offer.from,
    'Подтвердить обмен может только выбранный участник другой стороны.');
  check(count(player.faction) <= FACTION_PLAYER_LIMIT && count(author.faction) <= FACTION_PLAYER_LIMIT,
    'Превышен лимит участников фракции.');
  relocate(state, [{ member: author, faction: player.faction }, { member: player, faction: author.faction }]);
}
