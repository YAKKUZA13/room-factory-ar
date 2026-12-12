import { ITEM_LABELS, recipeInputs, recipeOf } from '../core/recipes';
import { depositFor, flowAlert, lineStatus, machineStop, type Flow, type InputLine } from './factory-flow';
import { optionKey, type SupplyOption } from './factory-supply';
import { cargoSize, warehouseLoad, type CampaignView, type Warehouse } from './model';
import { materialList, safe } from './world-ui';

export function capacityBar(store: Warehouse) {
  const free = cargoSize(store.stock);
  const used = warehouseLoad(store);
  const reserved = used - free;
  return `<div class="stock-bar" role="img" aria-label="На складе ${free}, зарезервировано ${reserved}, свободных мест ${store.capacity - used}">
    <i style="width:${100 * free / store.capacity}%"></i><i style="width:${100 * reserved / store.capacity}%"></i></div>`;
}

function choice(item: SupplyOption, network: boolean) {
  const transfer = item.kind === 'freight' || item.kind === 'export' || item.kind === 'project';
  const page = transfer ? 'territory' : item.kind === 'direct' ? 'market' : 'exchange';
  const label = { freight: 'Склад фракции', direct: 'Прямой заказ', market: 'Биржа', export: 'Вывоз', sell: 'Спрос', project: 'Стройка' }[item.kind];
  const action = transfer ? 'Проверить рейс' : item.kind === 'direct' ? 'Подготовить заказ' : item.kind === 'market' ? 'Купить' : 'Продать';
  const detail = item.kind === 'direct' ? 'Цену задаёте вы. Поставщик подтверждает партию и назначает доставку.'
    : item.kind === 'market' ? item.market ? 'При совпадении заявок продавец организует рейс до вашего завода.'
      : 'Покупка поступит в хаб через 20 мин, если есть место. Оттуда нужен отдельный рейс.'
    : item.kind === 'sell' ? item.market ? 'Партия останется в резерве до погрузки.' : 'Товар уйдёт со склада при выставлении заявки.'
    : '';
  return `<div class="supply-option"><strong>${label} · ${safe(item.label)}</strong>
    <span>${ITEM_LABELS[item.good]} · ${item.kind === 'sell' ? 'спрос' : 'доступно'} ${item.available} ед.${item.price ? ' · ' + item.price + ' кр./ед.' : ''}</span>
    ${item.distance !== undefined ? `<span>${item.distance ? 'Путь с грузом · ' + item.distance + ' сект.' : 'В одном секторе'}${item.fee !== undefined
      ? ` · от ${item.minutes} мин · ${transfer ? '' : '≈ '}${item.fee} кр. за рейс` : ''}</span>` : ''}
    ${detail ? `<small>${detail}</small>` : ''}
    ${item.kind === 'sell' ? '' : `<small>Рейс оплачивает ваш завод${network ? ' · решение 51% состава' : ''}.</small>`}
    ${item.reason ? `<small>${safe(item.reason)}</small>` : ''}
    ${(transfer && !item.route) || item.amount <= 0 ? '<a href="#fleet">Проверить флот</a>'
      : `<a class="btn btn--small" href="#${page}/supply/${optionKey(item)}">${action} · ${item.amount} ед.</a>`}
    </div>`;
}

function lineCard(line: InputLine, flow: Flow) {
  const { machine, usage, limit, good } = line;
  return `<article class="supply-line"><h4>${ITEM_LABELS[good]} → ${recipeOf(machine).label}</h4>
    <small>Этаж ${(machine.level ?? 0) + 1} · ${machine.x + 1}, ${machine.z + 1} · на партию ${line.quantity} ед.</small>
    <div class="stock-stats"><span>Свободно<b>${line.stock}</b></span><span>В буфере<b>${line.buffered}</b></span>
      <span>В резерве<b>${line.reserved}</b></span><span>В поставке<b>${line.inbound}</b></span></div>
    <strong class="flow-alert">${lineStatus(line)}</strong>
    <p>${flow.history ? `Расход со склада · ${usage.total} ед. за ${flow.history} мин` : 'Расход пока неизвестен'}.
      По сырью · до ${limit.units} ед. «${ITEM_LABELS[limit.product]}» при подаче остальных компонентов.</p>
    ${line.need && !line.stopped ? `<small>На час ${usage.reason ? 'по рецепту' : 'при этом расходе'} не хватает ${line.need} ед. с учётом поставок.</small>` : ''}
    </article>`;
}

