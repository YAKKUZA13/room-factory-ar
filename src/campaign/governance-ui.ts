import { sectorImpact } from './strategy-ui';
import { vehicleById, vehicleLabel } from './vehicle-labels';
import { ITEM_LABELS, RECIPES } from '../core/recipes';
import { PROJECTS, TRANSPORT, getResearch } from './content';
import { missingPayers, jointDecision, proposalStatus, proposalTally, seasonTallies, type FactionProposal } from './governance';
import { FACTION_NAMES, MODULES, type CampaignView, type CampaignCommand } from './model';
import { runningPlan } from './supply-plan';
import { legSummary, mountSupplyBuilder } from './supply-ui';
import { freightPlan } from './transport';
import { materialList, safe } from './world-ui';

const statusLabels = {
  pending: 'Голосование открыто', executed: 'Исполнено', declined: 'Отклонено', failed: 'Действие недоступно', expired: 'Срок голосования истёк',
} as const;

export function describe(proposal: FactionProposal, view: CampaignView): string {
  const command = proposal.command;
  const store = (id: string) => view.warehouses.find(warehouse => warehouse.id === id)?.label ?? id;
  switch (command.type) {
    case 'launch': return 'Запустить сезон ' + command.season;
    case 'supply-plan': return `План снабжения · ${command.legs.length} ${command.legs.length < 5 ? 'рейса' : 'рейсов'}`;
    case 'stop-plan': return `Отозвать план ${command.proposal} · текущий рейс продолжится`;
    case 'route': {
      const order = view.contracts.find(entry => entry.id === command.contract);
      const returnCargo = command.backhaul && materialList(command.backhaul);
      const source = view.warehouses.find(warehouse => warehouse.id === command.from);
      const destination = view.warehouses.find(warehouse => warehouse.id === command.to);
      const vehicle = view.drones.find(drone => drone.id === command.drone);
      const plan = proposalStatus(proposal, view) === 'pending' && source && destination && vehicle
        ? freightPlan(view, vehicle, source, destination, command.cargo, proposal.author, order, command.batteryBelow) : undefined;
      const payer = plan && (order?.municipal ? plan.payer : view.players.find(player => player.id === plan.payerId)?.name ?? plan.payer);
      return `Рейс ${vehicleById(view,command.drone)} · ${store(command.from)} → ${store(command.to)} · ${materialList(command.cargo)}`
        + (order ? ` · заказ ${order.id}` : '')
        + (returnCargo ? ` · обратный груз ${returnCargo}` : '') + (command.repeat ? ' · повторять' : '')
        + (plan?.trip.inRange ? ` · от ${plan.trip.minutes} мин · ${payer} платит ${plan.trip.fee} кр.` : '')
        + (plan?.lastStart !== undefined ? ` · последний старт на ${plan.lastStart}-й минуте` : '');
    }
    case 'cancel-route': return `Остановить маршрут ${vehicleById(view,command.drone)}`;
    case 'divert': return `Перенаправить ${vehicleById(view,command.drone)} на склад «${store(command.to)}»`;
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
        case 'recall': return `Отозвать ${vehicleById(view,motion.vehicle)}`;
        case 'rebase': return `Перебазировать ${vehicleById(view,motion.vehicle)} · ${store(motion.to)}`;
        case 'outpost-contract': return `Заказ для сектора «${sector}» · ${ITEM_LABELS[motion.good]} × ${motion.quantity} · ${motion.price * motion.quantity} кр.`;
        case 'project-contract': return `Заказ для стройки «${PROJECTS[motion.project][0]}» · ${ITEM_LABELS[motion.good]} × ${motion.quantity} · ${motion.price * motion.quantity} кр.`;
        case 'next': return `Открыть новый сезон · ${motion.weeks * 7} дней`;
        default: return 'Использовать ресурсы фракции';
      }
    }
    default: return 'Использовать ресурсы фракции';
  }
}

