import { trackingLinks } from './journey';
import { vehicleLabel } from './vehicle-labels';
import { transportMode } from './transport';
import { ITEM_LABELS } from '../core/recipes';
import { dispatchTimeline } from './dispatch-ui';
import { TRANSPORT } from './content';
import { proposalTally } from './governance';
import { type CampaignView, type Contract } from './model';
import type { MunicipalJob } from './municipal';
import { projectWarehouse } from './projects';
import { safe } from './world-ui';

function time(minutes: number) {
  const hours = Math.floor(minutes / 60);
  if (hours && minutes % 60 === 0) return `${hours} ч`;
  return `${hours ? hours + ' ч ' : ''}${minutes % 60} мин`;
}

function settlement(view: CampaignView, order: Contract): string {
  const terms = order.municipal!;
  const income = order.accepted * order.price;
  const released = terms.released ?? 0;
  const returned = terms.returned ?? 0;
  const carrying = view.drones.filter(drone => drone.faction === order.faction
    && (drone.returningOrder === order.id || drone.route?.contract === order.id) && drone.cargo[order.good]);
  const notices = [
    income ? `Хаб принял ${order.accepted} ед. · +${income} кр.` : '',
    released ? `Снят резерв · ${released} ед. на складе` : '',
    returned ? `Возвращено на завод · ${returned} ед.` : '',
    ...carrying.map(drone => `${safe(vehicleLabel(drone))} · ${drone.phase === 'return-blocked' ? 'освободите место для возврата' : 'возвращает груз'} · ${drone.cargo[order.good]} ед.`),
  ].filter(Boolean);
  return `<p class="municipal-history">${safe(order.id)} · ${order.accepted === order.quantity ? 'Исполнен' : 'Срок истёк'}${notices.length ? ' · ' + notices.join(' · ') : ''}</p>`;
}

function alliedDemand(view: CampaignView, job: MunicipalJob): string {
  const { offer, source } = job;
  const stock = source?.stock ?? {};
  const bid = view.world?.orders.filter(entry => entry.side === 'bid' && entry.faction === view.player.faction
    && entry.member !== view.player.id && !entry.market && entry.amount > 0 && stock[entry.good])
    .sort((a, b) => Number(b.good === offer.good) - Number(a.good === offer.good) || b.price - a.price)[0];
  if (bid) return `<p>Покупатель на центральной бирже · ${ITEM_LABELS[bid.good]} × ${bid.amount} по ${bid.price} кр.</p>
    <a class="btn" href="#exchange/${bid.good}/${encodeURIComponent(bid.id)}">Проверить заявку</a>`;
  const order = view.contracts.find(entry => entry.faction === view.player.faction && entry.deadline > view.minute
    && !entry.supplier && !entry.accepted && entry.buyer !== view.player.id
    && (!entry.project || projectWarehouse(view, entry.faction, entry.project)?.id === entry.to)
    && (!entry.requestedSupplier || entry.requestedSupplier === view.player.id)
    && (stock[entry.good] ?? 0) >= entry.quantity && view.player.factory.credits >= Math.ceil(entry.quantity * entry.price / 10));
  if (order) return `<a class="btn" href="#market/${encodeURIComponent(order.id)}">${order.project ? 'Стройка' : order.factionFunds ? 'Заказ фракции' : 'Контракт'} · ${ITEM_LABELS[order.good]} × ${order.quantity} за ${order.quantity * order.price} кр.</a>`;
  return '';
}

function nextWork(view: CampaignView, job: MunicipalJob): string {
  const { offer } = job;
  const alternative = alliedDemand(view, job);
  if (alternative) return alternative;
  const next = offer.deadline < (view.world?.duration ?? 0)
    ? `Следующее предложение через ${time(offer.deadline - view.minute)}.` : 'Последний цикл сезона.';
  return `<p>${next} ${offer.supply ? 'Можно выставить свободный товар на продажу.' : 'Пополните запас на заводе.'}</p>
    ${offer.supply ? `<a class="btn" href="#exchange/${offer.good}/sell">Выставить на бирже</a>` : '<a class="btn" href="#production">Проверить выпуск</a>'}`;
}

function action(view: CampaignView, job: MunicipalJob): string {
  const { offer, order, choices, vehicles, reserved, vote, source } = job;
  if (order && order.accepted < order.quantity && order.deadline <= view.minute) return settlement(view, order);
  if (!offer.active) return `<p>${view.ended ? 'Сезон завершён.' : 'Заказы откроются после запуска сезона.'}</p>`;
  if (order) {
    if (order.accepted === order.quantity) return `<p role="status">Оплата зачислена. Баланс завода · ${view.player.factory.credits} кр.</p>${trackingLinks(view,order.id)}${nextWork(view, job)}`;
    const status = vehicles.map(drone => {
      const phase = drone.phase === 'returning' ? 'Возврат на склад' : drone.phase === 'return-blocked' ? 'Нет места для возврата'
        : drone.phase === 'pickup' ? (transportMode(drone) === 'air' ? 'Подлёт за грузом' : 'Подача под погрузку') : drone.phase === 'blocked' ? 'Освободите место в хабе'
        : drone.phase === 'outbound' ? 'Груз в пути' : drone.waitingFor ?? 'В очереди';
      return `<p>${safe(vehicleLabel(drone))} · ${safe(phase)}${drone.until > view.minute ? (drone.returningOrder ? ' · до склада ' : ' · до хаба ') + time(drone.until - view.minute) : ''}</p>`;
    }).join('');
    if (vote?.status === 'executed') return `${status}<a class="btn" href="#votes/${encodeURIComponent(vote.id)}">План снабжения · ${safe(vote.id)}</a>`;
    if (vote) {
      const tally = proposalTally(vote, view.players);
      return `${status}<p role="status">Рейс на голосовании · за ${tally.approval} из ${tally.required} необходимых. На решение осталось ${time(vote.expiresMinute - view.minute)}.</p>
        <a class="btn" href="#votes">К голосованию</a>`;
    }
    const route = `#territory/municipal/${encodeURIComponent(order.id)}`;
    if (reserved && choices.length) return `${status}<a class="btn btn--primary" href="${route}">Назначить рейс</a>`;
    if (vehicles.length && !reserved) return status + trackingLinks(view, order.id);
    return `${status}<p class="municipal-warning">${safe(job.blocker)}</p><a class="btn" href="#fleet">Проверить флот</a>`;
  }
  if (offer.status === 'budget') return `<p class="municipal-warning">Субсидии не хватает. Для заказа нужно ${offer.cost} кр. с перевозкой.</p>${nextWork(view, job)}`;
  if (offer.status === 'shortage') return `<p>Не хватает ${offer.quantity - offer.supply} ед. Проверьте подачу и отгрузку.</p>
    <a class="btn" href="#production">Проверить выпуск</a>`;
  return `${!choices.length ? `<p class="municipal-warning">${safe(job.blocker)}</p>` : ''}
    <button type="button" class="btn btn--primary" data-command="municipal-order" data-cycle="${offer.cycle}" data-season="${offer.season}"
      ${!source || !job.hub || !choices.length ? 'disabled' : ''}>Принять муниципальный заказ</button>
    ${!choices.length ? '<a class="btn" href="#fleet">Проверить флот</a>' : ''}`;
}

