import { seasonTallies } from './governance';
import { FACTION_NAMES, FACTION_PLAYER_LIMIT, ROLE_NAMES, type CampaignView } from './model';
import { safe } from './campaign-html';

export function launchPanel(view: CampaignView, ready: boolean) {
  const vote = view.factionProposals?.find(entry => entry.command.type === 'launch' && entry.status === 'pending');
  if (vote) {
    const counts = seasonTallies(vote, view.players).map(({ faction, tally }) =>
      FACTION_NAMES[faction] + ' · ' + tally.approval + '/' + tally.required).join('　');
    return `<a class="btn" href="#votes/${encodeURIComponent(vote.id)}">Голосование за запуск</a>
      <span>${counts}</span>`;
  }
  if (!ready || view.player.id === view.host) return '';
  return `<button class="btn btn--primary" data-command="launch">Предложить запуск</button>
    <span>Без организатора нужно 51% голосов каждой стороны. При смене состава голосуем заново.</span>`;
}

export function rosterPanel(view: CampaignView) {
  const { player, world, players } = view;
  if (!world || world.season < 2) return '';
  const other = player.faction === 'foundry' ? 'relay' : 'foundry';
  const peers = players.filter(member => member.faction === other);
  const available = peers.length < FACTION_PLAYER_LIMIT;
  const offers = world.swaps ?? [];
  const own = offers.find(entry => entry.author === player.id);
  const name = (id: string) => safe(peers.find(peer => peer.id === id)?.name ?? 'Участник');
  const cancel = (id: string, label: string) =>
    `<button class="btn" data-command="cancel-swap" data-id="${safe(id)}">${label}</button>`;
  return `<div class="season-roster">
    <div class="lobby-launch"><strong>Переход · ${FACTION_NAMES[other]} · ${peers.length}/${FACTION_PLAYER_LIMIT}</strong>
      <a href="#journal/archive">Архив сезонов ↗</a></div>
    <p>До старта можно сменить сторону. При переходе завод и склад вернутся к стартовому состоянию. Специализация и достижения сохранятся.</p>
    ${offers.filter(entry => entry.target === player.id).map(entry => `<div class="swap-in">
      <strong>${name(entry.author)} предлагает обменяться местами</strong>
      <button class="btn btn--primary" data-command="accept-swap" data-id="${safe(entry.id)}">Подтвердить обмен</button>
      ${cancel(entry.id, 'Отклонить')}</div>`).join('')}
    ${own ? `<div class="lobby-launch"><strong>Ждём согласия · ${name(own.target)}</strong>${cancel(own.id, 'Отозвать заявку')}</div>`
      : peers.length ? `<form id="offer-swap"><label>С кем обменяться<select name="target" required>
        <option value="">Выберите игрока</option>${peers.map(peer => `<option value="${safe(peer.id)}">${safe(peer.name)} · ${ROLE_NAMES[peer.role]}</option>`).join('')}
      </select></label><button class="btn">Предложить обмен</button></form>` : ''}
    ${available ? `<button class="btn" data-command="switch-faction" data-id="${other}">Сменить фракцию</button>` :
      '<small>Свободных мест нет. Обмен произойдёт сразу после согласия второго игрока.</small>'}
  </div>`;
}