function impact(proposal: FactionProposal, view: CampaignView) {
  const cmd = proposal.command;
  const author = view.players.find(member => member.id === proposal.author)?.name ?? proposal.author;
  if (cmd.type === 'launch') return 'Нужно 51% каждой стороны. После запуска смена сторон закрывается. При изменении состава потребуется новое голосование.';
  if (cmd.type === 'route') return `Оператор · ${author}. Борт занят до возврата и обслуживания. При задержке приёмки оплата заказа под риском.`;
  if (cmd.type === 'commission' && cmd.source === 'factory') return 'Один готовый дрон автора. Борт станет общим, база на заводе.';
  if (cmd.type === 'commission' && cmd.source === 'hub') return 'Комплект из хаба · ' + materialList(TRANSPORT.cargo[7]);
  if (cmd.type === 'commission') return 'Готовый дрон автора или комплект из сборочного хаба. Борт станет общим.';
  if (cmd.type === 'module') return 'Расход материалов хаба · ' + materialList(MODULES[cmd.module].inputs);
  if (cmd.type === 'stop-plan') return 'Новых отправок после отзыва не будет. Оплаченные перевозки не возмещаются.';
  if (cmd.type !== 'world') return 'Условия рейса изменятся для отправителя и получателя. Уже списанная плата не вернётся.';
  const motion = cmd.command;
  switch (motion.action) {
    case 'next': return 'Нужно большинство каждой стороны. Склады и заводы обнулятся, достижения останутся в профиле.';
    case 'funding': return `Казна → ${author}. Без возврата средств.`;
    case 'loan': return `Казна → ${author}. К возврату через 24 ч · ${Math.ceil(motion.quantity * 1.15)} кр.`;
    case 'insurance': return 'Премию оплачивает автор. Фракция резервирует средства для страховой выплаты.';
    case 'deploy-units':
    case 'recover-units':
    case 'fortify':
    case 'operation':
    case 'project-site': {
      const sector = view.world?.sectors[motion.sector];
      const effect = motion.action === 'deploy-units' ? 'Со склада спишется техника. Встречное присутствие прерывает удержание. '
        : motion.action === 'recover-units' ? 'Численность в секторе уменьшится. ' : '';
      return effect + (sector ? sectorImpact(view,sector) : 'Сектор недоступен.');
    }
    case 'outpost-contract':
    case 'project-contract': {
      const id = motion.action === 'project-contract' ? view.world?.projectSites?.[view.player.faction][motion.project]?.sector : motion.sector;
      const sector = id !== undefined && view.world?.sectors[id];
      return `Заказчик · ${author}. Средства казны будут связаны до расчёта. Срок · ${motion.hours} ч. ` +
        (sector ? sectorImpact(view,sector) : 'Проверьте доступность склада.');
    }
    case 'rail': return 'Расход хаба · сталь × 12, валы × 6, трансформаторы × 2.';
    case 'research': return 'Образцы из хаба · ' + materialList(getResearch(motion.technology).inputs);
    case 'assemble': return 'Комплект из хаба · ' + materialList(TRANSPORT[motion.vehicle][7]);
    case 'project': return 'Расход стройплощадки · ' + materialList(PROJECTS[motion.project][2][motion.module]!);
    case 'regional-line': return 'На плацдарме будут списаны 2 контроллера, 8 стали и 2 силовых модуля.';
    case 'mine': return 'Расходуется квота текущего цикла. Сырьё поступит на склад сектора.';
    case 'recall': return 'Груз вернётся поставщику. Заказ останется без доставки.';
    case 'rebase': return 'Борт будет недоступен до прибытия. Дальность будущих рейсов изменится.';
    default: return 'Используется инфраструктура фракции. При потере сектора запасы перейдут сопернику.';
  }
}

function supplyCard(proposal: FactionProposal, view: CampaignView) {
  const { plan, command } = proposal;
  if (!plan || command.type !== 'supply-plan') return '';
  const active = runningPlan(proposal);
  const waiting = proposalStatus(proposal, view) === 'pending';
  const missing = missingPayers(proposal).map(id => view.players.find(player => player.id === id)?.name ?? id);
  const recall = view.factionProposals?.find(item => item.command.type === 'stop-plan'
    && item.command.proposal === proposal.id && proposalStatus(item, view) === 'pending');
  return `<p>До мин. ${command.deadline} · списано ${plan.spent} из ${command.budget} кр. · доставлено ${plan.delivered} из ${command.legs.length}</p>
    <ol class="supply-legs">${command.legs.map((leg, index) => {
      const current = index === plan.delivered;
      const flight = current && view.drones.find(drone => drone.id === leg.drone && drone.route?.planId === proposal.id);
      const label = index < plan.delivered ? 'Доставлено' : waiting ? 'На согласовании'
        : flight ? flight.phase === 'blocked' ? 'Ждёт разгрузки' : flight.phase === 'pickup' ? 'За грузом' : 'В пути'
        : active ? 'В очереди' : 'Очередь закрыта';
      return `<li>${legSummary(view, leg, plan.quotes[index])}<b>${label}</b></li>`;
    }).join('')}</ol>
    ${waiting || active ? '<p>Старт после приёмки и готовности борта. При нехватке средств, груза или изменении маршрута очередь остановится.</p>' : ''}
    ${waiting && missing.length ? `<p>${missingPayers(proposal).includes(view.player.id) ? '<strong>Голос «за» разрешает списание с вашего завода.</strong> ' : ''}Ждём согласия на оплату · ${safe(missing.join(', '))}</p>` : ''}
    ${active ? recall ? `<a href="#votes/${encodeURIComponent(recall.id)}">Голосование об отзыве</a>`
      : `<button class="btn" type="button" data-stop-plan="${safe(proposal.id)}">Предложить отзыв плана</button>` : ''}`;
}