export function municipalCard(view: CampaignView, job: MunicipalJob): string {
  const { offer, order, previous } = job;
  const paid = !!order && order.accepted === order.quantity;
  const quantity = order?.quantity ?? offer.quantity;
  const value = quantity * (order?.price ?? offer.price);
  return `<article class="municipal-card" data-phase="${paid ? 'paid' : offer.status}">
    <div class="municipal-summary">
      <header><span>Муниципальный заказ · ${order ? safe(order.id) : 'цикл ' + (offer.cycle + 1)}</span>
        <strong>${paid ? '+' : ''}${value} кр.</strong></header>
      <h3>${ITEM_LABELS[offer.good]} × ${quantity} · ${paid ? 'Хаб принял груз' : order ? 'Обязательство' : 'Предложение'}</h3>
      <div class="municipal-stock">
        <span>Свободно<b>${offer.supply}</b></span><span>${order ? 'В резерве' : 'Нужно'}<b>${order ? job.reserved + job.pickup : quantity}</b></span>
        <span>В пути<b>${job.loaded}</b></span><span>Принято<b>${order?.accepted ?? 0}</b></span>
      </div>
    </div>
    <div class="municipal-details">
      ${offer.active && !paid ? `<p>Завод → сборочный хаб · до конца цикла ${time(Math.max(0, (order?.deadline ?? offer.deadline) - view.minute))} игрового времени.</p>
      <p>Оплата при приёмке · ${order?.price ?? offer.price} кр./ед. На перевозку выделено ${offer.freightAllowance} кр.${order ? ' Осталось ' + job.funds + ' кр.' : ''}</p>` : ''}
      <p>Бюджет цикла · ${offer.remaining} / ${offer.cycleBudget} кр.</p>
      ${offer.introductory ? `<p class="municipal-history">Стартовый резерв · ${offer.cost} кр. сверх общего бюджета с учётом рейса. До первой муниципальной оплаты в сезоне.</p>` : ''}
      ${action(view, job)}
      ${offer.status === 'ready' || offer.status === 'shortage' ? alliedDemand(view, job) : ''}
      ${previous && (!order || previous.accepted < previous.quantity) ? settlement(view, previous) : ''}
    </div>
  </article>`;
}

export function municipalReview(view: CampaignView, job: MunicipalJob, selected: string | null, locked: boolean, network: boolean): string {
  const { source, hub, order, choices, vote, reserved, funds } = job;
  const choice = choices.find(entry => entry.drone.id === selected);
  if (!order || !source || !hub || vote || !reserved || !choices.length || order.deadline <= view.minute || view.ended)
    return municipalCard(view, job);
  return `<form class="municipal-review">
    <h3>Проверка рейса · ${safe(order.id)}</h3>
    <div class="frontier-itinerary"><span>${safe(source.label)}</span><strong>→ ${safe(hub.label)}</strong></div>
    <p>${ITEM_LABELS[order.good]} × ${reserved} из резерва · к оплате ${reserved * order.price} кр.</p>
    <label>Транспорт<select name="municipal-vehicle" required ${locked ? 'disabled' : ''}>
      ${!choice ? '<option value="">Борт недоступен. Выберите другой</option>' : ''}
      ${choices.map(({ drone }) => `<option value="${safe(drone.id)}" ${drone.id === selected ? 'selected' : ''}>${safe(vehicleLabel(drone))} · ${TRANSPORT[drone.vehicle ?? 'cargo'][1]} ед.</option>`).join('')}
    </select></label>
    ${choice ? `<p>До хаба · ${time(choice.trip.minutes)}</p>
      ${dispatchTimeline(view.minute, choice.trip, order, network)}
      <p>Муниципалитет оплатит ${choice.trip.fee} из ${funds} кр.${choice.trip.fuel ? ' Топливо с базы · ' + choice.trip.fuel + ' ед.' : ''}</p>` : ''}
    ${network ? '<p>Общий транспорт · нужно одобрение 51% состава фракции.</p>' : ''}
    <button class="btn btn--primary" type="submit" ${locked || !choice ? 'disabled' : ''}>${locked ? 'Подтверждение…' : network ? 'Предложить рейс' : 'Отправить транспорт'}</button>
  </form>`;
}
