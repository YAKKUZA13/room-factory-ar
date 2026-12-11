import '../styles/campaign.css';
import { ITEM_LABELS, recipeOf } from '../core/recipes';
import { getEnergyStats } from '../core/economy';
import { emptyContribution, type ContributionTotals } from './contribution';
import { factoryOutputInLastHour, specializationBenefit, starterObjective } from './factory';
import { CARGO_COMPONENTS, EQUIPMENT, TRANSPORT, type EquipmentId } from './content';
import { mountWorldUi } from './world-ui';
import { mountFactionBoard } from './board';
import { mountGovernanceUi } from './governance-ui';
import { matchingProposal, requiresFactionVote } from './governance';
import { mountFrontierMap, VEHICLE_STATUS } from './frontier-map';
import { mapIcon } from './map-scene';
import { campaignSetupRequired, newPasswordMinimum, passwordMaximum } from './auth';
import { campaignIdentity, campaignKey, campaignStatus, campaignUrl, CampaignRequestError, isStaleCampaignView,
  join, login, logoutCampaign, multiplayerCampaign, register, saveCampaignKey, setCampaignCredentials } from './client';
import type { CampaignAccess, CampaignMode } from './access';
import { ASSEMBLY, CAMPAIGN_MINUTES, CYCLE_MINUTES, FACTIONS, FACTION_NAMES, GOODS, MODULES, ROLES, ROLE_NAMES, SUPPLY, cargoSize, factoryId, hubId, isCampaignProduct, isGood, warehouseLoad, type CampaignCommand, type CampaignView, type Inventory, type Module } from './model';

const cargoGoods = GOODS.filter(good => good !== 'drone');
function escape(value: string | number): string {
  return String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
}

function option(value: string, label: string): string {
  return `<option value="${escape(value)}">${escape(label)}</option>`;
}

function duration(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  return `${hours ? hours + ' ч ' : ''}${minutes % 60} мин`;
}

function goods(stock: Inventory): string {
  return GOODS.filter(good => (stock[good] ?? 0) > 0)
    .map(good => `${ITEM_LABELS[good]} × ${stock[good]}`).join(' · ') || 'Пусто';
}

function contributionCards(totals: ContributionTotals): string {
  return `<div class="campaign-row">
    <div class="frontier-stat"><small>Выпущено</small><strong>${totals.produced} ед.</strong></div>
    <div class="frontier-stat"><small>Доставлено</small><strong>${totals.delivered} ед.</strong></div>
    <div class="frontier-stat"><small>Заказы</small><strong>${totals.orders}</strong></div>
    <div class="frontier-stat"><small>Модули проектов</small><strong>${totals.modules}</strong></div>
  </div>`;
}

function authForm(mode: 'sign-in' | 'register'): string {
  const registering = mode === 'register';
  return `<form id="campaign-${mode}" class="campaign-form">
    <label>Логин<input name="login" required minlength="3" maxlength="32" autocomplete="username"></label>
    <label>Пароль<input name="password" type="password" required maxlength="${passwordMaximum}"
      ${registering ? `minlength="${newPasswordMinimum}" autocomplete="new-password" aria-describedby="campaign-password-hint"` : 'autocomplete="current-password"'}></label>
    ${registering ? `
      <label>Повтори пароль<input name="confirmPassword" type="password" required minlength="${newPasswordMinimum}" maxlength="${passwordMaximum}" autocomplete="new-password"></label>
      <p id="campaign-password-hint">От ${newPasswordMinimum} символов. Дефисы разрешены.</p>
    ` : ''}
    <button type="submit" class="btn btn--primary">${registering ? 'Зарегистрироваться' : 'Войти'}</button>
  </form>`;
}

