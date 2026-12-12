import { vehicleStatus } from './vehicle-labels';
import type { CampaignAccess } from './access';
import { isGood, type CampaignView, type Contract } from './model';
import type { SoloOrder } from './solo-quote';

export function orderProgress(view: CampaignView, order: Contract): string {
  if (order.buyer !== view.player.id || order.municipal || order.factionFunds || order.accepted === order.quantity) return '';
  const refund = (order.quantity - order.accepted) * order.price;
  const drone = view.drones.find(entry => entry.route?.contract === order.id);
  if (view.minute >= order.deadline) return 'Возвращено за неполученный товар · ' + refund + ' кр. Расходы на рейс не возвращаются.';
  const status = drone?.phase === 'blocked' ? 'Освободите место для приёмки'
    : drone ? vehicleStatus(drone)
    : order.cooperative?.status ?? (order.supplier ? 'Партия в резерве' : 'В очереди на сборку');
  const terms = order.requestedSupplier || order.project ? 'Рейс оплачивается отдельно.' : 'Рейс оплатит поставщик.';
  return status + (status.endsWith('.') ? '' : '.') +
    ' При истечении срока вернут стоимость непринятого остатка (сейчас ' + refund + ' кр.). ' + terms;
}

export function bindSoloOrder(form: HTMLFormElement, access: CampaignAccess) {
  const quote = access.quoteOrder;
  if (!quote) return;
  const submit = form.querySelector<HTMLButtonElement>('[type=submit]')!;
  const panel = form.querySelector<HTMLElement>('.solo-quote')!;
  const reduce = panel.querySelector('button')!;
  const quantity = form.elements.namedItem('quantity') as HTMLInputElement;
  let previous = '';
  let timer: number | undefined;
  let suggested = 0;
  let active: CampaignView | null = null;

  function update(view = active) {
    active = view;
    window.clearTimeout(timer);
    if (!view || view.startedAt === null || view.ended || form.closest('[hidden]')) {
      panel.hidden = true;
      submit.disabled = true;
      previous = '';
      return;
    }
    const data = new FormData(form);
    const good = String(data.get('good'));
    if (!isGood(good)) return;
    const command: SoloOrder = { type: 'contract', supplier: String(data.get('supplier') || '') || undefined,
      good, quantity: quantity.valueAsNumber, price: Number(data.get('price')), hours: Number(data.get('hours')) };
    const key = JSON.stringify([view.sequence, command]);
    if (previous === key) { submit.disabled = suggested !== command.quantity || !suggested; return; }
    previous = key;
    const offer = quote?.(command);
    if (!offer) return;
    panel.hidden = false;
    suggested = offer.quantity;
    const allowed = !!suggested && suggested === command.quantity;
    submit.disabled = !allowed;
    panel.dataset.ready = String(allowed);
    const title = panel.querySelector('strong')!;
    title.textContent = 'К сроку · ' + suggested + ' из ' + (command.quantity || 0) + ' ед.' +
      (offer.minutes ? ' · приёмка ≈ через ' + offer.minutes + ' мин' : '');
    const lines = [
      'Свободно у поставщика · ' + offer.stock + ' ед. В резерве · ' + offer.reserved + ' ед.',
      allowed && offer.lithium ? 'Кооператив привезёт литий × ' + offer.lithium + ' за свой счёт (' + offer.inboundFee + ' кр.).' : '',
      allowed ? 'В резерв с вашего счёта · ' + suggested * command.price + ' кр. ' +
        (command.supplier ? 'Доставка на завод ≈ ' + offer.deliveryFee + ' кр. отдельно.' : 'Рейс в хаб оплатит поставщик.')
        : offer.reason + (offer.reason.endsWith('.') ? '' : '.') + ' Деньги не списаны.',
    ];
    panel.querySelector('p')!.textContent = lines.filter(Boolean).join('\n');
    reduce.hidden = allowed || !suggested;
    reduce.textContent = 'Уменьшить до ' + suggested + ' ед. · ' + suggested * command.price + ' кр.';
  }
  form.addEventListener('input', () => {
    window.clearTimeout(timer);
    submit.disabled = true;
    reduce.hidden = true;
    panel.hidden = true;
    previous = '';
    timer = window.setTimeout(() => update(), 120);
  });
  reduce.addEventListener('click', () => {
    quantity.value = String(suggested);
    update();
    (submit.disabled ? quantity : submit).focus();
  });
  return update;
}
