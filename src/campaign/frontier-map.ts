import { ITEM_LABELS } from '../core/recipes';
import { FIELD_KIND, TRANSPORT } from './content';
import { canWithdrawCargo, PLOTS_PER_PARK } from './factory-sites';
import { createMapScene, mapIcon } from './map-scene';
import { cargoSize, factoryId, hubId, isGood, warehouseLoad, type CampaignCommand, type CampaignView, type Drone, type Good, type Inventory, type Warehouse } from './model';
import { municipalFreightBalance } from './municipal';
import { usesContractReservation } from './reservations';
import { departureBlock, estimateTrip, hasRoom, routeInRange } from './transport';
import { materialList, option, safe, sectorDetails } from './world-ui';

export const VEHICLE_STATUS: Record<Drone['phase'], string> = {
  idle: 'Готов к рейсу', pickup: 'Едет за грузом', outbound: 'Груз в пути', blocked: 'Ожидает разгрузки', returning: 'Возвращается',
  'return-blocked': 'Ожидает разгрузки обратного груза', repositioning: 'Меняет базу', charging: 'Заряжается', maintenance: 'На обслуживании',
};

type Stage = 'fleet' | 'from' | 'to' | 'cargo' | 'divert';
type CargoSide = 'cargo' | 'backhaul';
interface Draft { from: string | null; to: string | null; cargo: Inventory; backhaul: Inventory; repeat: boolean; threshold: string; contract: string }
const emptyDraft = (): Draft => ({ from: null, to: null, cargo: {}, backhaul: {}, repeat: false, threshold: '', contract: '' });

function stock(store: Warehouse): string {
  return `${store.projectModules?.length ? `<p>Установлено модулей · ${store.projectModules.length}</p>` : ''}
    <div class="frontier-stock-meter"><span>Склад</span><strong>${warehouseLoad(store)} / ${store.capacity}</strong></div>
    <meter min="0" max="${store.capacity}" value="${warehouseLoad(store)}" aria-label="Заполнение склада"></meter>
    <div class="frontier-stock">${Object.entries(store.stock).filter(([, count]) => count > 0).sort((a, b) => b[1] - a[1]).slice(0, 10)
      .map(([item, count]) => `<span>${safe(ITEM_LABELS[item as Good])}<b>${count}</b></span>`).join('') || '<span>Нет свободных товаров</span>'}</div>
    ${Object.entries(store.reservations ?? {}).map(([id, cargo]) => `<article class="frontier-reservation" aria-label="Зарезервированный груз">
      ${mapIcon('depot')}<div><strong>${safe(materialList(cargo))}</strong><small>Резерв · ${safe(id)}</small></div></article>`).join('')}`;
}

