import { vehicleById, vehicleLabel } from './vehicle-labels';
import { ITEM_LABELS } from '../core/recipes';
import { TRANSPORT } from './content';
import { canWithdrawCargo } from './factory-sites';
import { orderBallot, vehicleBallot } from './governance';
import { CYCLE_MINUTES, GOODS, PLAN_LIMIT, factoryId, hubId, type CampaignView, type SupplyCommand, type SupplyLeg } from './model';
import { usesContractReservation } from './reservations';
import { PlanError, quoteLeg, reviewPlan, type SupplyProgress } from './supply-plan';
import { safe } from './world-ui';

export function legSummary(view: CampaignView, leg: SupplyLeg, quote?: SupplyProgress['quotes'][number]) {
  const store = (id: string) => safe(view.warehouses.find(store => store.id === id)?.label ?? id);
  const payer = quote?.payer === null ? 'муниципалитет' : view.players.find(member => member.id === quote?.payer)?.name;
  return `<strong>${safe(vehicleById(view,leg.drone))} · ${ITEM_LABELS[leg.good]} × ${leg.quantity}</strong>
    <span>${store(leg.from)} → ${store(leg.to)}</span>
    ${leg.contract ? `<span>Заказ ${safe(leg.contract)} · срок до мин. ${quote?.orderDeadline ?? '—'}</span>` : ''}
    ${quote ? `<span>${quote.minutes} мин · платит ${safe(payer ?? '—')} · ${quote.fee} кр.</span>
      ${quote.fuel ? `<span>Топливо × ${quote.fuel} · ${store(quote.base)}</span>` : ''}` : ''}`;
}