function renderMarkup(root: HTMLElement, mode: CampaignMode): void {
  root.className = 'campaign';
  root.innerHTML = `
    <div class="campaign-shell">
      <header class="campaign-header">
        <div class="frontier-brand">
          <a href="${campaignUrl('map', mode)}" aria-label="Штаб кампании" class="frontier-brand-mark">
            <svg viewBox="0 0 32 32" width="32" height="32" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M16 3 27 9v14l-11 6-11-6V9zM5 9l11 6 11-6m-11 6v14m-5-17 11-6m-5 12 10-5"/></svg>
          </a>
          <div><small>${mode === 'solo' ? 'Одиночная кампания' : mode === 'training' ? 'Учебная кампания' : 'Room Factory AR'}</small><h1>Промышленный рубеж</h1></div>
        </div>
        <nav id="campaign-nav" class="campaign-tabs" hidden aria-label="Разделы штаба">
          <a href="#territory">Карта</a><a href="#tasks">Задачи</a><a href="#fleet">Флот</a><a href="#production">Завод</a>
          <a href="#market">Рынок</a><a data-full href="#research">Развитие</a><a href="#journal">Хроника</a>
          ${mode === 'multiplayer' ? '<a data-full href="#votes">Голосования</a>' : ''}
        </nav>
      </header>
      <p class="campaign-message" role="status" hidden></p>
      <section id="campaign-login" class="campaign-panel" aria-labelledby="campaign-auth-title" hidden>
        <h2 id="campaign-auth-title">Вход в кампанию</h2>
        <div class="campaign-row" role="group" aria-label="Режим авторизации">
          <button type="button" class="btn btn--primary" data-auth-mode="sign-in" aria-pressed="true" aria-controls="campaign-auth-form">Вход</button>
          <button type="button" class="btn" data-auth-mode="register" aria-pressed="false" aria-controls="campaign-auth-form">Регистрация</button>
        </div>
        <div id="campaign-auth-form">${authForm('sign-in')}</div>
      </section>
      <section id="campaign-setup" class="campaign-panel" hidden>
        <h2>Настройка завода</h2>
        <div id="campaign-setup-training" hidden>
          <p>Пройди обучение, чтобы выбрать фракцию и получить завод.</p>
          <a class="btn btn--primary" href="${campaignUrl('map', 'training')}">Пройти обучение</a>
        </div>
        <form id="campaign-join" class="campaign-form" hidden>
          <label>Имя<input name="name" required maxlength="32" autocomplete="nickname"></label>
          <label>Фракция<select name="faction">${FACTIONS.map(faction => option(faction, FACTION_NAMES[faction])).join('')}</select></label>
          <label>Специализация<select name="role">${ROLES.map(role => option(role, ROLE_NAMES[role])).join('')}</select></label>
          <button class="btn btn--primary">Получить завод</button>
        </form>
        <button type="button" class="btn" data-command="logout">Выйти</button>
      </section>
      <div id="campaign-body" hidden>
        <div id="campaign-learning" ${mode === 'training' ? '' : 'hidden'}></div>
        <div class="campaign-brief" id="campaign-brief"></div>
        <section id="territory" class="campaign-map-section" data-campaign-page="map">
          <div id="campaign-map"></div>
          <p id="legacy-map-rules">Каждые 6 игровых часов узел сравнивает принятые комплекты обеих фракций. Комплект требует ${goods(SUPPLY).toLowerCase()}. За цикл учитывается до четырёх комплектов. При равном счёте узел остаётся у прежнего владельца, если есть снабжение. Для победы удерживайте узел два цикла подряд и соберите ретранслятор.</p>
          <div id="campaign-cycles"></div>
        </section>
        <section id="tasks" class="campaign-panel" data-campaign-page="tasks" hidden></section>
        <section id="production" class="campaign-panel" data-campaign-page="factory">
          <h2>Завод и склады</h2>
          <div id="campaign-factory"></div>
          <h3>Склады фракции</h3>
          <div id="campaign-warehouses" class="campaign-warehouse-grid"></div>
          <p>Сервер обновляет выпуск каждую игровую минуту. Станции ячеек автоматически получают литий со своего склада. Склад принимает продукцию только от отмеченных станций отгрузки. При заполнении склада их выпуск останавливается.</p>
        </section>
        <section id="fleet" class="campaign-panel" data-campaign-page="fleet">
          <h2>Транспортный флот</h2>
          <div id="campaign-fleet"></div>
          <button class="btn" data-command="commission">Ввести Cargo-02 в строй</button>
          <p id="campaign-commission-bill">Использует готовый дрон своего завода или комплект в хабе (${goods(ASSEMBLY).toLowerCase()}).</p>
        </section>
        <section id="market" class="campaign-panel" data-campaign-page="economy">
          <h2>Контракты</h2>
          <div id="campaign-contracts"></div>
          ${mode === 'solo' ? '<p>Кооперативы (ИИ) принимают ваши заказы на рамы, батареи и контроллеры, когда соберут всю партию. Они отправляют одну заказанную партию за раз.</p>' : ''}
        <p>Без указанного поставщика заказ доставляется в хаб. Прямой заказ приходит на завод заказчика, который оплачивает перевозку.</p>
          <form class="campaign-form" id="campaign-contract">
            <label>Товар<select name="good">${cargoGoods.map(good => option(good, ITEM_LABELS[good])).join('')}</select></label>
            <label>Количество<input name="quantity" type="number" value="4" min="1" max="150" required></label>
            <label>Цена за единицу<input name="price" type="number" value="15" min="1" max="1000" required></label>
            <label>Срок, игровых часов<input name="hours" type="number" value="6" min="1" max="24" required></label>
            <label data-full>Поставщик<select name="supplier" id="campaign-supplier"><option value="">Открытый заказ в хаб</option></select></label>
            <button class="btn">Открыть контракт</button>
          </form>
          <form class="campaign-form" id="campaign-lithium">
            <label>Литий в хаб, ед.<input name="quantity" type="number" value="12" min="1" max="32" required></label>
            <div><button class="btn">Заказать литий</button><p id="campaign-price"></p></div>
          </form>
          <div id="campaign-purchases"></div>
        </section>
        <section class="campaign-panel" id="legacy-project" data-campaign-page="progress">
          <h2>Ретранслятор</h2>
          <div id="campaign-modules" class="campaign-warehouse-grid"></div>
        </section>
        <div id="campaign-industry" hidden></div>
        <section id="votes" class="campaign-panel" data-campaign-page="votes" hidden></section>
        <section class="campaign-panel" id="journal" data-campaign-page="journal">
          <h2>Хроника рубежа</h2>
          <div id="campaign-contribution" data-full></div>
          <ol id="campaign-events" class="campaign-events"></ol>
        </section>
        <details class="campaign-panel" ${mode === 'multiplayer' ? 'data-campaign-page="journal"' : 'hidden'}><summary>Аккаунт</summary>
          <p id="campaign-identity" role="status"></p>
          <div id="campaign-legacy-identity" hidden>
            <form id="campaign-credentials" class="campaign-form">
              <label>Логин<input name="login" required minlength="3" maxlength="32" autocomplete="username"></label>
              <label>Пароль<input name="password" type="password" required minlength="${newPasswordMinimum}" maxlength="${passwordMaximum}" autocomplete="new-password"></label>
              <label>Повтори пароль<input name="confirmPassword" type="password" required minlength="${newPasswordMinimum}" maxlength="${passwordMaximum}" autocomplete="new-password"></label>
              <button class="btn" type="submit">Настроить вход</button>
            </form>
          </div>
          <button class="btn" data-command="logout">Выйти</button>
        </details>
      </div>
      <footer><a class="btn" href="${campaignUrl('workshop')}">Локальная мастерская</a></footer>
    </div>`;
}