export function mountGovernanceUi(root: HTMLElement, dispatch: (command: CampaignCommand) => Promise<boolean | 'proposal'>): (view: CampaignView) => void {
  root.innerHTML = '<h2>Голосования фракции</h2><div id="supply-builder"></div><div id="vote-cards"></div>';
  const builder = mountSupplyBuilder(root.querySelector('#supply-builder')!, dispatch);
  const host = root.querySelector<HTMLElement>('#vote-cards')!;
  let markup = '';
  host.addEventListener('click', event => {
    const stop = (event.target as HTMLElement).dataset.stopPlan;
    if (stop) { void dispatch({ type: 'stop-plan', proposal: stop }); return; }
    const button = (event.target as Element).closest<HTMLButtonElement>('[data-vote-proposal]');
    if (!button?.dataset.voteProposal) return;
    dispatch({ type: 'vote', proposal: button.dataset.voteProposal, approve: button.dataset.approve === 'true' });
  });

  return view => {
    builder(view);
    const rank = (item: FactionProposal) => proposalStatus(item, view) === 'pending'
      ? item.votes.some(vote => vote.player === view.player.id) ? 1 : 0 : runningPlan(item) ? 2 : 3;
    const proposals = (view.factionProposals ?? []).slice().reverse().sort((a,b) => rank(a) - rank(b));
    const current = (proposals.length ? `<div class="campaign-governance">${proposals.map(proposal => {
      const joint = jointDecision(proposal.command);
      const tallies = joint
        ? seasonTallies(proposal, view.players).map(({ faction, tally }) => ({ label: FACTION_NAMES[faction], tally }))
        : [{ label: '', tally: proposalTally(proposal, view.players) }];
      const status = proposalStatus(proposal, view);
      const active = status === 'pending';
      const vote = proposal.votes.find(entry => entry.player === view.player.id);
      const author = view.players.find(player => player.id === proposal.author)?.name ?? 'Участник фракции';
      const created = proposal.createdVehicle && view.drones.find(d => d.id === proposal.createdVehicle);
      const motion = proposal.command.type === 'world' ? proposal.command.command : null;
      const project = motion && 'project' in motion ? motion.project : undefined;
      const phase = proposal.plan?.phase;
      const label = phase && phase !== 'ballot' ? { queued: 'В очереди', flying: 'Выполняется', completed: 'Завершён', stopped: 'Остановлен' }[phase] : statusLabels[status];
      return `<article tabindex="-1" data-faction-proposal="${safe(proposal.id)}" data-proposal-status="${status}">
        <h3>${safe(describe(proposal, view))}</h3>
        <p>${safe(proposal.id)} · ${safe(author)} · ${label}${active && !joint ? ` · осталось ${proposal.expiresMinute - view.minute} игровых мин` : ''}</p>
        ${proposal.plan ? supplyCard(proposal, view) : `<p>${safe(impact(proposal, view))}</p>`}
        ${project ? `<a class="btn btn--small" href="#projects/${project}">К стройплощадке</a>` : ''}
        ${created ? `<a class="btn btn--small" href="#territory/vehicle/${encodeURIComponent(created.id)}">${safe(vehicleLabel(created))} · На карте</a>` : ''}
        ${tallies.map(({ label, tally }) => `<label>${label ? `<strong>${label}</strong> · ` : ''}За ${tally.approval} из ${tally.required} необходимых · против ${tally.opposition} · участников ${tally.total}
          ${active ? `<strong>${tally.approval < tally.required ? 'До большинства · ' + (tally.required - tally.approval) : 'Большинство собрано'}</strong>` : ''}
          <meter min="0" max="${Math.max(1, tally.total)}" low="0" high="${tally.required}" optimum="${tally.total}" value="${tally.approval}"></meter>
        </label>`).join('')}
        ${proposal.author === view.player.id && !view.ended && proposal.command.type === 'route'
          && ['expired', 'declined', 'failed'].includes(status)
          ? `<a class="btn" href="#territory/dispatch/${encodeURIComponent(proposal.id)}">Изменить рейс и согласовать снова</a>` : ''}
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
