import { returnLinks, returnPoint, returnRows, validPoint, type ReturnPoint } from './return-summary';
import type { CampaignMode } from './access';
import { ITEM_LABELS } from '../core/recipes';
import { neighbors } from './content';
import { depositFor } from './factory-flow';
import { frontDeploymentSources } from './front';
import { vehicleStatus } from './vehicle-labels';
import { orderBallot, waitingVotes, isNextSeasonCommand } from './governance';
import { FACTIONS, factoryId, hubId, type CampaignView, type Contract, type Good } from './model';
import { describe } from './governance-ui';
import { safe } from './world-ui';

type BoardEvent = CampaignView['events'][number];
interface ReadMarker { minute: number; events: string[]; point?: ReturnPoint; initial?: boolean }

function isFactionEvent(event: BoardEvent, view: CampaignView): boolean {
  return event.faction === null || event.faction === view.player.faction;
}

function eventKey(event: BoardEvent): string {
  return JSON.stringify([event.faction, event.message]);
}

export function boardReadMarker(view: CampaignView): ReadMarker {
  return { minute: view.minute, point:returnPoint(view), events: view.events.filter(event => isFactionEvent(event, view) && event.minute === view.minute).map(eventKey) };
}

export function unreadBoardEvents(view: CampaignView, marker: ReadMarker | null): BoardEvent[] {
  const remaining = new Map<string, number>();
  if (marker && (marker.minute>view.minute || (marker.point?.sequence ?? 0)>(view.sequence ?? 0))) return [];
  const cutoff = marker?.minute ?? -1;
  for (const key of marker?.events ?? []) remaining.set(key, (remaining.get(key) ?? 0) + 1);
  return view.events.filter(event => {
    if (!isFactionEvent(event, view) || event.minute < cutoff) return false;
    if (event.minute > cutoff) return true;
    const key = eventKey(event);
    const seen = remaining.get(key) ?? 0;
    if (!seen) return true;
    remaining.set(key, seen - 1);
    return false;
  });
}

function contractStatus(view: CampaignView, contract: Contract): string {
  const vehicle = view.drones.find(drone => drone.faction === contract.faction && drone.route?.contract === contract.id);
  if (vehicle) return vehicle.waitingFor || vehicleStatus(vehicle);
  const ballot = orderBallot(view, contract.id, contract.faction);
  if (ballot) return ballot.status === 'executed' ? 'В плане снабжения' : 'Рейс на голосовании';
  const reserved = view.warehouses.reduce((total, warehouse) =>
    total + (warehouse.faction === contract.faction ? warehouse.reservations?.[contract.id]?.[contract.good] ?? 0 : 0), 0);
  if (reserved > 0) return `Зарезервировано ${reserved} ед. · ждёт рейса`;
  if (contract.supplier) {
    const supplier = view.players.find(player => player.id === contract.supplier);
    return supplier ? `Поставщик · ${supplier.name}` : 'Поставщик назначен';
  }
  return contract.requestedSupplier ? 'Ждёт согласия поставщика' : 'Ищет поставщика';
}