export function supplyPanel(view: CampaignView, flow: Flow, offers: SupplyOption[], network: boolean) {
  const { store, room, lines, loads, history, fill, reason, ports } = flow;
  const alert = flowAlert(flow);
  const receipts = view.player.policy?.receipts?.slice(-3).reverse() ?? [];
  const monitor = ports.map(machine => {
    const stop = machineStop(view.player, machine, view.minute);
    const missing = machine.type === 'processor' ? recipeInputs(recipeOf(machine)).filter(([good, count]) =>
      machine.buffer.filter(item => item === good).length < count).map(([item]) => ITEM_LABELS[item]) : [];
    const detail = stop || (!room ? 'Нет места для отгрузки' : machine.output?.length ? 'На выходе готовая партия'
      : missing.length ? 'Ожидает · ' + missing.join(', ') : 'Обработка');
    return `<small>${machine.type === 'processor' ? recipeOf(machine).label : ITEM_LABELS[machine.resource ?? 'ore']} · этаж ${(machine.level ?? 0) + 1}, ${machine.x + 1}, ${machine.z + 1} · ${detail}</small>`;
  }).join('');
  const volume = warehouseLoad(store);
  const reserved = volume - cargoSize(store.stock);
  const incoming = loads.map(load => `<li><b>${load.stage}</b> · ${safe(load.id)} · ${materialList(load.cargo)}
    ${load.eta ? ' · до приёмки от ' + load.eta + ' мин' : ' · срок неизвестен'}</li>`).join('');
  const accepted = receipts.map(receipt => `<li><b>Принято</b> · ${safe(receipt.vehicle)} · ${materialList(receipt.cargo)} · мин. ${receipt.minute}</li>`).join('');
  const sources = offers.filter(item => ['freight','direct','market'].includes(item.kind));
  const exports = offers.filter(item => ['export','project','sell'].includes(item.kind));
  const tasks = [...new Set(lines.filter(line => line.need && !line.stopped).map(line => line.good))].map(good => {
    const site = depositFor(view, good, store);
    const available = sources.filter(item => item.good === good).reduce((sum, item) => sum + item.available, 0);
    const line = lines.find(entry => entry.good === good)!;
    if (available >= line.need) return '';
    return `<p>${available ? 'Запаса в источниках не хватит на час.' : 'Нет свободного источника.'} ${ITEM_LABELS[good]} · дефицит ${line.need - available} ед.
      ${site ? `<a href="#territory/${site.id}">${site.owner === store.faction ? 'Организовать добычу' : 'Нужно месторождение'} · ${safe(site.name)}</a>`
        : 'Нужна линия производства у союзника.'} · <a href="#tasks">Задачи фракции</a></p>`;
  }).join('');
  return `<div class="supply-heading"><h3>Снабжение завода</h3><a href="#production/ports">Настроить отгрузку</a></div>
    ${alert && (!lines.length || fill !== undefined && fill <= 60 && fill > 0) ? `<strong class="flow-alert">${alert}</strong>` : ''}
    <div class="supply-layout">
      <div class="supply-state">
        ${lines.length ? `<div class="supply-grid">${lines.map(line => lineCard(line, flow)).join('')}</div>` : ''}
        ${incoming || accepted ? `<ul class="supply-transit">${incoming}${accepted}</ul>` : ''}
      </div>
      ${offers.length || tasks ? `<div class="supply-actions">
        ${exports.length ? `<h3>Освободить склад</h3><div class="supply-grid">${exports.map(item => choice(item, network)).join('')}</div>` : ''}
        ${sources.length ? `<h3>Источники фракции</h3><div class="supply-grid">${sources.map(item => choice(item, network)).join('')}</div>` : ''}
        ${tasks}</div>` : ''}
    <div class="supply-occupancy"><strong>Склад · ${volume}/${store.capacity}</strong> · в резерве ${reserved} · мест ${room}
    ${capacityBar(store)}
    ${Object.entries(store.reservations ?? {}).map(([id, cargo]) => `<small>Зарезервировано · ${safe(id)} · ${materialList(cargo)}</small>`).join('')}
    <small>${fill === 0 ? 'Вывоз освободит место после погрузки.' : fill === undefined ? reason : 'До заполнения ≈ ' + fill + ' мин'}${history ? ' · выпуск за ' + history + ' мин — ' + flow.sent.total + ' ед.' : ''}</small>
    ${monitor}</div>
    </div>
    <small>Прогноз по движению через порты без будущих рейсов. Груз станет доступен при приёмке. Резерв занимает место на складе.</small>`;
}

export function reviewPurchase(form: HTMLFormElement, item: SupplyOption, network: boolean): void {
  const field = (name: string) => form.elements.namedItem(name) as HTMLSelectElement | HTMLInputElement;
  const direct = item.kind === 'direct';
  field('good').value = item.good;
  field('quantity').value = String(item.amount);
  field('price').value = item.price ? String(item.price) : '';
  if (direct) field('supplier').value = item.id;
  else {
    field('side').value = item.kind === 'sell' ? 'ask' : 'bid';
    field('market').value = item.market ?? '';
    field('market').dispatchEvent(new Event('change', { bubbles: true }));
  }
  form.scrollIntoView({ block: 'center', behavior: 'instant' });
  const price = field('price');
  price.focus({ preventScroll: true });
  if (direct && form.querySelector('.solo-quote')) return;
  const status = form.querySelector('output') ?? form.appendChild(document.createElement('output'));
  status.className = 'supply-cost';
  const update = () => {
    const sale = !direct && field('side').value === 'ask';
    const delivery = direct ? !!field('supplier').value : !!field('market').value;
    const total = Number(price.value) * Number(field('quantity').value);
    status.textContent = sale ? `К продаже на ${total} кр. Товар будет зарезервирован или передан бирже.`
      : (total ? `С вашего завода в резерв · ${total} кр. ` : 'Укажите цену за единицу. ')
        + (delivery ? 'Перевозку на завод оплачиваете отдельно.' : 'Получатель — хаб. Дальше нужен отдельный рейс.')
        + (network ? ' Для рейса нужно 51% голосов.' : '');
  };
  form.oninput = update;
  update();
}