export function mountSupplyBuilder(host: HTMLElement, dispatch: (command: SupplyCommand) => Promise<boolean | 'proposal'>) {
  host.innerHTML = `<details class="supply-builder">
    <summary>Составить план снабжения</summary>
    <p>От 2 до ${PLAN_LIMIT} рейсов по очереди. Изменились условия — план остановится. Личные расходы требуют голоса плательщика.</p>
    <form class="campaign-form">
      <label>Заказ<select name="order"></select></label>
      <label>Борт<select name="drone"></select></label>
      <label>Откуда<select name="from"></select></label>
      <label>Куда<select name="to"></select></label>
      <label>Груз<select name="good"></select></label>
      <label>Количество<input name="quantity" type="number" value="1" min="1" max="1024" required></label>
      <button class="btn" type="submit">Добавить рейс</button>
    </form>
    <ol class="supply-legs"></ol>
    <div class="campaign-row"><label>Срок плана
      <select name="term"><option value="360">6 часов</option><option value="180">3 часа</option><option value="60">1 час</option></select></label>
      <strong data-total></strong>
      <button type="button" class="btn btn--primary" data-send>Вынести план на голосование</button>
    </div>
    <p role="status"></p>
  </details>`;
  const form = host.querySelector('form')!;
  const field = (name: string) => host.querySelector<HTMLSelectElement>(`[name="${name}"]`)!;
  const quantity = form.querySelector('input')!;
  const notice = host.querySelector<HTMLElement>('[role=status]')!;
  const send = host.querySelector<HTMLButtonElement>('[data-send]')!;
  const list = host.querySelector('ol')!;
  let view: CampaignView;
  let legs: SupplyLeg[] = [];
  let scope = '';
  let pending: SupplyCommand | undefined;
  const options = (key: string, rows: string[][], fixed?: string) => {
    const select = field(key);
    const previous = fixed ?? select.value;
    const html = rows.map(([id, label]) => `<option value="${safe(id!)}">${safe(label!)}</option>`).join('');
    if (select.innerHTML !== html) select.innerHTML = html;
    if (rows.some(([id]) => id === previous)) select.value = previous;
    select.disabled = fixed !== undefined || !rows.length;
  };

  function updateOptions() {
    const { id, faction } = view.player;
    const stores = view.warehouses.map(store => [store.id, store.label]);
    const orders = view.contracts.filter(order => order.deadline > view.minute && order.quantity > order.accepted
      && order.buyer !== id && (!order.supplier || order.supplier === id) && (!usesContractReservation(order) || order.supplier === id)
      && !orderBallot(view, order.id, faction) && !legs.some(leg => leg.contract === order.id));
    options('order', [['', 'Без заказа'], ...orders.map(order => [order.id, `${order.id} · ${ITEM_LABELS[order.good]} × ${order.quantity - order.accepted}`])]);
    const order = orders.find(item => item.id === field('order').value);
    const own = factoryId(id);
    const sources = view.warehouses.filter(store => canWithdrawCargo(store, id)).sort((a,b) => Number(b.id === own) - Number(a.id === own));
    options('from', sources.map(store => [store.id, store.label]), order && own);
    const source = sources.find(store => store.id === field('from').value);
    options('to', stores.filter(([key]) => key !== source?.id), order && (order.to ?? hubId(faction)));
    options('drone', view.drones.filter(drone => drone.phase === 'idle' && !drone.route && !vehicleBallot(view, drone.id, faction))
      .map(drone => [drone.id, `${vehicleLabel(drone)} · до ${TRANSPORT[drone.vehicle ?? 'cargo'][1]} ед.`]));
    const stock = order && usesContractReservation(order) ? source?.reservations?.[order.id] : source?.stock;
    options('good', GOODS.filter(good => order ? order.good === good : stock?.[good])
      .map(good => [good, `${ITEM_LABELS[good]} · ${stock?.[good] ?? 0} ед.`]), order?.good);
    form.querySelector('button')!.disabled = legs.length >= PLAN_LIMIT || !field('good').value || !field('drone').value;
    if (!legs.length) notice.textContent = !field('drone').value ? 'Нет свободных бортов. Проверьте флот.'
      : !field('good').value ? 'Нет свободного груза. Выберите другой склад или заказ.' : '';
  }

  function render() {
    pending = undefined;
    let budget = 0;
    let problem = '';
    const rows = legs.map((leg, index) => {
      let quote;
      try {
        if (vehicleBallot(view, leg.drone, view.player.faction) || leg.contract && orderBallot(view, leg.contract, view.player.faction))
          throw new PlanError('Борт или заказ уже назначен.');
        quote = quoteLeg(view, view.player.faction, view.player.id, leg);
        budget += quote.fee;
      } catch (error) {
        if (!(error instanceof PlanError)) throw error;
        problem ||= `Рейс ${index + 1} · ${error.message}`;
      }
      return `<li>${legSummary(view, leg, quote)}<button type="button" class="btn btn--small" data-remove="${index}">Убрать рейс ${index + 1}</button></li>`;
    }).join('');
    if (list.innerHTML !== rows) list.innerHTML = rows;
    const deadline = Math.min(view.world!.duration, view.minute + Math.min(CYCLE_MINUTES, Number(field('term').value)));
    if (!problem && legs.length >= 2) {
      const command: SupplyCommand = { type: 'supply-plan', legs, deadline, budget };
      try {
        reviewPlan(view, view.player.faction, view.player.id, command);
        pending = command;
      } catch (error) {
        if (!(error instanceof PlanError)) throw error;
        problem = error.message;
      }
    }
    send.disabled = !pending;
    host.querySelector('[data-total]')!.textContent = `${legs.length} из ${PLAN_LIMIT} · лимит ${problem ? '—' : budget} кр. · до мин. ${deadline}`;
    notice.textContent = problem || (legs.length === 1 ? 'Добавьте ещё один рейс.' : '');
    updateOptions();
  }
  field('order').addEventListener('change', () => {
    const order = view.contracts.find(entry => entry.id === field('order').value);
    if (order) quantity.valueAsNumber = order.quantity - order.accepted;
  });
  form.addEventListener('change', updateOptions);
  field('term').addEventListener('change', render);
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (form.querySelector('button')!.disabled) return;
    const leg: SupplyLeg = { drone: field('drone').value, from: field('from').value, to: field('to').value,
      good: field('good').value as SupplyLeg['good'], quantity: quantity.valueAsNumber, contract: field('order').value || null };
    try { quoteLeg(view, view.player.faction, view.player.id, leg); }
    catch (error) {
      if (!(error instanceof PlanError)) throw error;
      notice.textContent = error.message;
      return;
    }
    legs = [...legs, leg];
    render();
  });
  list.addEventListener('click', event => {
    const index = (event.target as HTMLElement).dataset.remove;
    if (index === undefined) return;
    legs = legs.filter((_, i) => i !== Number(index));
    render();
  });
  send.addEventListener('click', async () => {
    if (!pending) return;
    send.disabled = true;
    if (await dispatch(pending)) {
      legs = [];
      host.querySelector('details')!.open = false;
      location.hash = 'votes';
    }
    render();
  });
  return (next: CampaignView) => {
    host.hidden = !next.world || next.startedAt === null || next.ended;
    if (host.hidden) return;
    view = next;
    const key = `${view.player.id}/${view.world!.season}/${view.startedAt}`;
    if (key !== scope) {
      scope = key;
      legs = [];
      form.reset();
    }
    render();
  };
}