export async function mountDashboard(root: HTMLElement, initialError?: string, access: CampaignAccess = multiplayerCampaign): Promise<void> {
  renderMarkup(root, access.mode);
  const training = access.mode === 'training' ? await import('./training') : null;
  let current: CampaignView | null = null;
  let busy = false;
  let refreshing = false;
  document.title = 'Промышленный рубеж · Room Factory AR';
  const find = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const set = (id: string, html: string) => {
    const target = find(`#${id}`);
    if (target.dataset.content !== html) {
      target.innerHTML = html;
      target.dataset.content = html;
    }
  };
  const message = (text: string, notice = false) => {
    const target = find('.campaign-message');
    target.hidden = !text;
    target.textContent = text;
    target.dataset.notice = String(notice);
  };

  function showIdentity(loginName: string | null): void {
    find('#campaign-identity').textContent = loginName ? `Логин · ${loginName}` : 'Настройте вход по логину и паролю для своего завода.';
    find('#campaign-legacy-identity').hidden = loginName !== null;
  }

  async function loadIdentity(): Promise<void> {
    const key = campaignKey();
    try {
      const { login: loginName } = await campaignIdentity();
      if (key === campaignKey()) showIdentity(loginName);
    } catch {
      if (key === campaignKey()) find('#campaign-identity').textContent = 'Данные аккаунта сейчас недоступны.';
    }
  }

  async function showSetup(): Promise<void> {
    const proof = (await import('./training')).completedTrainingProof();
    find('#campaign-login').hidden = true;
    find('#campaign-setup').hidden = false;
    find('#campaign-setup-training').hidden = !!proof;
    find('#campaign-join').hidden = !proof;
  }

  function show(view: CampaignView): void {
    if (current === view || current && isStaleCampaignView(current, view)) return;
    current = view;
    find('#campaign-login').hidden = true;
    find('#campaign-setup').hidden = true;
    find('#campaign-body').hidden = false;
    find('#campaign-nav').hidden = false;
    const player = view.player;
    if (training) {
      const progress = training.trainingSummary(view);
      set('campaign-learning', `<section class="campaign-panel" aria-label="Обучение кампании">
        <h2>${progress.completed ? 'Обучение пройдено' : 'Обучение кампании'}</h2><p>${escape(progress.text)}</p>
        <div class="campaign-row">${progress.completed
          ? `<a class="btn btn--primary" href="${campaignUrl('map')}">Перейти в сетевую кампанию</a>
            <a class="btn" href="${campaignUrl('map', 'solo')}">Открыть одиночную кампанию</a>`
          : `<a class="btn btn--primary" href="${campaignUrl('factory', 'training')}&mode=3d">Открыть 3D-завод</a>
            <a class="btn" href="#territory">Открыть карту поставок</a>
            <button type="button" class="btn" data-command="reset-training">Начать обучение заново</button>`}</div>
      </section>`);
    }
    const hub = hubId(player.faction);
    const active = view.startedAt !== null && !view.ended;
    const next = CYCLE_MINUTES - view.minute % CYCLE_MINUTES;
    const count = view.players.filter(member => member.faction === player.faction).length;
    const full = !!view.world;
    for (const control of root.querySelectorAll<HTMLElement>('[data-full]')) control.hidden = !full;
    find('#legacy-map-rules').hidden = full;
    find('#campaign-cycles').hidden = full;
    const durationLimit = view.world?.duration ?? CAMPAIGN_MINUTES;
    const stage = view.ended ? (view.winner ? `Победа · ${FACTION_NAMES[view.winner]}` : 'Кампания завершена без победителя')
      : active ? `Цикл ${Math.floor(view.minute / CYCLE_MINUTES) + 1} · до расчёта ${duration(next)} · до конца ${duration(durationLimit - view.minute)}`
      : 'Ожидание запуска';
    const remaining = durationLimit - view.minute;
    const timeLabel = remaining >= 1440 ? `${Math.floor(remaining / 1440)} д ${Math.floor(remaining % 1440 / 60)} ч` : duration(remaining);
    set('campaign-brief', `
      <div class="frontier-player"><span class="frontier-faction-dot" data-owner="${player.faction}"></span><div><small>${FACTION_NAMES[player.faction]}</small><strong>${escape(player.name)}</strong></div></div>
      <div class="frontier-stat"><small>Кредиты</small><strong>${player.factory.credits.toLocaleString('ru-RU')}</strong></div>
      <div class="frontier-stat"><small>${active ? 'До расчёта' : 'Кампания'}</small><strong>${active ? duration(next) : stage}</strong></div>
      <div class="frontier-stat frontier-season"><small>Сезон ${view.world?.season ?? 1}</small><strong>${active ? timeLabel : `Во фракции ${count}`}</strong></div>
      ${access.mode === 'multiplayer' && view.world && view.world.season > 1 && view.startedAt === null && !view.ended
        ? `<button class="btn" data-command="switch-faction" data-id="${player.faction === 'foundry' ? 'relay' : 'foundry'}">Сменить фракцию</button>` : ''}
      ${access.specialization?.available(view) ? `<form id="solo-specialization" class="campaign-form">
        <label>Специализация<select name="role">${ROLES.map(role => `<option value="${role}" ${role === player.role ? 'selected' : ''}>${ROLE_NAMES[role]}</option>`).join('')}</select></label>
        <button class="btn">Выбрать</button></form>` : ''}
      ${view.startedAt === null && view.host === player.id ? '<button class="btn btn--primary" data-command="start">Начать кампанию</button>' : ''}
      <a class="btn frontier-factory-link" href="${campaignUrl('factory', access.mode)}&mode=3d">На завод ↗</a>`);
    const labels = ['Заводы союза', 'Хаб союза', 'Западный коридор', 'Литиевый узел', 'Восточный коридор', 'Хаб «Реле»', 'Заводы «Реле»'];
    if (!full) set('campaign-map', `<ol class="campaign-sectors">${labels.map((label, index) => {
      const faction = index < 3 ? 'foundry' : index > 3 ? 'relay' : view.owner;
      return `<li data-faction="${faction ?? 'neutral'}"${index === 3 ? ' class="campaign-contested"' : ''}>
        <strong>${label}</strong><span>${faction ? FACTION_NAMES[faction] : 'Нейтральный'}</span>
      </li>`;
    }).join('')}</ol>`);
    set('campaign-cycles', `<p><strong>Удержание</strong> · ${view.streak} из 2 циклов</p>
      ${view.cycles.length ? `<ul class="campaign-inline">${view.cycles.slice(-6).map(cycle => `<li>Цикл ${cycle.cycle} · ${cycle.kits.foundry} : ${cycle.kits.relay}</li>`).join('')}</ul>` : ''}`);

    const energy = player.policy?.status ?? getEnergyStats(player.factory);
    const ports = player.factory.buildings.filter(building => full && building.type === 'extractor'
      || building.type === 'processor' && isCampaignProduct(recipeOf(building).output));
    const factory = campaignUrl('factory', access.mode);
    const starter = starterObjective(player);
    const salvage = player.policy?.salvage;
    const pending = cargoSize(salvage?.cargo ?? {});
    const spares = (Object.entries(salvage?.equipment ?? {}) as [EquipmentId, number[]][])
      .filter(([, units]) => units.length > 0).map(([id, units]) => `${EQUIPMENT[id].name} × ${units.length}`);
    const ownWarehouse = view.warehouses.find(store => store.id === factoryId(player.id));
    const hasWarehouseRoom = !!ownWarehouse && warehouseLoad(ownWarehouse) < ownWarehouse.capacity;
    const shed = player.policy?.status?.shed?.length ?? 0;
    const choices = ports.map(building => {
      const isOn = player.ports.includes(building.id);
      return `<label class="campaign-check"><input type="checkbox" data-port="${escape(building.id)}" ${isOn ? 'checked' : ''} ${view.ended ? 'disabled' : ''}>
        ${escape(building.type === 'extractor' ? ITEM_LABELS[building.resource ?? 'ore'] : recipeOf(building).label)} · этаж ${(building.level ?? 0) + 1} · ${building.x + 1}, ${building.z + 1}</label>`;
    }).join('');
    set('campaign-factory', `<div class="campaign-row">
      <a class="btn btn--primary" href="${factory}&mode=3d">Открыть 3D-завод</a>
      <a class="btn" href="${factory}">Открыть AR-завод</a>
      </div><p>Сеть ${Number(energy.demand.toFixed(1))}/${Number(energy.supply.toFixed(1))} · ${player.factory.isPaused ? 'Пауза' : energy.brownout ? 'Недостаточно энергии' : 'Работает'}${shed ? ` · Отключено по приоритету ${shed}` : ''}</p>
      ${full ? `<section class="campaign-specialization"><h3>${starter ? escape(starter.title) : ROLE_NAMES[player.role]}</h3>
        ${starter ? `<p>${escape(starter.detail)}</p>` : ''}<p>${escape(specializationBenefit(player.role))}</p>
        ${starter?.complete ? '<a class="btn btn--small" href="#tasks">Муниципальные заказы</a>' : ''}</section>` : ''}
      <p><strong>Выпуск на склад</strong> · ${escape(goods(player.produced))}</p>
      ${full ? `<p>За последний игровой час · ${factoryOutputInLastHour(player.policy, view.minute)} ед. · запас мощности ${Math.max(0, Number((energy.supply - energy.demand).toFixed(1)))}</p>` : ''}
      ${pending || spares.length ? `<details><summary>Лоток демонтажа</summary>
      ${pending ? `<p>${escape(goods(salvage!.cargo))}</p><button class="btn btn--small" data-command="claim-salvage" ${!hasWarehouseRoom || view.ended ? 'disabled' : ''}>Перенести груз на склад</button>` : ''}
      ${spares.length ? `<p>${escape(spares.join(' · '))}. Устанавливается через инспектор станка.</p>` : ''}</details>` : ''}
      <details open><summary>Станции отгрузки</summary>${choices || '<p>Постройте производственный модуль.</p>'}</details>`);
    set('campaign-warehouses', view.warehouses.map(store => `<article>
      <h4>${escape(store.label)}</h4><meter aria-label="Занято мест" min="0" value="${warehouseLoad(store)}" max="${store.capacity}"></meter>
      <p>${warehouseLoad(store)}/${store.capacity} · ${escape(goods(store.stock))}</p>
      ${Object.entries(store.reservations ?? {}).map(([id, cargo]) => `<p>${escape(id)} · Резерв ${escape(goods(cargo))}</p>`).join('')}</article>`).join(''));

    set('campaign-fleet', `<div class="frontier-fleet-grid">${view.drones.map(drone => {
      const route = drone.route;
      const label = (id: string) => view.warehouses.find(store => store.id === id)?.label ?? id;
      const [type, capacity, , range] = TRANSPORT[drone.vehicle ?? 'cargo'];
      const status = drone.waitingFor || VEHICLE_STATUS[drone.phase];
      return `<article><div class="frontier-vehicle-name">${mapIcon(drone.vehicle === 'train' ? 'train' : 'drone')}
        <div><h3>${escape(drone.id)}</h3><small>${type} · ${capacity} ед. · ${range} секторов</small></div></div>
        <p>${escape(status)}${drone.until > view.minute && drone.phase !== 'idle' ? ' · ' + duration(drone.until - view.minute) : ''}</p>
        <p>${route ? escape(label(route.from)) + ' → ' + escape(label(route.to)) : 'База · ' + escape(label(drone.home))}</p>
        <button type="button" class="btn" data-command="track" data-id="${escape(drone.id)}">На карте</button></article>`;
    }).join('')}</div>`);
    set('campaign-commission-bill', `Использует готовый дрон своего завода или комплект в хабе (${goods(full ? CARGO_COMPONENTS : ASSEMBLY).toLowerCase()}).`);
    const supplierSelect = find<HTMLSelectElement>('#campaign-supplier');
    const selectedSupplier = supplierSelect.value;
    set('campaign-supplier', '<option value="">Открытый заказ в хаб</option>' + view.players.filter(member => member.faction === player.faction
      && member.id !== player.id).map(member => option(member.id, member.name)).join(''));
    if (Array.from(supplierSelect.options).some(entry => entry.value === selectedSupplier)) supplierSelect.value = selectedSupplier;
    set('campaign-contracts', view.contracts.length ? `<ul class="campaign-orders">${view.contracts.slice().reverse().map(contract => {
      const buyer = contract.municipal ? 'Муниципалитет' : view.players.find(member => member.id === contract.buyer)?.name ?? '';
      const destination = view.warehouses.find(store => store.id === (contract.to ?? hub))?.label ?? '';
      const state = contract.accepted === contract.quantity ? 'Исполнен' : contract.deadline <= view.minute ? 'Истёк' : `Осталось ${duration(contract.deadline - view.minute)}`;
      const supplier = view.players.find(member => member.id === (contract.supplier ?? contract.requestedSupplier))?.name;
      const reserve = full && active && !contract.supplier && !contract.accepted && contract.buyer !== player.id && contract.deadline > view.minute
        && (!contract.requestedSupplier || contract.requestedSupplier === player.id);
      return `<li id="contract-${escape(contract.id)}" tabindex="-1"><strong>${escape(contract.id)} · ${ITEM_LABELS[contract.good]}</strong><span>${escape(buyer)} · ${contract.accepted}/${contract.quantity} · ${contract.price} кр./ед. · ${escape(destination)} · ${state}${supplier ? ' · поставщик ' + escape(supplier) : ''}</span>
        ${reserve ? `<button class="btn btn--small" data-world="reserve-contract" data-id="${escape(contract.id)}">${contract.requestedSupplier || contract.project ? 'Подтвердить и зарезервировать груз' : 'Взять обязательство'}</button>` : ''}</li>`;
    }).join('')}</ul>` : '<p>Контрактов пока нет.</p>');
    find('#campaign-lithium').hidden = full;
    if (!full) find('#campaign-price').textContent = `Квота по 3 кр. · ${view.quota[player.faction]} ед. Рыночная цена · 12 кр.`;
    set('campaign-purchases', view.purchases.map(purchase => `<p>${escape(purchase.id)} · ${ITEM_LABELS[purchase.good ?? 'lithium']} × ${purchase.quantity} · ${purchase.arrives > view.minute ? 'в пути ещё ' + duration(purchase.arrives - view.minute) : 'ждёт разгрузки'}</p>`).join(''));
    set('campaign-modules', Object.entries(MODULES).map(([id, module]) => {
      const built = view.modules[player.faction].includes(id as Module);
      return `<article><h4>${module.name}</h4><p>${goods(module.inputs)}</p>
      ${built ? '<strong>Установлен</strong>' : `<button class="btn" data-command="module" data-id="${id}" ${active ? '' : 'disabled'}>Установить</button>`}</article>`;
    }).join(''));
    if (full) {
      const currentCycle = view.ended ? Math.ceil(Math.max(1, view.minute) / CYCLE_MINUTES) : Math.floor(view.minute / CYCLE_MINUTES) + 1;
      set('campaign-contribution', `<h3>${view.ended ? 'Итоги сезона' : 'Вклад за сезон'}</h3>
        ${contributionCards(player.contribution?.total ?? emptyContribution())}
        <h3>Вклад за цикл ${currentCycle}</h3>
        ${contributionCards(player.contribution?.cycles[currentCycle] ?? emptyContribution())}`);
    }
    set('campaign-events', view.events.length ? view.events.slice(-40).reverse().map(event => `<li><time>${duration(event.minute)}</time><span>${escape(event.message)}</span></li>`).join('') : '<li>Событий пока нет.</li>');
    showWorld(view);
    showGovernance(view);
    showBoard(view);
    if (full) frontier.update(view);
    applyPage();
    for (const selector of ['#campaign-contract button', '#campaign-lithium button', '[data-command=commission]']) {
      find<HTMLButtonElement>(selector).disabled = !active;
    }
  }

  async function run(action: () => Promise<void>): Promise<boolean> {
    if (busy) return false;
    busy = true;
    try {
      await action();
      message('');
      return true;
    } catch (error) {
      message(error instanceof Error ? error.message : 'Ошибка запроса.');
      return false;
    } finally {
      busy = false;
    }
  }

  const command = async (value: CampaignCommand): Promise<boolean | 'proposal'> => {
    const voting = access.mode === 'multiplayer' && (value.type === 'vote' || !!current && requiresFactionVote(current, value));
    let proposed = false;
    let failed = '';
    const ok = await run(async () => {
      const view = await access.send(value);
      const proposal = voting ? matchingProposal(view.factionProposals ?? [], view.player.id, value) : undefined;
      proposed = value.type !== 'vote' && proposal?.status === 'pending';
      if (proposal?.status === 'failed') failed = proposal.reason ?? 'Не удалось исполнить одобренное предложение.';
      show(view);
    });
    if (failed) {
      message(failed);
      return false;
    }
    if (proposed) {
      message('Предложение вынесено на голосование. Откройте раздел «Голосования».', true);
      return 'proposal';
    }
    return ok;
  };
  const frontier = mountFrontierMap(find('#campaign-map'), command);
  const pages: Record<string, string> = { territory: 'map', fleet: 'fleet', production: 'factory',
    market: 'economy', exchange: 'economy', research: 'progress', projects: 'progress', journal: 'journal', votes: 'votes', tasks: 'tasks' };
  let resolvedLocation = '';
  function applyPage() {
    const [pageKey, target, depot] = location.hash.slice(1).split('/', 3);
    const page = pageKey && Object.hasOwn(pages, pageKey) ? pages[pageKey] : 'map';
    for (const section of root.querySelectorAll<HTMLElement>('[data-campaign-page]')) {
      section.hidden = section.dataset.campaignPage !== page || !!current?.world && section.id === 'legacy-project';
    }
    for (const link of root.querySelectorAll<HTMLAnchorElement>('#campaign-nav a')) {
      if (pages[link.hash.slice(1)] === page) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    const scope = `${current?.player.id}:${location.hash}`;
    if (!current || scope === resolvedLocation) return;
    resolvedLocation = scope;
    root.scrollTo({ top: 0, behavior: 'instant' });
    if (pageKey === 'territory' && target && /^\d+$/.test(target)) {
      frontier.openSector(Number(target), depot);
    } else if (pageKey === 'projects') {
      const top = find('#projects').getBoundingClientRect().top - find('.campaign-header').getBoundingClientRect().bottom;
      root.scrollTo({ top: root.scrollTop + top - 12, behavior: 'instant' });
    } else if (pageKey === 'market' && target) {
      try {
        const contract = document.getElementById(`contract-${decodeURIComponent(target)}`);
        contract?.scrollIntoView({ block: 'center' });
        contract?.focus({ preventScroll: true });
      } catch {
        // A malformed fragment still opens the market.
      }
    } else if (pageKey === 'exchange' && isGood(target)) {
      const form = root.querySelector<HTMLFormElement>('[data-world-form="order"]');
      if (!current.world || !form) return;
      const good = form.elements.namedItem('good') as HTMLSelectElement;
      const side = form.elements.namedItem('side') as HTMLSelectElement;
      good.value = target;
      side.value = 'ask';
      form.scrollIntoView({ block: 'center' });
      good.focus({ preventScroll: true });
    }
  }
  window.addEventListener('hashchange', applyPage);
  const showWorld = mountWorldUi(root, value => { void command({ type: 'world', command: value }); }, access.mode);
  const showGovernance = mountGovernanceUi(find('#votes'), value => { void command(value); });
  const showBoard = mountFactionBoard(find('#tasks'));

  root.addEventListener('submit', event => {
    event.preventDefault();
    const form = event.target as HTMLFormElement;
    const data = new FormData(form);
    const str = (key: string) => String(data.get(key) ?? '');
    const num = (key: string) => Number(str(key));
    switch (form.id) {
      case 'solo-specialization': {
        const role = ROLES.find(value => value === str('role'));
        const specialization = access.specialization;
        if (role && specialization) void run(async () => { show(await specialization.change(role)); });
        break;
      }
      case 'campaign-sign-in':
        void run(async () => {
          const result = await login({ login: str('login'), password: str('password') });
          saveCampaignKey(result.key);
          form.reset();
          if (result.view) {
            show(result.view);
            void loadIdentity();
          } else await showSetup();
        });
        break;
      case 'campaign-register':
        void run(async () => {
          if (str('password') !== str('confirmPassword')) throw new Error('Пароли не совпадают.');
          const result = await register({ login: str('login'), password: str('password'), confirmPassword: str('confirmPassword') });
          saveCampaignKey(result.key);
          form.reset();
          await showSetup();
        });
        break;
      case 'campaign-join':
        void run(async () => {
          const proof = (await import('./training')).completedTrainingProof();
          if (!proof) throw new Error('Сначала завершите обучение кампании.');
          const view = await join({ ...Object.fromEntries(data), training: proof });
          form.reset();
          show(view);
          void loadIdentity();
        });
        break;
      case 'campaign-credentials':
        void run(async () => {
          if (str('password') !== str('confirmPassword')) throw new Error('Пароли не совпадают.');
          const result = await setCampaignCredentials({ login: str('login'), password: str('password'), confirmPassword: str('confirmPassword') });
          saveCampaignKey(result.key);
          form.reset();
          showIdentity(result.login);
        });
        break;
      case 'campaign-contract': {
        const good = cargoGoods.find(item => item === str('good'));
        if (good) void command({ type: 'contract', good, quantity: num('quantity'), price: num('price'), hours: num('hours'), supplier: str('supplier') || undefined });
        break;
      }
      case 'campaign-lithium': void command({ type: 'lithium', quantity: num('quantity') }); break;
    }
  });

  const authChoices = find('#campaign-login').querySelectorAll<HTMLButtonElement>('[data-auth-mode]');
  for (const choice of authChoices) {
    choice.addEventListener('click', () => {
      if (busy || choice.getAttribute('aria-pressed') === 'true') return;
      const registering = choice.dataset.authMode === 'register';
      for (const option of authChoices) {
        option.setAttribute('aria-pressed', String(option === choice));
        option.classList.toggle('btn--primary', option === choice);
      }
      find('#campaign-auth-title').textContent = registering ? 'Регистрация' : 'Вход в кампанию';
      find('#campaign-auth-form').innerHTML = authForm(registering ? 'register' : 'sign-in');
      message('');
    });
  }

  root.addEventListener('click', event => {
    const orderLink = (event.target as HTMLElement).closest<HTMLElement>('[data-order-supplier]');
    if (orderLink) find<HTMLSelectElement>('#campaign-supplier').value = orderLink.dataset.orderSupplier ?? '';
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-command]');
    if (!button) return;
    const id = button.dataset.id ?? '';
    switch (button.dataset.command) {
      case 'reset-training':
        if (training && window.confirm('Начать обучение заново? Текущий учебный прогресс будет сброшен.')) {
          training.resetTraining();
          location.assign(campaignUrl('map', 'training'));
        }
        break;
      case 'start': void command({ type: 'start' }); break;
      case 'switch-faction': {
        const faction = FACTIONS.find(entry => entry === id);
        if (faction) void command({ type: 'world', command: { action: 'switch-faction', faction } });
        break;
      }
      case 'commission': void command({ type: 'commission' }); break;
      case 'claim-salvage': void command({ type: 'world', command: { action: 'claim-salvage' } }); break;
      case 'track': location.hash = 'territory'; frontier.openLogistics(id); break;
      case 'module': void command({ type: 'module', module: id as Module }); break;
      case 'logout':
        void run(async () => {
          try {
            await logoutCampaign();
          } catch (error) {
            if (!(error instanceof CampaignRequestError && error.status === 401)) throw error;
          }
          saveCampaignKey('');
          location.assign(campaignUrl('map'));
        });
        break;
    }
  });
  root.addEventListener('change', event => {
    const input = event.target as HTMLInputElement;
    const port = input.dataset.port;
    if (port) {
      const desired = input.checked;
      input.checked = !desired;
      void command({ type: 'port', building: port, enabled: desired });
    }
  });

  try {
    if (access.mode === 'multiplayer') {
      await campaignStatus();
      if (campaignKey()) {
        show(await access.read());
        void loadIdentity();
      } else find('#campaign-login').hidden = false;
    } else show(await access.read());
  } catch (error) {
    if (error instanceof CampaignRequestError && error.code === campaignSetupRequired) {
      await showSetup();
    } else {
      if (error instanceof CampaignRequestError && error.status === 401) {
        saveCampaignKey('');
        find('#campaign-login').hidden = false;
      }
      message(error instanceof Error ? error.message : 'Не удалось открыть кампанию.');
    }
  }
  if (initialError && !current) message(initialError);
  window.setInterval(async () => {
    if (!current || document.hidden || busy || refreshing) return;
    refreshing = true;
    try {
      const view = await access.read(current);
      if (!busy) show(view);
    } catch (error) {
      if (error instanceof CampaignRequestError && error.status === 401 && !busy) {
        saveCampaignKey('');
        current = null;
        find('#campaign-nav').hidden = true;
        find('#campaign-body').hidden = true;
        find('#campaign-login').hidden = false;
        message(error.message);
      }
      // Keep the last known campaign state visible while reconnecting.
    } finally {
      refreshing = false;
    }
  }, 3000);
}