export function factionBoardTasks(view: CampaignView) {
  const faction = view.player.faction;
  const world = view.world;
  const active = view.startedAt !== null && !view.ended;
  const contracts = active ? view.contracts
    .filter(contract => contract.faction === faction && contract.deadline > view.minute && contract.accepted < contract.quantity)
    .sort((a, b) => a.deadline - b.deadline)
    .map(contract => ({
      contract,
      status: contractStatus(view, contract),
      destination: view.warehouses.find(store => store.id === (contract.to ?? hubId(faction)))?.label,
    })) : [];
  const bids = new Map<Good, { good: Good; amount: number; lowest: number; highest: number }>();
  if (active && world) {
    for (const order of world.orders) {
      if (order.faction !== faction || order.side !== 'bid' || order.amount <= 0) continue;
      const current = bids.get(order.good);
      if (current) {
        current.amount += order.amount;
        current.lowest = Math.min(current.lowest, order.price);
        current.highest = Math.max(current.highest, order.price);
      } else {
        bids.set(order.good, { good: order.good, amount: order.amount, lowest: order.price, highest: order.price });
      }
    }
  }
  const rival = FACTIONS.find(entry => entry !== faction)!;
  const operations = active && world ? world.sectors.flatMap(sector => {
    const presence = world.front?.sectors[sector.id];
    const alliedUnits = presence?.units[faction] ?? 0;
    const rivalUnits = presence?.units[rival] ?? 0;
    const marches = world.front?.marches.filter(march => march.sector === sector.id) ?? [];
    const incoming = marches.filter(march => march.faction === faction).reduce((total, march) => total + march.quantity, 0);
    const threat = sector.owner === faction && (rivalUnits > 0 || marches.some(march => march.faction === rival));
    const outpost = world.operations.some(operation => operation.faction === faction && operation.sector === sector.id);
    if (!alliedUnits && !incoming && !threat && !outpost) return [];
    const reachable = sector.owner === faction || world.sectors.some(entry => entry.owner === faction && neighbors(entry, sector) === 1);
    const available = reachable ? frontDeploymentSources(view, view.player, sector.id)
      .reduce((total, store) => total + (store.stock.drone ?? 0), 0) : 0;
    const status = !reachable ? 'Путь отрезан' : alliedUnits && rivalUnits ? 'Сектор оспаривается'
      : threat ? 'Под угрозой' : presence?.claim?.faction === faction ? 'Идёт удержание' : alliedUnits ? 'Гарнизон на позиции'
        : incoming ? 'Техника направляется в сектор' : 'Плацдарм открыт';
    return [{ sector, status, alliedUnits, rivalUnits, incoming, available }];
  }) : [];
  return {
    contracts,
    bids: [...bids.values()].sort((a, b) => ITEM_LABELS[a.good].localeCompare(ITEM_LABELS[b.good], 'ru')),
    operations,
  };
}

function time(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  if (hours && minutes%60===0) return hours+' ч';
  return `${hours ? hours + ' ч ' : ''}${minutes % 60} мин`;
}

export function storageKey(view: CampaignView, mode: CampaignMode): string {
  return `room-factory:board-read:${mode}:${view.player.id}:${view.player.faction}:${view.world?.season ?? 0}:${view.startedAt ?? 'lobby'}`;
}

function clearPreviousSeasons(view: CampaignView, mode: CampaignMode): void {
  const season = view.world?.season ?? 0;
  if (season < 2) return;
  const prefixes = [mode + ':', ''].map(prefix => 'room-factory:board-read:' + prefix + view.player.id + ':');
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (!key) continue;
      const prefix = prefixes.find(value => key.startsWith(value));
      if (!prefix) continue;
      const [side, previous] = key.slice(prefix.length).split(':');
      if (FACTIONS.some(faction => faction === side) && Number(previous) < season) localStorage.removeItem(key);
    }
  } catch { /* Storage is optional. Read markers are scoped even when deletion fails. */ }
}

function loadMarker(key: string): ReadMarker | null {
  try {
    const marker: ReadMarker | null = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (marker?.point && !validPoint(marker.point)) delete marker.point;
    return marker && Number.isSafeInteger(marker.minute) && marker.minute >= 0
      && Array.isArray(marker.events) && marker.events.every(event => typeof event === 'string') ? marker : null;
  } catch {
    return null;
  }
}

