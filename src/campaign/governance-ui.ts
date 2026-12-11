import { ITEM_LABELS, RECIPES } from '../core/recipes';
import { PROJECTS, TRANSPORT, getResearch } from './content';
import { isNextSeasonCommand, proposalStatus, proposalTally, seasonTallies, type FactionProposal, type FactionVoteCommand } from './governance';
import { FACTION_NAMES, MODULES, type CampaignView } from './model';
import { estimateTrip } from './transport';
import { materialList, safe } from './world-ui';

const statusLabels = {
  pending: 'Голосование открыто', executed: 'Исполнено', declined: 'Отклонено', failed: 'Действие недоступно', expired: 'Срок голосования истёк',
} as const;

function describe(proposal: FactionProposal, view: CampaignView): string {
  const command = proposal.command;
  const store = (id: string) => view.warehouses.find(warehouse => warehouse.id === id)?.label ?? id;
  switch (command.type) {
    case 'route': {
      const returnCargo = command.backhaul && materialList(command.backhaul);
      const source = view.warehouses.find(warehouse => warehouse.id === command.from);
      const destination = view.warehouses.find(warehouse => warehouse.id === command.to);
      const vehicle = view.drones.find(drone => drone.id === command.drone);
      const quote = proposal.status === 'pending' && source && destination && vehicle ? estimateTrip(view, vehicle, source, destination) : undefined;
      return `Рейс ${command.drone} · ${store(command.from)} → ${store(command.to)} · ${materialList(command.cargo)}`
        + (returnCargo ? ` · обратный груз ${returnCargo}` : '') + (command.repeat ? ' · повторять' : '')
        + (quote?.inRange ? ` · оценка ${quote.minutes} мин, ${quote.fee} кр.` : '');
    }
    case 'cancel-route': return `Остановить маршрут ${command.drone}`;
    case 'divert': return `Перенаправить ${command.drone} на склад «${store(command.to)}»`;
    case 'commission': return 'Ввести Cargo-02 в строй';
    case 'module': return `Установить модуль «${MODULES[command.module].name}»`;
    case 'lithium': return `Воспользоваться квотой на литий · ${command.quantity} ед.`;
    case 'world': {
      const motion = command.command;
      const sector = 'sector' in motion ? view.world?.sectors.find(entry => entry.id === motion.sector)?.name ?? motion.sector : '';
      switch (motion.action) {
        case 'operation':
        case 'fortify': return `Открыть плацдарм · ${sector}`;
        case 'deploy-units': return `Дроны × ${motion.quantity} · ${store(motion.from)} → ${sector}`;
        case 'recover-units': return `Вернуть дроны × ${motion.quantity} · ${sector} → ${store(motion.to)}`;
        case 'mine': return `Добыть ${motion.quantity} ед. сырья · ${sector}`;
        case 'rail': return `Провести железную дорогу · ${sector}`;
        case 'regional-line': return `Развернуть ${RECIPES[motion.recipe].label} · ${sector}`;
        case 'research': return `Запустить исследование «${getResearch(motion.technology).name}»`;
        case 'project': return `${PROJECTS[motion.project][0]} · модуль ${motion.module + 1}`;
        case 'project-site': return `Открыть стройплощадку «${PROJECTS[motion.project][0]}» · ${sector}`;
        case 'assemble': return `Собрать ${TRANSPORT[motion.vehicle][0]}`;
        case 'funding': return `Выделить из казны ${motion.quantity} кр.`;
        case 'loan': return `Выдать кредит ${motion.quantity} кр.`;
        case 'insurance': return `Застраховать контракт ${motion.contract}`;
        case 'recall': return `Отозвать ${motion.vehicle}`;
        case 'rebase': return `Перебазировать ${motion.vehicle} · ${store(motion.to)}`;
        case 'outpost-contract': return `Заказ для сектора «${sector}» · ${ITEM_LABELS[motion.good]} × ${motion.quantity} · ${motion.price * motion.quantity} кр.`;
        case 'project-contract': return `Заказ для стройки «${PROJECTS[motion.project][0]}» · ${ITEM_LABELS[motion.good]} × ${motion.quantity} · ${motion.price * motion.quantity} кр.`;
        case 'next': return `Открыть новый сезон · ${motion.weeks * 7} дней`;
        default: return 'Использовать ресурсы фракции';
      }
    }
    default: return 'Использовать ресурсы фракции';
  }
}

export function mountGovernanceUi(host: HTMLElement, dispatch: (command: FactionVoteCommand) => void): (view: CampaignView) => void {
  let markup = '';
  host.addEventListener('click', event => {
    const button = (event.target as Element).closest<HTMLButtonElement>('[data-vote-proposal]');
    if (!button?.dataset.voteProposal) return;
    dispatch({ type: 'vote', proposal: button.dataset.voteProposal, approve: button.dataset.approve === 'true' });
  });

  return view => {
    const proposals = (view.factionProposals ?? []).slice().reverse();
    const current = `<h2>Голосования фракции</h2>` + (proposals.length ? `<div class="campaign-governance">${proposals.map(proposal => {
      const nextSeason = isNextSeasonCommand(proposal.command);
      const tallies = nextSeason
        ? seasonTallies(proposal, view.players).map(({ faction, tally }) => ({ label: FACTION_NAMES[faction], tally }))
        : [{ label: '', tally: proposalTally(proposal, view.players) }];
      const status = proposalStatus(proposal, view);
      const active = status === 'pending';
      const vote = proposal.votes.find(entry => entry.player === view.player.id);
      const author = view.players.find(player => player.id === proposal.author)?.name ?? 'Участник фракции';
      return `<article data-faction-proposal="${safe(proposal.id)}" data-proposal-status="${status}">
        <h3>${safe(describe(proposal, view))}</h3>
        <p>${safe(author)} · ${statusLabels[status]}${active && !nextSeason ? ` · осталось ${proposal.expiresMinute - view.minute} игровых мин` : ''}</p>
        ${tallies.map(({ label, tally }) => `<label>${label ? `<strong>${label}</strong> · ` : ''}За ${tally.approval} из ${tally.required} необходимых · против ${tally.opposition} · участников ${tally.total}
          <meter min="0" max="${Math.max(1, tally.total)}" low="0" high="${tally.required}" optimum="${tally.total}" value="${tally.approval}"></meter>
        </label>`).join('')}
        ${proposal.reason ? `<p role="status">${safe(proposal.reason)}</p>` : ''}
        ${vote ? `<p>Ваш голос · ${vote.approve ? 'за' : 'против'}</p>` : active ? `<div class="campaign-row">
          <button type="button" class="btn btn--primary" data-vote-proposal="${safe(proposal.id)}" data-approve="true">За</button>
          <button type="button" class="btn" data-vote-proposal="${safe(proposal.id)}" data-approve="false">Против</button>
        </div>` : ''}
      </article>`;
    }).join('')}</div>` : '<p>Предложений пока нет.</p>');
    if (markup !== current) {
      markup = current;
      host.innerHTML = current;
    }
  };
}
