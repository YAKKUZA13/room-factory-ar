import { ITEM_LABELS } from '../core/recipes';
import { neighbors } from './content';
import { frontDeploymentSources } from './front';
import { VEHICLE_STATUS } from './frontier-map';
import { proposalStatus } from './governance';
import { FACTIONS, hubId, type CampaignView, type Contract, type Good } from './model';
import { safe } from './world-ui';

type BoardEvent = CampaignView['events'][number];
interface ReadMarker { minute: number; events: string[] }

function isFactionEvent(event: BoardEvent, view: CampaignView): boolean {
  return event.faction === null || event.faction === view.player.faction;
}

function eventKey(event: BoardEvent): string {
  return JSON.stringify([event.faction, event.message]);
}

export function boardReadMarker(view: CampaignView): ReadMarker {
  return { minute: view.minute, events: view.events.filter(event => isFactionEvent(event, view) && event.minute === view.minute).map(eventKey) };
}

export function unreadBoardEvents(view: CampaignView, marker: ReadMarker | null): BoardEvent[] {
  const remaining = new Map<string, number>();
  const cutoff = marker && marker.minute <= view.minute ? marker.minute : -1;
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
  if (vehicle) return vehicle.waitingFor || VEHICLE_STATUS[vehicle.phase];
  if (view.factionProposals?.some(proposal => proposal.faction === contract.faction && proposal.season === view.world?.season
    && proposal.command.type === 'route' && proposal.command.contract === contract.id && proposalStatus(proposal, view) === 'pending')) {
    return 'Рейс на голосовании';
  }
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
  return `${hours ? hours + ' ч ' : ''}${minutes % 60} мин`;
}

function storageKey(view: CampaignView): string {
  return `room-factory:board-read:${view.player.id}:${view.player.faction}:${view.world?.season ?? 0}:${view.startedAt ?? 'lobby'}`;
}

function loadMarker(key: string): ReadMarker | null {
  try {
    const marker: ReadMarker | null = JSON.parse(localStorage.getItem(key) ?? 'null');
    return marker && Number.isSafeInteger(marker.minute) && marker.minute >= 0
      && Array.isArray(marker.events) && marker.events.every(event => typeof event === 'string') ? marker : null;
  } catch {
    return null;
  }
}

export function mountFactionBoard(root: HTMLElement): (view: CampaignView) => void {
  root.innerHTML = `<h2>Задачи фракции</h2>
    <div class="campaign-row"><a href="#production" class="btn">Выпуск и склад завода</a></div>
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
    markRead.disabled = unread.length === 0;
    const list = unread.slice(-8).reverse().map(event => `<li><time>${time(event.minute)}</time><span>${safe(event.message)}</span></li>`).join('');
    const markup = list ? `<ol class="campaign-events">${list}</ol>${unread.length > 8 ? `<p>Показано 8 из ${unread.length} доступных событий.</p>` : ''}`
      : '<p>Новых событий нет.</p>';
    if (eventMarkup === markup) return;
    eventMarkup = markup;
    events.innerHTML = markup;
  }

  markRead.addEventListener('click', () => {
    if (!latest) return;
    marker = boardReadMarker(latest);
    try { localStorage.setItem(key, JSON.stringify(marker)); } catch { /* Keep the read marker for this session. */ }
    drawEvents(latest);
  });

  return view => {
    latest = view;
    const scope = storageKey(view);
    if (key !== scope) {
      key = scope;
      marker = loadMarker(key);
    }
    const backlog = factionBoardTasks(view);
    const markup = view.startedAt === null ? '<p>Задачи появятся после запуска кампании.</p>'
      : view.ended ? '<p>Сезон завершён.</p>' : `
      <h3>Контракты</h3>
      <div class="campaign-warehouse-grid">${backlog.contracts.map(({ contract, status, destination }) => `<article>
        <h4>${safe(contract.id)} · ${ITEM_LABELS[contract.good]} × ${contract.quantity - contract.accepted}</h4>
        <p>${safe(status)} · ${time(contract.deadline - view.minute)} до срока</p>
        <p>${contract.price} кр./ед.${destination ? ' · ' + safe(destination) : ''}</p>
        <a class="btn btn--small" href="#market/${encodeURIComponent(contract.id)}">Открыть контракт</a>
      </article>`).join('') || '<p>Открытых контрактов нет.</p>'}</div>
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