export function mountFactionBoard(root: HTMLElement, summary:HTMLElement, mode:CampaignMode): (view: CampaignView) => void {
  summary.innerHTML = `<details><summary><b>Пока вас не было</b><span></span></summary>
    <div class="return-links"></div>
    <details class="return-more"><summary></summary><div class="return-links"></div></details>
    <div class="campaign-row"><button type="button" class="btn btn--small">Прочитано</button>
    <a class="btn btn--small" href="#tasks">Все задачи</a></div>
    <small>Точка чтения хранится в этом браузере.</small></details>`;
  const panel = summary.querySelector('details')!;
  const more = summary.querySelector<HTMLDetailsElement>('.return-more')!;
  let returning = false;
  document.addEventListener('visibilitychange',()=>{
    if (document.hidden) returning = true;
  });
  let previousLinks = '';
  let previousExtra = '';
  let sessionOnly = false;
  root.innerHTML = `<h2>Задачи фракции</h2>
    <div class="campaign-row"><a href="#production" class="btn">Выпуск и склад завода</a></div>
    <div id="board-votes"></div>
    <div id="board-supply"></div>
    <div id="board-municipal"></div>
    <div id="board-tasks"></div>
    <h3>Последние изменения</h3>
    <div class="campaign-row">
      <button id="board-read" class="btn btn--small" type="button">Отметить прочитанным</button>
      <a href="#journal" class="btn btn--small">Вся хроника</a>
    </div>
    <div id="board-events"></div>`;
  const tasks = root.querySelector<HTMLElement>('#board-tasks')!;
  const events = root.querySelector<HTMLElement>('#board-events')!;
  const markRead = root.querySelector<HTMLButtonElement>('#board-read')!;
  let latest: CampaignView | undefined;
  let key = '';
  let marker: ReadMarker | null = null;
  let taskMarkup = '';
  let eventMarkup = '';

  function drawEvents(view: CampaignView): void {
    const unread = unreadBoardEvents(view, marker);
    const point = marker?.point;
    const rows = point && !view.catchUpTo ? returnRows(view,point) : [];
    if (!view.catchUpTo && !rows.length && unread.length && !marker?.initial && point && view.minute>=point.minute)
      rows.push({label:'Новые события в хронике · '+unread.length,href:'#journal/events'});
    summary.hidden = !rows.length;
    markRead.disabled = !!view.catchUpTo || (!unread.length && !rows.length && point?.minute===view.minute);
    if (!view.catchUpTo && point) {
      const elapsed = view.minute-point.minute;
      panel.querySelector('summary span')!.textContent = (elapsed>0 ? 'За '+time(elapsed)+' · ' : '') + rows.length;
      if (!rows.length) panel.open = more.open = false;
      if (returning) {
        panel.open = !!rows.length && (elapsed>0 || !marker?.initial);
        returning = false;
      }
      const main = returnLinks(rows.slice(0,4));
      const extra = returnLinks(rows.slice(4));
      if (previousLinks!==main) panel.querySelector('.return-links')!.innerHTML = previousLinks = main;
      if (previousExtra!==extra) more.querySelector('.return-links')!.innerHTML = previousExtra = extra;
      more.hidden = !extra;
      more.querySelector('summary')!.textContent = 'Остальные изменения · '+Math.max(0,rows.length-4);
    }
    const list = unread.slice(-8).reverse().map(event => `<li><time>${time(event.minute)}</time><span>${safe(event.message)}</span></li>`).join('');
    const markup = list ? `<ol class="campaign-events">${list}</ol>${unread.length > 8 ? `<p>Показано 8 из ${unread.length} доступных событий.</p>` : ''}`
      : '<p>Новых событий нет.</p>';
    if (eventMarkup === markup) return;
    eventMarkup = markup;
    events.innerHTML = markup;
  }

  function store(next:ReadMarker) {
    const saved = loadMarker(key);
    const before = saved?.point;
    const after = next.point!;
    if (before && (before.sequence>after.sequence || before.minute>after.minute ||
      before.sequence===after.sequence && before.minute===after.minute && (next.initial || saved!.events.length>next.events.length))) {
      marker = saved;
      return;
    }
    marker = next;
    try { localStorage.setItem(key, JSON.stringify(next)); } catch {
      sessionOnly = true;
      panel.querySelector('small')!.textContent = 'Хранилище недоступно. Точка чтения действует до закрытия страницы.';
    }
  }

  function acknowledge() {
    if (!latest || latest.catchUpTo) return;
    store(boardReadMarker(latest));
    panel.open = more.open = false;
    drawEvents(latest);
  }
  markRead.addEventListener('click',acknowledge);
  panel.querySelector('button')!.addEventListener('click',acknowledge);
  window.addEventListener('storage',event=>{
    if (!latest || event.key!==key || sessionOnly) return;
    marker = loadMarker(key);
    drawEvents(latest);
  });

  return view => {
    latest = view;
    const scope = storageKey(view,mode);
    if (key !== scope) {
      clearPreviousSeasons(view, mode);
      key = scope;
      sessionOnly = false;
      returning = true;
      panel.open = more.open = false;
      marker = loadMarker(key) ?? loadMarker(key.replace('board-read:'+mode+':','board-read:'));
    }
    // Establish a baseline once. No background poll acknowledges an event.
    if (!marker?.point && !view.catchUpTo && view.startedAt!==null) {
      store({...marker, minute:marker?.minute ?? 0, events:marker?.events ?? [], point:returnPoint(view), initial:true});
    }
    const waiting = waitingVotes(view, view.player);
    const urgent = root.querySelector<HTMLElement>('#board-votes')!;
    const links = waiting.length ? `<h3>Ждут вашего голоса · ${waiting.length}</h3>
      ${waiting.slice(0, 3).map(entry => `<a href="#votes/${encodeURIComponent(entry.id)}">
        <b>${entry.command.type === 'launch' ? 'Запуск сезона' : isNextSeasonCommand(entry.command) ? 'Новый сезон' : 'Осталось ' + (entry.expiresMinute - view.minute) + ' мин'}</b>
        ${safe(describe(entry, view))}</a>`).join('')}
      ${waiting.length > 3 ? '<a href="#votes">Все решения →</a>' : ''}` : '';
    if (urgent.innerHTML !== links) urgent.innerHTML = links;
    const factory = view.warehouses.find(store => store.id === factoryId(view.player.id));
    const shortage = root.querySelector<HTMLElement>('#board-supply')!;
    const needs = !view.world || !factory ? '' : (view.supplyNeeds ?? []).map(({ good, quantity }) => {
      const site = depositFor(view, good, factory);
      return `<article class="supply-need"><strong>Фракции нужно · ${ITEM_LABELS[good]} × ${quantity} на ближайшую партию</strong>
        <p>Свободного запаса нет. ${site ? site.owner === factory.faction ? 'Организуйте добычу и вывоз.' : 'Нужен доступ к месторождению.'
          : 'Организуйте производство и поставку на завод.'}</p>
        <a class="btn btn--small" href="${site ? '#territory/' + site.id : '#production'}">${site ? safe(site.name) + ' · на карте' : 'Проверить производство'}</a></article>`;
    }).join('');
    if (shortage.innerHTML !== needs) shortage.innerHTML = needs;
    const backlog = factionBoardTasks(view);
    const markup = view.startedAt === null ? '<p>Задачи появятся после запуска кампании.</p>'
      : view.ended ? '<p>Сезон завершён.</p>' : `
      <h3>Контракты</h3>
      <div class="campaign-warehouse-grid">${backlog.contracts.filter(({ contract }) => !contract.municipal || contract.supplier !== view.player.id).map(({ contract, status, destination }) => `<article>
        <h4>${safe(contract.id)} · ${ITEM_LABELS[contract.good]} × ${contract.quantity - contract.accepted}</h4>
        <p>${safe(status)} · ${time(contract.deadline - view.minute)} до срока</p>
        <p>${contract.price} кр./ед.${destination ? ' · ' + safe(destination) : ''}</p>
        <a class="btn btn--small" href="#market/${encodeURIComponent(contract.id)}">Открыть контракт</a>
      </article>`).join('') || '<p>Других открытых контрактов нет.</p>'}</div>
      <h3>Покупатели на бирже</h3>
      <div class="campaign-warehouse-grid">${backlog.bids.map(bid => `<article>
        <h4>${ITEM_LABELS[bid.good]} × ${bid.amount}</h4>
        <p>${bid.lowest === bid.highest ? bid.highest : `${bid.lowest}–${bid.highest}`} кр./ед. по открытым заявкам</p>
        <a class="btn btn--small" href="#exchange/${bid.good}">Открыть биржу</a>
      </article>`).join('') || '<p>Заявок на покупку нет.</p>'}</div>
      <h3>Положение на рубеже</h3>
      <div class="campaign-warehouse-grid">${backlog.operations.map(({ sector, status, alliedUnits, rivalUnits, incoming, available }) => `<article>
        <h4>${safe(sector.name)}</h4><p>${safe(status)}</p>
        <p>${[alliedUnits ? `На позиции ${alliedUnits}` : '', rivalUnits ? `У соперника ${rivalUnits}` : '',
          incoming ? `В пути ${incoming}` : '', `Доступно к отправке ${available}`].filter(Boolean).join(' · ')}</p>
        <a class="btn btn--small" href="#territory/${sector.id}">Открыть сектор</a>
      </article>`).join('') || '<p>Активных операций нет.</p>'}</div>`;
    if (markup !== taskMarkup) {
      const focusedLink = tasks.contains(document.activeElement) ? document.activeElement?.getAttribute('href') : null;
      tasks.innerHTML = markup;
      if (focusedLink) tasks.querySelector<HTMLElement>(`[href="${CSS.escape(focusedLink)}"]`)?.focus({ preventScroll: true });
      taskMarkup = markup;
    }
    drawEvents(view);
  };
}