export function mountFrontierMap(host: HTMLElement, dispatch: (command: CampaignCommand) => Promise<boolean | 'proposal'>) {
  host.className = 'frontier-map';
  host.innerHTML = `<div class="frontier-stage"></div>
    <aside class="frontier-sidebar" aria-label="Командный планшет">
      <div class="frontier-sidebar-tabs" role="group" aria-label="Режим планшета">
        <button type="button" data-map-mode="territory">Сектор</button><button type="button" data-map-mode="logistics">Диспетчерская</button>
      </div>
      <div class="frontier-context"></div>
      <div class="frontier-feedback" role="status" hidden></div>
    </aside>`;
  const context = host.querySelector<HTMLElement>('.frontier-context')!;
  const feedback = host.querySelector<HTMLElement>('.frontier-feedback')!;
  const sidebar = host.querySelector<HTMLElement>('.frontier-sidebar')!;
  let view: CampaignView | undefined;
  let sector = -1;
  let depot: string | null = null;
  let drone: string | null = null;
  let mode = 'territory';
  let stage: Stage = 'fleet';
  let draft = emptyDraft();
  let locked = false;
  let lastMarkup = '';
  let lastSeason: number | undefined;
  let advancedOpen = false;
  let storeSearch = '';
  const cargoPick: Record<CargoSide, string> = { cargo: '', backhaul: '' };
  const scene = createMapScene(host.querySelector<HTMLElement>('.frontier-stage')!, data => {
    if (!view) return;
    if (data.aircraft) selectDrone(data.aircraft);
    else if (data.depot) selectStore(data.depot);
    else if (data.locate && stage === 'fleet') selectStore(data.locate);
    else if (data.region !== undefined || data.locate) {
      sector = data.locate ? storeFor(data.locate)!.sector : Number(data.region);
      depot = null;
      storeSearch = '';
      draw();
    }
    else if (data.sector !== undefined) {
      sector = Number(data.sector);
      depot = null;
      storeSearch = '';
      if (stage === 'from' || stage === 'to' || stage === 'divert') {
        const choices = view.warehouses.filter(store => store.sector === sector && routeStoreAllowed(store));
        if (choices.length === 1) selectStore(choices[0]!.id);
        else if (!choices.length) setFeedback('В этом секторе нет доступного склада.');
        else setFeedback('Выберите один из складов сектора.');
      } else {
        mode = 'territory';
      }
      draw();
    }
  });

  function setFeedback(message: string): void {
    feedback.hidden = !message;
    feedback.textContent = message;
  }

  function storeFor(id: string | null): Warehouse | undefined {
    return view?.warehouses.find(store => store.id === id);
  }

  function vehicleFor(): Drone | undefined {
    return view?.drones.find(vehicle => vehicle.id === drone);
  }

  function selectDrone(id: string): void {
    drone = id;
    mode = 'logistics';
    stage = 'fleet';
    draft = emptyDraft();
    advancedOpen = false;
    const vehicle = vehicleFor();
    const location = storeFor(vehicle?.flight?.at(-1)?.warehouse ?? vehicle?.home ?? null);
    if (location) sector = location.sector;
    depot = null;
    setFeedback('');
    draw();
  }

  function selectStore(id: string): void {
    const location = storeFor(id);
    if (!location) return;
    if (stage === 'from' && !canWithdraw(location)) {
      setFeedback('С личного склада отправляет его владелец. Можно оформить прямой заказ.');
      return;
    }
    depot = id;
    sector = location.sector;
    storeSearch = '';
    setFeedback('');
    if (stage === 'from') {
      draft.from = id;
      draft.to = id === draft.to ? null : draft.to;
      draft.cargo = {};
      draft.backhaul = {};
      draft.contract = '';
      cargoPick.cargo = '';
      cargoPick.backhaul = '';
      stage = draft.to ? 'cargo' : 'to';
    } else if (stage === 'to' && id !== draft.from) {
      draft.to = id;
      draft.backhaul = {};
      draft.contract = '';
      cargoPick.backhaul = '';
      stage = 'cargo';
    } else if (stage === 'divert') {
      void submit({ type: 'divert', drone: drone!, to: id }, 'Транспорт перенаправлен.');
    } else if (stage === 'fleet') {
      mode = 'territory';
    }
    draw();
  }

  function openLogistics(id?: string): void {
    if (id) selectDrone(id);
    else {
      mode = 'logistics';
      draw();
    }
  }

  function openSector(id: number, storeId?: string): void {
    const target = view?.world?.sectors.find(entry => entry.id === id);
    if (!target) return;
    sector = target.id;
    depot = storeId && storeFor(storeId)?.sector === sector ? storeId : null;
    drone = null;
    mode = 'territory';
    stage = 'fleet';
    draft = emptyDraft();
    storeSearch = '';
    setFeedback('');
    draw();
    scene.focusSector(target, depot);
  }

  function pickStage(next: Stage): void {
    mode = 'logistics';
    stage = next;
    storeSearch = '';
    setFeedback('');
    draw();
  }

  function canWithdraw(store: Warehouse): boolean {
    return canWithdrawCargo(store, view!.player.id);
  }

  function routeStoreAllowed(store: Warehouse): boolean {
    return stage === 'from' ? canWithdraw(store) : stage !== 'to' || store.id !== draft.from;
  }

  function storeList(): string {
    const stores = view!.warehouses.filter(store => mode === 'territory' || routeStoreAllowed(store));
    const query = storeSearch.trim().toLocaleLowerCase('ru');
    const results = stores.filter(store => query ? store.label.toLocaleLowerCase('ru').includes(query) : store.sector === sector);
    if (!results.length) return '<p>Здесь нет подходящих складов.</p>';
    return results.slice(0, 12).map(store => `<button type="button" data-map-store="${safe(store.id)}" aria-pressed="${store.id === depot}">
      ${mapIcon('depot')} <span>${safe(store.label)}${store.plot === undefined ? '' : `<small>Промпарк ${Math.floor(store.plot / PLOTS_PER_PARK) + 1}</small>`}</span>
      <b>${warehouseLoad(store)}/${store.capacity}</b></button>`).join('')
      + (results.length > 12 ? `<small>Показано 12 из ${results.length}. Уточните поиск или приблизьте карту.</small>` : '');
  }

  function storePicker(): string {
    return `<label class="frontier-store-search">Поиск по складам фракции
      <input type="search" name="map-store-search" value="${safe(storeSearch)}"></label>
      <div class="frontier-local-depots" data-map-search-results>${storeList()}</div>`;
  }

  function pane(): string {
    if (!view?.world) return '';
    const selected = view.world.sectors.find(entry => entry.id === sector) ?? view.world.sectors.find(entry => entry.kind === 'base' && entry.owner === view!.player.faction)!;
    sector = selected.id;
    if (mode === 'territory') {
      const currentDepot = storeFor(depot);
      const owner = currentDepot && view.players.find(member => factoryId(member.id) === currentDepot.id);
      return `<div class="frontier-kicker"><span>${FIELD_KIND[selected.kind]}</span><span>Q${selected.q} / R${selected.r}</span></div>
        ${sectorDetails(view, selected)}
        ${view.rivalFactories[sector] ? `<p>Заводов другой фракции · ${view.rivalFactories[sector]}</p>` : ''}
        ${selected.owner === view.player.faction || view.warehouses.some(store => store.sector === sector) ? storePicker() : ''}
        ${currentDepot ? `${stock(currentDepot)}${view.startedAt !== null && !view.ended ? `<div class="campaign-row">
          ${canWithdraw(currentDepot) ? '<button type="button" class="btn btn--primary" data-map-action="send-from">Отправить груз</button>'
            : owner ? `<a class="btn btn--primary" href="#market" data-order-supplier="${safe(owner.id)}">Заказать у завода</a>` : ''}
          <button type="button" class="btn" data-map-action="send-to">Привезти груз</button>
          ${currentDepot.park !== undefined ? `<a class="btn" href="#exchange" data-market-depot="${safe(currentDepot.id)}">Рынок промпарка</a>` : ''}</div>` : ''}` : ''}`;
    }
    const vehicle = vehicleFor();
    const active = view.startedAt !== null && !view.ended;
    if (stage === 'fleet' || !vehicle) {
      if (vehicle) {
        const from = storeFor(vehicle.route?.from ?? vehicle.flight?.[0]?.warehouse ?? null);
        const to = storeFor(vehicle.route?.to ?? vehicle.flight?.at(-1)?.warehouse ?? null);
        const eta = Math.max(0, vehicle.until - view.minute);
        const canDivert = vehicle.phase === 'blocked' || vehicle.phase === 'return-blocked';
        return `<button type="button" class="frontier-back" data-map-action="all-fleet">← Флот</button>
          <div class="frontier-vehicle-name">${mapIcon(vehicle.vehicle === 'train' ? 'train' : 'drone')}<h3>${safe(vehicle.id)}</h3></div>
          <p class="frontier-state">${vehicle.phase === 'idle' && vehicle.route ? 'В очереди' : VEHICLE_STATUS[vehicle.phase]}${eta ? ` · ${eta} мин` : ''}</p>
          ${vehicle.waitingFor ? `<p class="frontier-warning">${safe(vehicle.waitingFor)}</p>` : ''}
          ${from && to ? `<p>${safe(from.label)} → ${safe(to.label)}</p>` : ''}
          ${cargoSize(vehicle.cargo) ? `<p>${safe(materialList(vehicle.cargo))}</p>` : ''}
          ${active && vehicle.phase === 'idle' && !vehicle.route ? '<button type="button" class="btn btn--primary" data-map-action="plan">Спланировать рейс</button>' : ''}
          ${active && canDivert ? '<button type="button" class="btn btn--primary" data-map-action="divert">Выбрать другой склад</button>' : ''}
          ${active && vehicle.route && (vehicle.route.repeat || vehicle.phase === 'idle' || vehicle.phase === 'pickup') ? `<button type="button" class="btn" data-map-action="cancel-route">${vehicle.phase === 'idle' || vehicle.phase === 'pickup' ? 'Отменить забор груза' : 'Остановить повторы'}</button>` : ''}`;
      }
      return `<h3>Транспорт</h3>${!active ? '<p>Рейсы доступны в активном сезоне.</p>' : ''}
        <div class="frontier-roster">${view.drones.map(entry => `<button type="button" data-map-drone="${safe(entry.id)}">
          ${mapIcon(entry.vehicle === 'train' ? 'train' : 'drone')}<span><strong>${safe(entry.id)}</strong><small>${entry.waitingFor ? 'В очереди' : VEHICLE_STATUS[entry.phase]}</small></span>
          <b>${TRANSPORT[entry.vehicle ?? 'cargo'][1]} ед.</b></button>`).join('') || '<p>Флот пуст.</p>'}</div>`;
    }
    const from = storeFor(draft.from);
    const to = storeFor(draft.to);
    const slots = TRANSPORT[vehicle.vehicle ?? 'cargo'][1];
    const title = stage === 'from' ? 'Где забрать груз?' : stage === 'to' ? 'Куда доставить?' : stage === 'divert' ? 'Куда перенаправить?' : 'Груз рейса';
    const route = `<div class="frontier-itinerary"><button type="button" data-map-action="from"><i>1</i> ${from ? safe(from.label) : 'Отправление'}</button>
      <button type="button" data-map-action="to" ${from ? '' : 'disabled'}><i>2</i> ${to ? safe(to.label) : 'Назначение'}</button></div>`;
    return `<button type="button" class="frontier-back" data-map-action="cancel-draft">← ${safe(vehicle.id)}</button>
      <h3>${title}</h3>
      ${stage === 'divert' ? '' : route}
      ${stage !== 'cargo' ? storePicker() : ''}
      ${stage === 'cargo' && from && to ? cargoPane(from, to, vehicle, slots) : ''}`;
  }

  function cargoPane(from: Warehouse, to: Warehouse, vehicle: Drone, slots: number): string {
    const state = view!;
    const quote = estimateTrip(state, vehicle, from, to);
    const inRange = quote.inRange;
    const amount = cargoSize(draft.cargo);
    const threshold = draft.threshold ? Number(draft.threshold) : null;
    const contracts = state.contracts.filter(contract => from.id === factoryId(state.player.id) && contract.to !== from.id
      && contract.buyer !== state.player.id && (!contract.supplier || contract.supplier === state.player.id)
      && (!usesContractReservation(contract) || contract.supplier === state.player.id && from.reservations?.[contract.id])
      && contract.deadline > state.minute && contract.accepted < contract.quantity && (contract.to ?? hubId(state.player.faction)) === to.id);
    const direct = contracts.find(contract => contract.id === draft.contract && usesContractReservation(contract));
    const credits = direct?.municipal ? municipalFreightBalance(direct.municipal) : direct ? Infinity : state.player.factory.credits;
    const warning = departureBlock(state, vehicle, from, to, draft.cargo, credits, threshold, direct?.id);
    const breakdown = quote.surcharges.map(({ label, credits }) => `<li>${safe(label)} <b>+${credits} кр.</b></li>`).join('');
    return `<div class="frontier-quote">${quote.connected ? `<span><b>${quote.minutes}</b> мин</span><span><b>${quote.fee}</b> кр.</span>
      ${quote.fuel ? `<span><b>${quote.fuel}</b> топл.</span>` : ''}` : '<span>Маршрут недоступен</span>'}<span><b data-cargo-total>${amount}/${slots}</b> груз</span></div>
      ${breakdown ? `<ul class="frontier-quote-breakdown" aria-label="Расчёт цены рейса"><li>Базовый тариф <b>${quote.baseFee} кр.</b></li>${breakdown}</ul>` : ''}
      <form class="frontier-manifest">
        ${contracts.length ? `<label>Контракт<select name="contract" aria-label="Контракт"><option value="">Без контракта</option>
          ${contracts.map(contract => option(contract.id, `${contract.id} · ${ITEM_LABELS[contract.good]}`)).join('')}</select></label>` : ''}
        ${cargoRows('cargo', direct ? from.reservations?.[direct.id] ?? {} : from.stock, slots)}
        ${direct ? `<p>${direct.municipal ? 'Перевозку оплачивает муниципалитет.' : 'Перевозку оплачивает заказчик.'} В рейс идёт зарезервированная партия.</p>` : `<details data-map-options ${advancedOpen ? 'open' : ''}><summary>Обратный груз и условия</summary>
          ${canWithdraw(to) ? cargoRows('backhaul', to.stock, slots) : ''}
          <label><input type="checkbox" name="repeat" ${draft.repeat ? 'checked' : ''}> Повторять маршрут</label>
          <label>Вылет при запасе батарей ниже <input name="threshold" type="number" min="1" max="2048" placeholder="Любой" value="${safe(draft.threshold)}"></label>
        </details>`}
        <p class="frontier-warning" data-departure-warning ${(amount || !inRange) && warning ? '' : 'hidden'}>${warning ? safe(warning) : ''}</p>
        <p class="frontier-warning" data-arrival-warning ${amount && !hasRoom(to, draft.cargo) ? '' : 'hidden'}>В пункте назначения сейчас мало места. Борт будет ждать разгрузки.</p>
        <button type="submit" class="btn btn--primary" data-dispatch-button ${amount && inRange && !locked ? '' : 'disabled'}>${locked ? 'Подтверждение…' : warning ? 'Поставить рейс в очередь' : 'Отправить транспорт'}</button>
      </form>`;
  }

  function cargoRows(side: CargoSide, inventory: Inventory, slots: number): string {
    const entries = Object.entries(draft[side]);
    const choices = Object.entries(inventory).filter(([, count]) => count > 0).sort((a, b) => b[1] - a[1]);
    return `<div class="frontier-cargo" data-cargo-side="${side}">
      ${entries.map(([key, count]) => `<div class="frontier-cargo-row"><span>${ITEM_LABELS[key as Good]}</span>
        <input name="cargo-count" data-good="${key}" aria-label="Количество: ${ITEM_LABELS[key as Good]}" type="number" min="1" max="${slots}" value="${count}" required>
        <button type="button" aria-label="Убрать ${ITEM_LABELS[key as Good]}" data-map-remove="${key}">×</button></div>`).join('')}
      <div class="frontier-cargo-row add-cargo"><select aria-label="${side === 'cargo' ? 'Товар к отправке' : 'Обратный товар'}" name="cargo-item">
        <option value="">${choices.length ? 'Материал со склада' : 'Склад пуст'}</option>
        ${choices.map(([key, count]) => option(key, `${ITEM_LABELS[key as Good]} · ${count}`)).join('')}</select>
        <button type="button" aria-label="${side === 'cargo' ? 'Добавить груз' : 'Добавить обратный груз'}" data-map-action="add-cargo" ${choices.length ? '' : 'disabled'}>+</button></div>
    </div>`;
  }

  function refreshCargoSummary(): void {
    const total = context.querySelector<HTMLElement>('[data-cargo-total]');
    const from = storeFor(draft.from);
    const to = storeFor(draft.to);
    const vehicle = vehicleFor();
    if (!total || !from || !to || !vehicle || !view || stage !== 'cargo') return;
    const capacity = TRANSPORT[vehicle.vehicle ?? 'cargo'][1];
    const amount = cargoSize(draft.cargo);
    const direct = view.contracts.find(contract => contract.id === draft.contract && usesContractReservation(contract));
    const credits = direct?.municipal ? municipalFreightBalance(direct.municipal) : direct ? Infinity : view.player.factory.credits;
    const oversize = amount > Math.min(capacity, to.capacity) || cargoSize(draft.backhaul) > Math.min(capacity, from.capacity);
    total.textContent = `${amount}/${capacity}`;
    const blocker = oversize ? 'Превышена вместимость транспорта или склада.'
      : departureBlock(view, vehicle, from, to, draft.cargo, credits,
        draft.threshold ? Number(draft.threshold) : null, direct?.id);
    const warning = context.querySelector<HTMLElement>('[data-departure-warning]')!;
    const inRange = routeInRange(view, vehicle, from, to);
    warning.hidden = (!amount && inRange) || !blocker;
    warning.textContent = blocker ?? '';
    context.querySelector<HTMLElement>('[data-arrival-warning]')!.hidden = !amount || oversize || hasRoom(to, draft.cargo);
    const submit = context.querySelector<HTMLButtonElement>('[data-dispatch-button]')!;
    submit.disabled = !amount || oversize || locked || !inRange;
    submit.textContent = locked ? 'Подтверждение…' : blocker ? 'Поставить рейс в очередь' : 'Отправить транспорт';
  }

  function draw(): void {
    if (!view?.world) return;
    const result = pane();
    if (lastMarkup !== result) {
      const current = document.activeElement;
      if (current instanceof HTMLInputElement && context.contains(current) && current.name === 'map-store-search'
        && result.includes('data-map-search-results')) {
        context.querySelector('[data-map-search-results]')!.innerHTML = storeList();
        scene.update(view, { sector, depot, drone, from: draft.from, to: draft.to });
        return;
      }
      const focused = current instanceof HTMLInputElement && context.contains(current) && current.name === 'cargo-count'
        ? { good: current.dataset.good, side: current.closest<HTMLElement>('[data-cargo-side]')?.dataset.cargoSide } : null;
      if (focused && current instanceof HTMLInputElement) {
        // Keep the active quantity editing session intact while the server refreshes stocks.
        refreshCargoSummary();
        scene.update(view, { sector, depot, drone, from: draft.from, to: draft.to });
        return;
      }
      const unitDrafts = Array.from(context.querySelectorAll<HTMLFormElement>('.frontier-unit-form'), form => {
        const data = new FormData(form);
        return {
          action: form.dataset.worldForm, sector: data.get('sector'), warehouse: data.get('from') ?? data.get('to'),
          quantity: String(data.get('quantity') ?? '1'),
          focused: form.contains(current) && current instanceof HTMLElement ? current.getAttribute('name') : null,
        };
      });
      lastMarkup = result;
      context.innerHTML = result;
      for (const form of context.querySelectorAll<HTMLFormElement>('.frontier-unit-form')) {
        const nextSector = new FormData(form).get('sector');
        const saved = unitDrafts.find(draft => draft.action === form.dataset.worldForm && draft.sector === nextSector);
        if (!saved) continue;
        const warehouse = form.querySelector<HTMLSelectElement>('select')!;
        const quantity = form.querySelector<HTMLInputElement>('[name=quantity]')!;
        if ([...warehouse.options].some(option => option.value === saved.warehouse)) warehouse.value = String(saved.warehouse);
        quantity.max = warehouse.selectedOptions[0]!.dataset.unitCapacity!;
        quantity.value = Number(saved.quantity) > Number(quantity.max) ? quantity.max : saved.quantity;
        if (saved.focused) form.querySelector<HTMLElement>(`[name="${CSS.escape(saved.focused)}"]`)?.focus({ preventScroll: true });
      }
      for (const side of ['cargo', 'backhaul'] as const) {
        const select = context.querySelector<HTMLSelectElement>(`[data-cargo-side="${side}"] select`);
        if (select) select.value = cargoPick[side];
      }
      const contract = context.querySelector<HTMLSelectElement>('[name=contract]');
      if (contract) contract.value = draft.contract;
    }
    for (const tab of sidebar.querySelectorAll<HTMLButtonElement>('[data-map-mode]')) {
      tab.setAttribute('aria-pressed', String(tab.dataset.mapMode === mode));
    }
    refreshCargoSummary();
    scene.update(view, { sector, depot, drone, from: draft.from, to: draft.to });
  }

  async function submit(command: CampaignCommand, confirmation: string): Promise<void> {
    if (locked) return;
    locked = true;
    draw();
    try {
      const ok = await dispatch(command);
      if (ok) {
        stage = 'fleet';
        draft = emptyDraft();
        setFeedback(ok === 'proposal' ? 'Задание ждёт решения фракции.' : confirmation);
      }
    } finally {
      locked = false;
      draw();
    }
  }

  host.addEventListener('click', event => {
    const button = (event.target as Element).closest<HTMLButtonElement>('button');
    if (!button) return;
    const { mapMode, mapDrone, mapStore, mapAction, mapRemove } = button.dataset;
    if (mapMode) { mode = mapMode; if (mode === 'territory') stage = 'fleet'; draw(); }
    else if (mapDrone) selectDrone(mapDrone);
    else if (mapStore) selectStore(mapStore);
    else if (mapRemove && isGood(mapRemove)) {
      const side = button.closest<HTMLElement>('[data-cargo-side]')!.dataset.cargoSide as CargoSide;
      delete draft[side][mapRemove];
      draw();
    } else if (mapAction === 'all-fleet') { drone = null; pickStage('fleet'); }
    else if (mapAction === 'cancel-draft') { draft = emptyDraft(); pickStage('fleet'); }
    else if (mapAction === 'send-from' || mapAction === 'send-to') {
      const available = view?.drones.find(entry => entry.phase === 'idle' && !entry.route);
      if (!available || view?.startedAt === null || view?.ended) { setFeedback('Нет свободного транспорта для нового рейса.'); return; }
      drone = available.id;
      draft = mapAction === 'send-from' ? { ...emptyDraft(), from: depot } : { ...emptyDraft(), to: depot };
      pickStage(mapAction === 'send-from' ? 'to' : 'from');
    } else if (mapAction === 'plan') { draft = emptyDraft(); pickStage('from'); }
    else if (mapAction === 'from' || mapAction === 'to' || mapAction === 'divert') pickStage(mapAction);
    else if (mapAction === 'cancel-route' && drone) void submit({ type: 'cancel-route', drone }, 'Маршрут обновлён.');
    else if (mapAction === 'add-cargo') {
      const group = button.closest<HTMLElement>('[data-cargo-side]')!;
      const side = group.dataset.cargoSide as CargoSide;
      const select = group.querySelector<HTMLSelectElement>('select')!;
      const item = select.value;
      if (!isGood(item)) { setFeedback('Выберите материал.'); return; }
      draft[side][item] ??= 1;
      cargoPick[side] = item;
      setFeedback('');
      draw();
      context.querySelector<HTMLInputElement>(`[data-cargo-side="${side}"] [data-good="${item}"]`)?.focus();
    }
  });
  host.addEventListener('input', event => {
    const input = event.target as HTMLInputElement;
    if (input.name === 'map-store-search') {
      storeSearch = input.value;
      context.querySelector('[data-map-search-results]')!.innerHTML = storeList();
    } else if (input.name === 'cargo-count' && isGood(input.dataset.good) && input.checkValidity()) {
      draft[input.closest<HTMLElement>('[data-cargo-side]')!.dataset.cargoSide as CargoSide][input.dataset.good] = Number(input.value);
      refreshCargoSummary();
    } else if (input.name === 'threshold') {
      draft.threshold = input.value;
      refreshCargoSummary();
    }
  });
  host.addEventListener('change', event => {
    const element = event.target as HTMLInputElement;
    if (element.name === 'cargo-item') cargoPick[element.closest<HTMLElement>('[data-cargo-side]')!.dataset.cargoSide as CargoSide] = element.value;
    else if (element.name === 'repeat') draft.repeat = element.checked;
    else if (element.name === 'contract') {
      const previous = view?.contracts.find(contract => contract.id === draft.contract && usesContractReservation(contract));
      draft.contract = element.value;
      const direct = view?.contracts.find(contract => contract.id === draft.contract && usesContractReservation(contract));
      if (direct || previous) {
        draft.cargo = {};
        draft.backhaul = {};
        draft.repeat = false;
        draft.threshold = '';
        const store = storeFor(draft.from);
        const vehicle = vehicleFor();
        if (direct && store && vehicle) {
          draft.cargo[direct.good] = Math.min(store.reservations?.[direct.id]?.[direct.good] ?? 0, TRANSPORT[vehicle.vehicle ?? 'cargo'][1]);
        }
        draw();
      }
    }
  });
  host.addEventListener('toggle', event => {
    if ((event.target as HTMLElement).hasAttribute('data-map-options')) advancedOpen = (event.target as HTMLDetailsElement).open;
  }, true);
  host.addEventListener('submit', event => {
    const form = event.target as HTMLFormElement;
    if (!form.matches('.frontier-manifest')) return;
    event.preventDefault();
    if (!drone || !draft.from || !draft.to) return;
    const data = new FormData(form);
    const vehicle = vehicleFor();
    if (!vehicle) return;
    for (const input of form.querySelectorAll<HTMLInputElement>('[data-good]')) {
      const good = input.dataset.good;
      if (isGood(good)) draft[input.closest<HTMLElement>('[data-cargo-side]')!.dataset.cargoSide as CargoSide][good] = Number(input.value);
    }
    const capacity = TRANSPORT[vehicle.vehicle ?? 'cargo'][1];
    if (cargoSize(draft.cargo) > Math.min(capacity, storeFor(draft.to)?.capacity ?? 0)
      || cargoSize(draft.backhaul) > Math.min(capacity, storeFor(draft.from)?.capacity ?? 0)) {
      setFeedback('Груз превышает вместимость транспорта или склада.');
      return;
    }
    void submit({ type: 'route', drone, from: draft.from, to: draft.to, cargo: { ...draft.cargo }, backhaul: { ...draft.backhaul },
      repeat: data.has('repeat'), batteryBelow: Number(data.get('threshold')) || null, contract: String(data.get('contract') || '') || null },
    'Маршрут назначен. Состояние рейса отображается на карте.');
  });
  return {
    update(latest: CampaignView) {
      if (lastSeason !== undefined && lastSeason !== latest.world?.season) {
        draft = emptyDraft(); drone = null; depot = null; stage = 'fleet'; setFeedback('');
      }
      if (lastSeason !== latest.world?.season) {
        const personal = latest.warehouses.find(store => store.id === factoryId(latest.player.id));
        depot = personal?.id ?? null;
        sector = personal?.sector ?? -1;
        mode = 'territory';
      }
      lastSeason = latest.world?.season;
      view = latest;
      draw();
    },
    openLogistics,
    openSector,
  };
}
