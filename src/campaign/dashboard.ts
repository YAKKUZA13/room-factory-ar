import { launchPanel, rosterPanel } from './interseason-ui';
import { mountConnection } from './connection-ui';
import { factoryIssues, workHistory } from './return-summary';
import { seasonPanel } from './strategy-ui';
import { saveRouteEdit } from './route-draft';
import { trackingLinks } from './journey';
import '../styles/campaign.css';
import { ITEM_LABELS, recipeOf } from '../core/recipes';
import { getEnergyStats } from '../core/economy';
import { emptyContribution, type ContributionTotals } from './contribution';
import { factoryFlow, flowAlert } from './factory-flow';
import { optionKey, supplyOptions, type SupplyOption } from './factory-supply';
import { capacityBar, reviewPurchase, supplyPanel } from './factory-supply-ui';
import { factoryOutputInLastHour, specializationBenefit, starterObjective } from './factory';
import { CARGO_COMPONENTS, EQUIPMENT, SOLO_BUY_LIMIT, TRANSPORT, type EquipmentId } from './content';
import { bindSoloOrder, orderProgress } from './solo-order-ui';
import { mountWorldUi } from './world-ui';
import { fleetCard, fleetReceipt } from './fleet-ui';
import { municipalJob } from './municipal';
import { municipalCard } from './municipal-ui';
import { mountFactionBoard } from './board';
import { mountGovernanceUi } from './governance-ui';
import { matchingProposal, requiresFactionVote, waitingVotes } from './governance';
import { mountFrontierMap } from './frontier-map';
import { deliveryLesson, deliveryProgress } from './delivery-lesson';
import { fleetLibrary } from '../render/transport-art';
import { bindLobby, roleCards, waitingNote } from './lobby-ui';
import { campaignSetupRequired } from './auth';
import { authForm, bindAuthValidation, localModes, showAuthFailure, validateAuth } from './entry';
import { campaignIdentity, campaignKey, campaignStatus, campaignUrl, campaignUsesRemoteApi, CampaignRequestError, UnconfirmedCommand, isStaleCampaignView,
  join, login, readLobby, trainingCredit, logoutCampaign, multiplayerCampaign, register, saveCampaignKey, setCampaignCredentials } from './client';
import type { CampaignAccess, CampaignMode } from './access';
import { ASSEMBLY, CAMPAIGN_MINUTES, CYCLE_MINUTES, FACTIONS, FACTION_NAMES, GOODS, MODULES, ROLES, ROLE_NAMES, SUPPLY, cargoSize, factoryId, hubId, isCampaignProduct, isGood, warehouseLoad, type CampaignCommand, type CampaignView, type Inventory, type Module } from './model';

const cargoGoods = GOODS.filter(good => good !== 'drone');
const soloGoods = [...new Set([...ROLES, ...cargoGoods])];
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

function renderMarkup(root: HTMLElement, mode: CampaignMode): void {
  root.className = mode === 'training' ? 'campaign campaign-lesson' : 'campaign';
  root.innerHTML = `
    ${mode === 'training' ? '' : fleetLibrary()}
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
        </nav>
        ${mode === 'multiplayer' ? '<a id="vote-shortcut" class="btn" aria-label="Голосования" href="#votes" hidden>Голосования <b>0</b></a>' : ''}
      </header>
      <p class="campaign-message" role="status" hidden></p>
      <div id="campaign-entry" ${mode === 'multiplayer' ? '' : 'hidden'}>
        <section id="campaign-connection" class="campaign-panel">
          <h2>Сетевая кампания</h2>
          <p>Подключаемся к штабу…</p>
          <button type="button" class="btn" data-command="retry" hidden>Повторить подключение</button>
        </section>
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
          <p data-credit-status role="status" hidden></p>
          <button type="button" class="btn" data-command="check-training" hidden>Повторить проверку</button>
          <div id="campaign-setup-training" hidden>
            <p>Пройди обучение, чтобы выбрать фракцию и получить завод.</p>
            <a class="btn btn--primary" href="${campaignUrl('map', 'training')}">Пройти обучение</a>
            <button type="button" class="btn btn--primary" data-command="reset-training" hidden>Пройти обучение заново</button>
          </div>
          <form id="campaign-join" class="campaign-form" hidden>
            <p data-lobby-note role="status"></p>
            <div class="lobby-counts"></div>
            <label>Имя<input name="name" required maxlength="32" autocomplete="nickname"></label>
            <label>Фракция<select name="faction" required></select></label>
            <div class="role-cards" role="radiogroup" aria-label="Специализация"></div>
            <button type="submit" class="btn btn--primary">Получить завод</button>
          </form>
          <button type="button" class="btn" data-command="logout">Выйти</button>
        </section>
        ${mode === 'multiplayer' ? localModes() : ''}
      </div>
      <div id="campaign-body" hidden>
        <div id="campaign-learning" ${mode === 'training' ? '' : 'hidden'}></div>
        <div id="campaign-sync" hidden><span></span><strong role="status"></strong><progress hidden></progress><button type="button" class="btn btn--small" hidden></button></div>
        <div id="return-summary" hidden></div>
        <div class="campaign-brief" id="campaign-brief"></div>
        <div id="campaign-onboarding"></div>
        <section id="territory" class="campaign-map-section" data-campaign-page="map">
          <details class="season-goals" id="season-goals" hidden></details><div id="campaign-map"></div>
          <p id="legacy-map-rules">Каждые 6 игровых часов узел сравнивает принятые комплекты обеих фракций. Комплект требует ${goods(SUPPLY).toLowerCase()}. За цикл учитывается до четырёх комплектов. При равном счёте узел остаётся у прежнего владельца, если есть снабжение. Для победы удерживайте узел два цикла подряд и соберите ретранслятор.</p>
          <div id="campaign-cycles"></div>
        </section>
        <section id="tasks" class="campaign-panel" data-campaign-page="tasks" hidden></section>
        <section id="production" class="campaign-panel" data-campaign-page="factory">
          <h2>Завод и склады</h2>
          <section id="factory-flow" tabindex="-1" hidden></section>
          <div id="factory-municipal"></div>
          <div id="campaign-factory"></div>
          <h3>Склады фракции</h3>
          <div id="campaign-warehouses" class="campaign-warehouse-grid"></div>
          <p>Сервер обновляет выпуск каждую игровую минуту. Станции ячеек автоматически получают литий со своего склада. Склад принимает продукцию только от отмеченных станций отгрузки. При заполнении склада их выпуск останавливается.</p>
        </section>
        <section id="fleet" class="campaign-panel" data-campaign-page="fleet">
          <h2>Транспортный флот</h2>
          ${mode === 'multiplayer' ? '<a id="fleet-plan" class="btn" href="#votes/plan" hidden>Составить план снабжения</a>' : ''}
          <div id="fleet-receipt" role="status"></div>
          <div id="campaign-fleet"></div>
          <div class="campaign-row">
            <button class="btn" data-command="commission">Ввести ${TRANSPORT.cargo[0]} в строй</button>
            <a class="btn" id="compare-cargo" href="#research/cargo">Сравнить способы сборки</a>
          </div>
          <p id="campaign-commission-bill">Использует готовый дрон своего завода или комплект в хабе (${goods(ASSEMBLY).toLowerCase()}).</p>
        </section>
        <div id="municipal-order" data-campaign-page="economy" tabindex="-1"></div>
        <section id="market" class="campaign-panel" data-campaign-page="economy">
          <h2>Контракты</h2>
          <div id="campaign-contracts"></div>
          ${mode === 'solo' ? '<p>Кооперативы резервируют только полную партию. Прогноз учитывает текущие заказы и доступный флот. За непринятый товар деньги вернут в конце срока.</p>' : ''}
        <p>Без указанного поставщика заказ доставляется в хаб. Прямой заказ приходит на завод заказчика, который оплачивает перевозку.</p>
          <form class="campaign-form" id="campaign-contract">
            <label>Товар<select name="good">${(mode === 'solo' ? soloGoods : cargoGoods).map(good => option(good, ITEM_LABELS[good])).join('')}</select></label>
            <label>Количество<input name="quantity" type="number" value="4" min="1" max="150" required></label>
            <label>Цена за единицу<input name="price" type="number" value="15" min="1" max="1000" required></label>
            <label>Срок, игровых часов<input name="hours" type="number" value="6" min="1" max="24" required></label>
            <label data-full>Поставщик<select name="supplier" id="campaign-supplier"><option value="">Открытый заказ в хаб</option></select></label>
            ${mode === 'solo' ? `<div class="solo-quote" role="status" hidden><strong></strong><p></p><button class="btn btn--small" type="button" hidden></button></div>` : ''}
            <button type="submit" class="btn btn--primary">Открыть контракт</button>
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
          <div id="campaign-legacy-identity" hidden></div>
          <button class="btn" data-command="logout">Выйти</button>
        </details>
      </div>
      <footer ${mode === 'multiplayer' ? 'hidden' : ''}><a class="btn" href="${campaignUrl('workshop')}">Локальная мастерская</a></footer>
    </div>`;
}

export async function mountDashboard(root: HTMLElement, initialError?: string, access: CampaignAccess = multiplayerCampaign): Promise<void> {
  renderMarkup(root, access.mode);
  bindAuthValidation(root);
  const training = access.mode === 'training' ? await import('./training') : null;
  let current: CampaignView | null = null;
  let supply: SupplyOption[] = [];
  let soloVehicle: string | undefined;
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

  const updateQuote = bindSoloOrder(find<HTMLFormElement>('#campaign-contract'), access);

  function showIdentity(loginName: string | null): void {
    find('#campaign-identity').textContent = loginName ? `Логин · ${loginName}` : 'Настройте вход по логину и паролю для своего завода.';
    set('campaign-legacy-identity', loginName === null ? authForm('credentials') : '');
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

  function entryScreen(screen: 'login' | 'setup' | 'connection'): void {
    find('#campaign-entry').hidden = false;
    find('footer').hidden = true;
    for (const id of ['connection', 'login', 'setup']) find('#campaign-' + id).hidden = id !== screen;
    find('#entry-lesson').closest('a')!.hidden = screen === 'setup';
  }

  async function checkCredit(lesson: typeof import('./training')) {
    const key = campaignKey();
    async function check() {
      if (!key || key !== campaignKey()) return false;
      const proof = lesson.unsubmittedLesson();
      const result = await trainingCredit(proof);
      if (proof && result.completed) await lesson.markLessonSubmitted(proof);
      return result.completed;
    }
    return navigator.locks ? navigator.locks.request('room-factory-lesson-credit', check) : check();
  }

  const joinForm = find<HTMLFormElement>('#campaign-join');
  const updateLobby = bindLobby(joinForm);

  async function refreshLobby() {
    if (busy || refreshing || document.hidden || current || joinForm.hidden) return;
    const key = campaignKey();
    refreshing = true;
    try {
      const lobby = await readLobby();
      if (!current && key === campaignKey() && !busy) {
        updateLobby(lobby);
        find('[data-credit-status]').textContent = 'Обучение зачтено. Выберите сторону и специализацию.';
      }
    } catch {
      find('[data-credit-status]').textContent = 'Нет связи с лобби. Показаны последние данные о местах.';
    } finally {
      refreshing = false;
    }
  }

  async function showSetup(): Promise<void> {
    const lesson = await import('./training');
    const key = campaignKey();
    const status = find('[data-credit-status]');
    const retry = find('[data-command="check-training"]');
    entryScreen('setup');
    find('#campaign-join').hidden = find('#campaign-setup-training').hidden = retry.hidden = true;
    status.hidden = false;
    status.textContent = 'Проверяем зачёт обучения…';
    root.scrollTop = 0;
    try {
      const credited = await checkCredit(lesson);
      if (key !== campaignKey()) return;
      const progress = lesson.trainingProgress();
      find('#campaign-setup-training').hidden = credited;
      find('#campaign-setup-training a').hidden = progress === 'complete';
      find('#campaign-setup-training button').hidden = progress !== 'complete';
      find('#campaign-setup-training a').textContent = progress === 'started' ? 'Продолжить обучение' : 'Пройти обучение';
      if (credited) {
        status.textContent = 'Обучение зачтено. Проверяем свободные места…';
        try {
          const lobby = await readLobby();
          if (key !== campaignKey()) return;
          updateLobby(lobby, true);
          joinForm.hidden = false;
        } catch {
          status.textContent = 'Зачёт сохранён. Лобби недоступно, повторите подключение.';
          retry.hidden = false;
          return;
        }
      }
      status.hidden = !credited && progress !== 'complete';
      status.textContent = credited ? 'Обучение зачтено. Выберите сторону и специализацию.'
        : 'Локальная запись уже использована. У этого аккаунта пока нет зачёта.';
    } catch (error) {
      if (key !== campaignKey()) return;
      status.textContent = error instanceof CampaignRequestError ? error.message : 'Не удалось проверить зачёт. Прогресс остался на устройстве.';
      retry.hidden = false;
      find('#campaign-setup-training').hidden = false;
    }
  }

  async function saveCredit(status: HTMLElement): Promise<void> {
    const key = campaignKey();
    if (!key || !training) {
      status.textContent = 'Результат сохранён на устройстве. Войдите в штаб здесь, чтобы зачесть урок в аккаунте.';
      return;
    }
    status.textContent = 'Проверяем результат на сервере…';
    try {
      const credited = await checkCredit(training);
      if (key === campaignKey()) status.textContent = credited
        ? 'Зачёт сохранён в аккаунте. Можно продолжить с другого устройства.'
        : 'Эта запись уже использована. Для текущего аккаунта пройдите урок заново.';
    } catch {
      status.textContent = 'Зачёт пока только на устройстве. При входе в штаб проверка повторится.';
    }
  }

  function showLesson(view: CampaignView): void {
    if (!training) return;
    const delivery = deliveryLesson(view, training.trainingOrderId);
    find('#campaign-nav').hidden = find('#campaign-brief').hidden = find('footer').hidden = true;
    find('#legacy-map-rules').hidden = find('#campaign-cycles').hidden = true;
    for (const section of root.querySelectorAll<HTMLElement>('[data-campaign-page]')) {
      section.hidden = !delivery || section.id !== 'territory';
    }
    if (!delivery) {
      const progress = training.trainingSummary(view);
      set('campaign-learning', `<section class="campaign-panel lesson-start" aria-label="Обучение кампании">
        <span class="frontier-kicker">01 / Учебная линия</span>
        <h2>Первая поставка</h2>
        <p>Постройте линию на заводе, выпустите две пластины и доставьте их в сборочный хаб.</p>
        <p>${escape(progress.text)}</p>
        <a class="btn btn--primary" href="${campaignUrl('factory', 'training')}&mode=3d">Открыть 3D-завод</a>
        <p><small>Пока урок хранится на этом устройстве. После приёмки войдите в штаб здесь, чтобы сохранить зачёт в аккаунте.</small></p>
        ${view.player.factory.buildings.length ? '<button type="button" class="btn" data-command="reset-training">Начать обучение заново</button>' : ''}
      </section>`);
      return;
    }
    set('campaign-learning', deliveryProgress(delivery));
    frontier.update(view, delivery);
    const next = root.querySelector<HTMLAnchorElement>('[data-lesson-next]');
    if (next && !next.hasAttribute('href')) {
      next.href = campaignUrl('map');
      if (!campaignKey()) next.textContent = 'Войти в штаб и выбрать фракцию';
      void saveCredit(find('[data-lesson-credit]')).then(() => {
        if (next.isConnected) next.scrollIntoView({ block: 'nearest', behavior: 'instant' });
      });
    }
  }

  let generation = 0;
  let rosterNotice = '';
  let batchTimer = 0;
  const connection = mountConnection(find('#campaign-sync'),access.mode,()=>void refreshView());

  function show(view: CampaignView): void {
    if (!training && current && isStaleCampaignView(current, view)) return;
    connection.accept(view);
    window.clearTimeout(batchTimer);
    if (view.catchUpTo) batchTimer=window.setTimeout(()=>void refreshView(),100);
    if (current===view) return;
    if (view.startedAt !== null || current?.player.id !== view.player.id || view.world?.season !== current?.world?.season)
      rosterNotice = '';
    else if (current.player.faction !== view.player.faction)
      rosterNotice = 'Переход подтверждён. Ваша фракция — ' + FACTION_NAMES[view.player.faction] + '.';
    else if (current.world?.swaps?.some(entry => entry.author === view.player.id)
      && !view.world?.swaps?.some(entry => entry.author === view.player.id))
      rosterNotice = 'Заявка на обмен закрыта. Вы остались в своей фракции.';
    else if (view.world?.swaps?.some(entry => entry.author === view.player.id)) rosterNotice = '';
    if (current && (view.world?.season !== current.world?.season || view.player.faction !== current.player.faction)) {
      soloVehicle = undefined;
      resolvedLocation = '';
      if (view.startedAt === null) history.replaceState(history.state, '', '#territory');
    }
    current = view;
    find('#campaign-entry').hidden = true;
    find('footer').hidden = false;
    find('#campaign-body').hidden = false;
    find('#campaign-nav').hidden = false;
    const player = view.player;
    if (training) {
      showLesson(view);
      return;
    }
    const hub = hubId(player.faction);
    const active = view.startedAt !== null && !view.ended;
    const next = CYCLE_MINUTES - view.minute % CYCLE_MINUTES;
    const count = view.players.filter(member => member.faction === player.faction).length;
    const full = !!view.world;
    const municipal = full ? municipalJob(view) : undefined;
    for (const control of root.querySelectorAll<HTMLElement>('[data-full]')) control.hidden = !full;
    find('#legacy-map-rules').hidden = full;
    find('#campaign-cycles').hidden = full;
    const durationLimit = view.world?.duration ?? CAMPAIGN_MINUTES;
    const stage = view.ended ? (view.winner ? `Победа · ${FACTION_NAMES[view.winner]}` : 'Кампания завершена без победителя')
      : active ? `Цикл ${Math.floor(view.minute / CYCLE_MINUTES) + 1} · до расчёта ${duration(next)} · до конца ${duration(durationLimit - view.minute)}`
      : 'Ожидание запуска';
    const remaining = durationLimit - view.minute;
    const timeLabel = remaining >= 1440 ? `${Math.floor(remaining / 1440)} д ${Math.floor(remaining % 1440 / 60)} ч` : duration(remaining);
    const starter = starterObjective(player);
    const starterDetail = starter?.exporting && view.startedAt === null
      ? 'Отгрузка включена. Выпуск пойдёт после запуска сезона.' : starter?.detail ?? '';
    const choosing = access.specialization?.available(view);
    const waiting = view.startedAt === null && !view.ended;
    const flow = factoryFlow(view);
    const alert = flow && flowAlert(flow);
    supply = flow ? supplyOptions(view, flow) : [];
    find('#factory-flow').hidden = !flow;
    set('factory-flow', flow ? supplyPanel(view, flow, supply, access.mode === 'multiplayer') : '');
    const organizer = view.host === player.id;
    const launch = waitingNote(view.players, organizer);
    set('campaign-brief', `
      <div class="frontier-player"><span class="frontier-faction-dot" data-owner="${player.faction}"></span><div><small>${FACTION_NAMES[player.faction]}</small><strong>${escape(player.name)}</strong></div></div>
      <div class="frontier-stat"><small>Кредиты</small><strong>${player.factory.credits.toLocaleString('ru-RU')}</strong></div>
      <div class="frontier-stat"><small>${active ? 'До расчёта' : 'Сезон ' + (view.world?.season ?? 1)}</small><strong>${active ? duration(next) : stage}</strong></div>
      <div class="frontier-stat frontier-season"><small>${active ? 'Сезон ' + (view.world?.season ?? 1) : 'Участников фракции'}</small><strong>${active ? timeLabel : count}</strong></div>
      ${waiting && access.mode === 'multiplayer' ? '<a class="btn" id="back-to-lobby" href="#territory">В лобби</a>' : ''}
      ${view.ended && full ? '<a class="btn btn--primary" href="#journal/archive">Итоги и новый сезон</a>' : ''}
      ${municipal && !municipal.order && starter?.complete && active && !player.contribution?.total.orders ? '<a class="btn" href="#exchange/municipal">Найти работу</a>' : ''}
      ${alert ? `<a class="flow-alert" href="#production/supply">${escape(alert)} →</a>` : ''}
      <a class="btn frontier-factory-link" href="${campaignUrl('factory', access.mode)}&mode=3d">На завод ↗</a>
      <a class="btn" href="${campaignUrl('factory', access.mode)}&mode=ar" aria-label="Открыть завод в AR">В AR</a>`);
    set('campaign-onboarding', `${waiting ? `<section class="campaign-panel lobby-wait">
      ${rosterNotice ? `<strong role="status">${escape(rosterNotice)}</strong>` : ''}
      ${choosing ? `<h2>Выберите специализацию</h2>
        <p>Вы управляете сезоном. Выбор сохраняется сразу. Сменить линию можно до запуска или первой настройки завода.</p>
        <div id="solo-specialization" class="role-cards" role="radiogroup" aria-label="Специализация">${roleCards(player.role)}</div>`
        : `<p>${access.mode === 'solo' ? 'Вы запускаете сезон. Остальные заводы работают под управлением ИИ.' : launch.detail}</p>`}
      <div class="lobby-launch"><strong>${ROLE_NAMES[player.role]} · ${ITEM_LABELS[player.role]}</strong>
        ${organizer ? `<button class="btn btn--primary" data-command="start" ${launch.ready ? '' : 'disabled'}>Начать кампанию</button>` : ''}
        ${access.mode === 'multiplayer' && full ? launchPanel(view, launch.ready) : ''}
      </div>
      ${access.mode === 'multiplayer' ? rosterPanel(view) : ''}
      </section>` : ''}
      ${starter && !starter.complete && !view.ended && !choosing ? `<section class="starter-brief"><div><strong>${escape(starter.title)}</strong>
        <p>${escape(starterDetail)}</p></div>
        <a class="btn btn--primary" href="${campaignUrl('factory', access.mode)}&mode=3d">${starter.station ? 'Проверить станцию' : 'Достроить линию'}</a>
      </section>` : ''}`);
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
    const salvage = player.policy?.salvage;
    const pending = cargoSize(salvage?.cargo ?? {});
    const spares = (Object.entries(salvage?.equipment ?? {}) as [EquipmentId, number[]][])
      .filter(([, units]) => units.length > 0).map(([id, units]) => `${EQUIPMENT[id].name} × ${units.length}`);
    const ownWarehouse = view.warehouses.find(store => store.id === factoryId(player.id));
    const availableDrones = ownWarehouse?.stock.drone ?? 0;
    const hasWarehouseRoom = !!ownWarehouse && warehouseLoad(ownWarehouse) < ownWarehouse.capacity;
    const condition = view.catchUpTo ? 'Досчёт' : !active ? 'Симуляция остановлена' :
      player.offline?.through===view.minute ? 'Предел 24 ч · ждём следующего тика' :
      factoryIssues(view)[0]?.label ?? (energy.brownout ? 'Недостаточно энергии' : 'Питание в норме');
    const shed = player.policy?.status?.shed?.length ?? 0;
    const choices = ports.map(building => {
      const isOn = player.ports.includes(building.id);
      return `<label class="campaign-check"><input type="checkbox" data-port="${escape(building.id)}" ${isOn ? 'checked' : ''} ${view.ended ? 'disabled' : ''}>
        ${escape(building.type === 'extractor' ? ITEM_LABELS[building.resource ?? 'ore'] : recipeOf(building).label)} · этаж ${(building.level ?? 0) + 1} · ${building.x + 1}, ${building.z + 1}</label>`;
    }).join('');
    set('campaign-factory', `${availableDrones && full ? `<div class="fleet-ready">
      <strong>На складе · готовые дроны × ${availableDrones}</strong>
      <a class="btn btn--small" href="#fleet/commission">Ввести в строй как ${TRANSPORT.cargo[0]} →</a></div>` : ''}
      <div class="campaign-row">
      <a class="btn btn--primary" href="${factory}&mode=3d">Открыть 3D-завод</a>
      <a class="btn" href="${factory}">Открыть AR-завод</a>
      </div><p>Сеть ${Number(energy.demand.toFixed(1))}/${Number(energy.supply.toFixed(1))} · ${escape(condition)}${shed ? ` · Отключено по приоритету ${shed}` : ''}</p>
      ${full ? `<section class="campaign-specialization"><h3>${starter ? escape(starter.title) : ROLE_NAMES[player.role]}</h3>
        ${starterDetail ? `<p>${escape(starterDetail)}</p>` : ''}<p>${escape(specializationBenefit(player.role))}</p>
        </section>` : ''}
      <p><strong>Выпуск на склад</strong> · ${escape(goods(player.produced))}</p>
      ${full ? `<p>За последний игровой час · ${factoryOutputInLastHour(player.policy, view.minute)} ед. · запас мощности ${Math.max(0, Number((energy.supply - energy.demand).toFixed(1)))}</p>` : ''}
      ${pending || spares.length ? `<details><summary>Лоток демонтажа</summary>
      ${pending ? `<p>${escape(goods(salvage!.cargo))}</p><button class="btn btn--small" data-command="claim-salvage" ${!hasWarehouseRoom || view.ended ? 'disabled' : ''}>Перенести груз на склад</button>` : ''}
      ${spares.length ? `<p>${escape(spares.join(' · '))}. Устанавливается через инспектор станка.</p>` : ''}</details>` : ''}
      <details id="factory-ports" open><summary>Станции отгрузки</summary>${choices || '<p>Постройте производственный модуль.</p>'}</details>`);
    set('campaign-warehouses', view.warehouses.map(store => `<article${store.id===factoryId(player.id) ? ' id="personal-stock"' : ''}>
      <h4>${escape(store.label)}</h4>
      ${full && store.id === factoryId(player.id) ? '<a class="btn btn--small" href="#exchange/municipal">Муниципальные заказы</a>' : ''}
      ${capacityBar(store)}
      <p>${warehouseLoad(store)}/${store.capacity} · ${escape(goods(store.stock))}</p>
      ${Object.entries(store.reservations ?? {}).map(([id, cargo]) => `<p>${escape(id)} · Резерв ${escape(goods(cargo))}</p>`).join('')}</article>`).join(''));

    set('campaign-fleet', `<div class="frontier-fleet-grid">${view.drones.map(drone => fleetCard(view, drone)).join('')}</div>`);
    set('fleet-receipt', fleetReceipt(view,soloVehicle));
    const commission = find<HTMLButtonElement>('[data-command=commission]');
    commission.textContent = full ? `Переоборудовать дрон в ${TRANSPORT.cargo[0]}` : `Ввести ${TRANSPORT.cargo[0]} в строй`;
    commission.disabled = !active || full && !availableDrones;
    find('#compare-cargo').hidden = !full;
    set('campaign-commission-bill', full
      ? `На заводе свободно дронов · ${availableDrones}. Переоборудование расходует один. База — ваш завод. Рейс назначается отдельно.${access.mode === 'multiplayer' ? ' Нужны голоса 51% состава.' : ''} Для сборки в хабе выберите ${TRANSPORT.cargo[0]} ниже · ${goods(CARGO_COMPONENTS).toLowerCase()}.`
      : `Использует готовый дрон своего завода или комплект в хабе (${goods(ASSEMBLY).toLowerCase()}).`);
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
        ${access.mode === 'solo' ? escape(orderProgress(view, contract)) : ''}
        ${contract.project ? `<a class="btn btn--small" href="#projects/${contract.project}">К стройплощадке</a>` : ''}
        ${trackingLinks(view,contract.id)}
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
        ${contributionCards(player.contribution?.cycles[currentCycle] ?? emptyContribution())}
        ${workHistory(view)}`);
    }
    set('campaign-events', view.events.length ? view.events.slice(-40).reverse().map(event => `<li><time>${duration(event.minute)}</time><span>${escape(event.message)}</span></li>`).join('') : '<li>Событий пока нет.</li>');
    showWorld(view);
    if (access.mode === 'multiplayer') {
      const shortcut = find('#vote-shortcut');
      const count = waitingVotes(view, player).length;
      shortcut.hidden = !full;
      shortcut.querySelector('b')!.textContent = String(count);
      shortcut.title = `Ждут вашего голоса · ${count}`;
      shortcut.setAttribute('aria-description', shortcut.title);
      find('#fleet-plan').hidden = !full || !active;
      showGovernance?.(view);
    }
    showBoard(view);
    const card = municipal ? municipalCard(view, municipal) : '';
    for (const id of ['municipal-order', 'board-municipal', 'factory-municipal']) {
      const section = find('#' + id);
      const focused = section.contains(document.activeElement);
      set(id, card);
      if (focused && !section.contains(document.activeElement)) {
        section.querySelector<HTMLElement>('button:not(:disabled),a')?.focus({ preventScroll: true });
      }
    }
    find('#season-goals').hidden = !full;
    if (full) {
      const goals = find('#season-goals');
      const focused = goals.contains(document.activeElement) ? document.activeElement : null;
      set('season-goals',seasonPanel(view));
      if (focused && !focused.isConnected) {
        const selector = focused instanceof HTMLAnchorElement ? `a[href="${focused.hash}"]` : 'summary';
        goals.querySelector<HTMLElement>(selector)?.focus({preventScroll:true});
      }
      frontier.update(view);
    }
    applyPage();
    for (const selector of ['#campaign-contract [type=submit]', '#campaign-lithium button']) {
      find<HTMLButtonElement>(selector).disabled = !active;
    }
    updateQuote?.(view);
  }

  async function run(action: () => Promise<void>): Promise<boolean> {
    if (busy) return false;
    busy = true;
    try {
      await action();
      message('');
      return true;
    } catch (error) {
      if (!(error instanceof UnconfirmedCommand)) message(error instanceof Error ? error.message : 'Ошибка запроса.');
      return false;
    } finally {
      busy = false;
    }
  }

  const command = async (value: CampaignCommand): Promise<boolean | 'proposal'> => {
    if (connection.blocked) {
      connection.explain();
      void refreshView();
      return false;
    }
    const voting = access.mode === 'multiplayer' && (value.type === 'vote' || !!current && requiresFactionVote(current, value));
    let proposed = false;
    let failed = '';
    const ok = await run(async () => {
      const assembling = value.type === 'commission' || value.type === 'world' && value.command.action === 'assemble';
      generation++;
      let view: CampaignView;
      try {
        view = await access.send(value,current ?? undefined);
      } catch (error) {
        if (error instanceof UnconfirmedCommand || error instanceof CampaignRequestError && error.code==='refresh-required') {
          if (error instanceof UnconfirmedCommand) {
            message('');
            connection.fail(error.id);
          }
          window.setTimeout(()=>void refreshView(),50);
        }
        throw error;
      }
      // A solo assembly appends exactly one vehicle under the save lock.
      if (assembling && access.mode === 'solo') soloVehicle = view.drones.at(-1)?.id;
      const proposal = voting ? matchingProposal(view.factionProposals ?? [], view.player.id, value) : undefined;
      proposed = value.type !== 'vote' && proposal?.status === 'pending';
      if (proposal?.status === 'failed') failed = proposal.reason ?? 'Не удалось исполнить одобренное предложение.';
      show(view);
      if (assembling && !failed && find('#fleet-receipt').textContent) {
        find('#fleet-receipt').scrollIntoView({ block:'center', behavior:'instant' });
        find('#fleet-receipt').querySelector<HTMLElement>('button,a')?.focus({ preventScroll:true });
      }
    });
    if (failed) {
      message(failed);
      return false;
    }
    if (proposed) {
      // The dispatcher tracks its own vote and flight status.
      if (value.type !== 'route' && value.type !== 'launch' && !(value.type === 'world' && value.command.action === 'project-contract')) {
        message('Предложение вынесено на голосование. Откройте раздел «Голосования».', true);
      }
      return 'proposal';
    }
    return ok;
  };
  let resolvedLocation = '';
  const frontier = mountFrontierMap(find('#campaign-map'), command, access.mode === 'multiplayer', hash => {
    // The dispatcher already applied this selection. A subsequent state poll
    // must not reopen the map, reset its scroll or discard the focused form.
    history.replaceState(history.state,'',hash);
    resolvedLocation = `${current?.player.id}:${location.hash}`;
  });
  const pages: Record<string, string> = { territory: 'map', fleet: 'fleet', production: 'factory',
    market: 'economy', exchange: 'economy', research: 'progress', projects: 'progress', journal: 'journal', votes: 'votes', tasks: 'tasks' };
  function applyPage() {
    if (training) return;
    const [pageKey, target, depot] = location.hash.slice(1).split('/', 3);
    const page = pageKey === 'votes' && access.mode !== 'multiplayer' ? 'map' : pageKey && Object.hasOwn(pages, pageKey) ? pages[pageKey] : 'map';
    for (const section of root.querySelectorAll<HTMLElement>('[data-campaign-page]')) {
      section.hidden = section.dataset.campaignPage !== page || !!current?.world && section.id === 'legacy-project';
    }
    const lobbyLink = find('#back-to-lobby');
    if (lobbyLink) lobbyLink.hidden = page === 'map';
    find('#campaign-onboarding').hidden = !!lobbyLink && page !== 'map';
    if (page === 'votes' && find('.campaign-message').dataset.notice === 'true') message('');
    find('#return-summary').classList.toggle('outside-overview',!!target || page!=='map' && page!=='tasks');
    if (page === 'progress' && current?.world) {
      const area = pageKey === 'projects' ? 'projects' : target === 'cargo' ? 'cargo-comparison' : 'research';
      for (const id of ['projects','cargo-comparison','research']) find('#'+id).hidden = id !== area;
      for (const link of root.querySelectorAll<HTMLAnchorElement>('.growth-tabs a'))
        link.setAttribute('aria-current',String(link.hash === (area === 'cargo-comparison' ? '#research/cargo' : '#'+area)));
    }
    for (const link of root.querySelectorAll<HTMLAnchorElement>('#campaign-nav a, #vote-shortcut')) {
      if (pages[link.hash.slice(1)] === page) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    const scope = `${current?.player.id}:${location.hash}`;
    if (!current || scope === resolvedLocation) return;
    resolvedLocation = scope;
    root.scrollTo({ top: 0, behavior: 'instant' });
    if (pageKey === 'territory' && target === 'municipal' && depot) {
      frontier.openMunicipal(depot);
      return;
    }
    frontier.closeMunicipal();
    if (pageKey === 'journal' && target === 'archive') {
      const area = find('#world-record').parentElement!;
      area.tabIndex = -1;
      area.focus({preventScroll:true});
      area.scrollIntoView({block:'start', behavior:'instant'});
    } else if (pageKey==='journal' && (target==='contribution' || target==='events') || pageKey==='production' && target==='stock') {
      const area=find(target==='stock' ? '#personal-stock' : '#campaign-'+target);
      if (!area) return;
      area.tabIndex=-1;
      area.focus({preventScroll:true});
      area.scrollIntoView({block:'start',behavior:'instant'});
    } else if (pageKey === 'fleet' && target === 'commission') {
      const button = find('[data-command=commission]');
      button.scrollIntoView({ block:'center', behavior:'instant' });
      button.focus({ preventScroll:true });
    } else if (pageKey === 'territory' && (target === 'vehicle' || target === 'plan') && depot) {
      const vehicle = current.drones.find(d => encodeURIComponent(d.id) === depot);
      if (vehicle && current.world) frontier.openLogistics(vehicle.id,target === 'plan');
    } else if (pageKey === 'production' && (target === 'supply' || target === 'ports')) {
      const area = find(target === 'ports' ? '#factory-ports' : '#factory-flow');
      if (area instanceof HTMLDetailsElement) area.open = true;
      area.scrollIntoView({ block: 'start', behavior: 'instant' });
      (area.querySelector('summary') ?? area).focus({ preventScroll: true });
    } else if (target === 'supply' && depot) {
      const item = supply.find(option => optionKey(option) === depot);
      if (pageKey === 'territory' && item?.route) frontier.prepareDispatch(item.route);
      else if (pageKey === 'market' && item?.kind === 'direct')
        reviewPurchase(find<HTMLFormElement>('#campaign-contract'), item, access.mode === 'multiplayer');
      else if (pageKey === 'exchange' && item && (item.kind === 'sell' || item.kind === 'market'))
        reviewPurchase(find<HTMLFormElement>('[data-world-form="order"]'), item, access.mode === 'multiplayer');
      else {
        message('Запас или доступность транспорта изменились. Проверьте варианты снабжения.');
        location.hash = 'production/supply';
      }
    } else if (page === 'votes' && target) {
      const focus = target === 'plan' ? root.querySelector<HTMLElement>('#votes details')
        : [...root.querySelectorAll<HTMLElement>('[data-faction-proposal]')].find(card => encodeURIComponent(card.dataset.factionProposal!) === target);
      if (focus instanceof HTMLDetailsElement) focus.open = true;
      if (focus) {
        (focus.querySelector('summary') ?? focus).focus({ preventScroll: true });
        focus.scrollIntoView({ block: 'start', behavior: 'instant' });
      }
    } else if (pageKey === 'territory' && target === 'dispatch' && depot) {
      frontier.reviseDispatch(depot);
    } else if (pageKey === 'territory' && target && /^\d+$/.test(target)) {
      find<HTMLDetailsElement>('#season-goals').open = false;
      frontier.openSector(Number(target), depot);
      find('#campaign-map').scrollIntoView({block:'start',behavior:'instant'});
    } else if (pageKey === 'projects' && target && current.world) {
      const detail = find('[data-project-detail]');
      detail.focus({preventScroll:true});
      detail.scrollIntoView({block:'start',behavior:'instant'});
    } else if (pageKey === 'projects' || pageKey === 'research') {
      const header = find('.campaign-header');
      const inset = getComputedStyle(header).position === 'sticky' ? header.getBoundingClientRect().bottom : root.getBoundingClientRect().top;
      const top = find(target === 'cargo' ? '#cargo-comparison' : '.growth-tabs').getBoundingClientRect().top - inset;
      root.scrollTo({ top: root.scrollTop + top - 12, behavior: 'instant' });
    } else if (pageKey === 'market' && target) {
      try {
        const contract = document.getElementById(`contract-${decodeURIComponent(target)}`);
        contract?.scrollIntoView({ block: 'center', behavior:'instant' });
        contract?.focus({ preventScroll: true });
      } catch {
        // A malformed fragment still opens the market.
      }
    } else if (pageKey === 'exchange' && target === 'municipal' && current.world) {
      const offer = find('#municipal-order');
      offer.tabIndex = -1;
      offer.scrollIntoView({ block: 'center', behavior: 'instant' });
      offer.focus({ preventScroll: true });
    } else if (pageKey === 'exchange' && isGood(target)) {
      const form = root.querySelector<HTMLFormElement>('[data-world-form="order"]');
      if (!current.world || !form) return;
      const good = form.elements.namedItem('good') as HTMLSelectElement;
      const side = form.elements.namedItem('side') as HTMLSelectElement;
      good.value = target;
      side.value = 'ask';
      if (depot) {
        const market = form.elements.namedItem('market') as HTMLSelectElement;
        market.value = '';
        market.dispatchEvent(new Event('change', { bubbles: true }));
        const bid = current.world.orders.find(entry => encodeURIComponent(entry.id) === depot && entry.side === 'bid'
          && !entry.market && entry.good === target && entry.faction === current!.player.faction && entry.member !== current!.player.id);
        const offer = municipalJob(current).offer;
        const stock = current.warehouses.find(store => store.id === factoryId(current!.player.id))?.stock[target] ?? 0;
        (form.elements.namedItem('quantity') as HTMLInputElement).value = String(Math.min(stock, bid?.amount ?? offer.quantity));
        (form.elements.namedItem('price') as HTMLInputElement).value = String(bid?.price ?? (access.mode === 'solo' ? Math.min(SOLO_BUY_LIMIT, offer.price) : offer.price));
        if (!bid && depot !== 'sell') message('Покупатель снял заявку. Проверьте цену и объём перед продажей.');
      }
      form.scrollIntoView({ block: 'center' });
      good.focus({ preventScroll: true });
    }
  }
  window.addEventListener('hashchange', () => {
    if (current?.world && /^(#research|#projects)/.test(location.hash)) showWorld(current);
    applyPage();
    updateQuote?.(current);
  });
  const showWorld = mountWorldUi(root, value => {
    const action = { type: 'world', command: value } as const;
    if (value.action !== 'project-contract' || !current) {
      void command(action);
      return;
    }
    const before = new Set(current.contracts.map(order => order.id));
    const hash = location.hash;
    void command(action).then(ok => {
      if (!ok || !current || hash !== location.hash) return;
      if (ok === 'proposal') {
        const ballot = matchingProposal(current.factionProposals ?? [],current.player.id,action);
        if (ballot) location.hash = 'votes/' + encodeURIComponent(ballot.id);
        return;
      }
      const order = current.contracts.find(c => !before.has(c.id) && c.buyer === current!.player.id &&
        c.project === value.project && c.good === value.good && c.quantity === value.quantity && c.price === value.price);
      if (order) {
        const details = root.querySelector<HTMLDetailsElement>('[data-project-orders]');
        if (details) details.open = false;
        location.hash = 'market/' + encodeURIComponent(order.id);
      }
    });
  }, access.mode);
  const showGovernance = access.mode === 'multiplayer' ? mountGovernanceUi(find('#votes'), command) : undefined;
  const showBoard = mountFactionBoard(find('#tasks'),find('#return-summary'),access.mode);

  async function authenticate(form: HTMLFormElement, action: () => Promise<void>): Promise<void> {
    if (busy || !validateAuth(form)) return;
    const submit = form.querySelector('button')!;
    submit.disabled = true;
    busy = true;
    message('');
    try {
      await action();
    } catch (error) {
      showAuthFailure(form, error);
    } finally {
      busy = false;
      submit.disabled = false;
    }
  }

  function enterHeadquarters(view: CampaignView): void {
    if (new URLSearchParams(location.search).get('campaign') === 'factory') {
      location.reload();
      return;
    }
    show(view);
    void loadIdentity();
  }

  root.addEventListener('submit', event => {
    event.preventDefault();
    const form = event.target as HTMLFormElement;
    const data = new FormData(form);
    const str = (key: string) => String(data.get(key) ?? '');
    const num = (key: string) => Number(str(key));
    switch (form.id) {
      case 'offer-swap':
        if (current?.world) void command({ type: 'world', command: {
          action: 'offer-swap', season: current.world.season, target: str('target'),
        } });
        break;
      case 'campaign-sign-in':
        void authenticate(form, async () => {
          const result = await login({ login: str('login'), password: str('password') });
          saveCampaignKey(result.key);
          form.reset();
          if (result.view) enterHeadquarters(result.view);
          else await showSetup();
        });
        break;
      case 'campaign-register':
        void authenticate(form, async () => {
          const result = await register({ login: str('login'), password: str('password'), confirmPassword: str('confirmPassword') });
          saveCampaignKey(result.key);
          form.reset();
          await showSetup();
        });
        break;
      case 'campaign-join':
        void run(async () => {
          if (form.querySelector<HTMLButtonElement>('button[type=submit]')!.disabled) return;
          const view = await join(Object.fromEntries(data));
          form.reset();
          enterHeadquarters(view);
        }).then(ok => { if (!ok) void refreshLobby(); });
        break;
      case 'campaign-credentials':
        void authenticate(form, async () => {
          const result = await setCampaignCredentials({ login: str('login'), password: str('password'), confirmPassword: str('confirmPassword') });
          saveCampaignKey(result.key);
          form.reset();
          showIdentity(result.login);
        });
        break;
      case 'campaign-contract': {
        const good = cargoGoods.find(item => item === str('good'));
        if (!good || form.querySelector<HTMLButtonElement>('[type=submit]')?.disabled) break;
        void command({ type: 'contract', good, quantity: num('quantity'), price: num('price'), hours: num('hours'),
          supplier: str('supplier') || undefined }).then(ok => {
          if (!ok || !updateQuote || !current) return;
          const order = current.contracts.at(-1);
          if (order) location.hash = 'market/' + encodeURIComponent(order.id);
        });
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
    if (orderLink) {
      find<HTMLSelectElement>('#campaign-supplier').value = orderLink.dataset.orderSupplier ?? '';
      updateQuote?.(current);
    }
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-command]');
    if (!button) return;
    const id = button.dataset.id ?? '';
    switch (button.dataset.command) {
      case 'retry': void connect(); break;
      case 'check-training': void showSetup(); break;
      case 'reset-training':
        if (window.confirm('Начать обучение заново? Локальный прогресс будет сброшен. Зачёт в аккаунте сохранится.')) {
          void run(async () => {
            await (training ?? await import('./training')).resetTraining();
            location.assign(campaignUrl('map', 'training'));
          });
        }
        break;
      case 'municipal-order': {
        const cycle = Number(button.dataset.cycle);
        const season = Number(button.dataset.season);
        if (busy) break;
        button.disabled = true;
        void command({ type: 'world', command: { action: 'municipal-order', season, cycle } }).then(async ok => {
          if (!ok && current) {
            try { show(await access.read(current)); } catch { /* The next dashboard refresh retries. */ }
          }
          if (button.isConnected) button.disabled = false;
        });
        break;
      }
      case 'start': void command({ type: 'start' }); break;
      case 'launch':
        if (current?.world) void command({ type: 'launch', season: current.world.season });
        break;
      case 'accept-swap':
      case 'cancel-swap':
        if (current?.world) void command({ type: 'world', command: {
          action: button.dataset.command, season: current.world.season, offer: id,
        } });
        break;
      case 'switch-faction': {
        const faction = FACTIONS.find(entry => entry === id);
        if (faction) void command({ type: 'world', command: { action: 'switch-faction', faction } });
        break;
      }
      case 'commission': void command(current?.world ? { type: 'commission', source: 'factory' } : { type: 'commission' }); break;
      case 'claim-salvage': void command({ type: 'world', command: { action: 'claim-salvage' } }); break;
      case 'track': location.hash = 'territory/vehicle/' + encodeURIComponent(id); break;
      case 'plan-trip': location.hash = 'territory/plan/' + encodeURIComponent(id); break;
      case 'module': void command({ type: 'module', module: id as Module }); break;
      case 'logout':
        void run(async () => {
          try {
            await logoutCampaign();
          } catch (error) {
            if (!(error instanceof CampaignRequestError && error.status === 401)) throw error;
          }
          if (current) saveRouteEdit(current,true);
          saveCampaignKey('');
          location.assign(campaignUrl('map'));
        });
        break;
    }
  });
  root.addEventListener('change', event => {
    const input = event.target as HTMLInputElement;
    if (input.closest('#solo-specialization')) {
      const role = ROLES.find(value => value === input.value);
      const specialization = access.specialization;
      if (current) find<HTMLInputElement>(`#solo-specialization input[value="${current.player.role}"]`).checked = true;
      if (role && specialization) void run(async () => {
        show(await specialization.change(role));
        root.querySelector<HTMLInputElement>('#solo-specialization input:checked')?.focus({ preventScroll: true });
      });
      return;
    }
    const port = input.dataset.port;
    if (port) {
      const desired = input.checked;
      input.checked = !desired;
      void command({ type: 'port', building: port, enabled: desired });
    }
  });

  async function connect(): Promise<void> {
    entryScreen('connection');
    const status = find('#campaign-connection p');
    const retry = find('#campaign-connection button');
    retry.hidden = true;
    status.textContent = 'Подключаемся к штабу…';
    try {
      if (campaignKey()) {
        show(await access.read());
        void loadIdentity();
      } else {
        const { enabled } = await campaignStatus();
        if (!enabled) throw new CampaignRequestError(503, 'Сервер кампании выключен.');
        entryScreen('login');
      }
    } catch (error) {
      if (error instanceof CampaignRequestError && error.code === campaignSetupRequired) {
        await showSetup();
      } else if (error instanceof CampaignRequestError && error.status === 401) {
        saveCampaignKey('');
        entryScreen('login');
        message('Сессия истекла. Войдите снова.');
      } else {
        status.textContent = 'Штаб сейчас недоступен. Обучение, одиночная кампания и мастерская работают без сервера.';
        retry.hidden = false;
      }
    }
  }

  if (access.mode === 'multiplayer') {
    const { trainingProgress } = await import('./training');
    window.setInterval(() => void refreshLobby(), 8000);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && !busy && campaignKey() && !find('#campaign-setup').hidden
        && !find('#campaign-setup-training').hidden) void showSetup();
    });
    const progress = trainingProgress();
    if (progress === 'started') find('#entry-lesson').textContent = 'Продолжить обучение';
    if (progress === 'complete') find('#entry-lesson + small').textContent = 'Пройдено на этом устройстве';
    if (!campaignUsesRemoteApi && !campaignKey() && !new URLSearchParams(location.search).has('campaign')) {
      // A standalone build should not contact a server until the player selects network play.
      find('#campaign-connection p').textContent = 'Присоединяйтесь к фракции и развивайте производство вместе с другими игроками.';
      find('#campaign-connection').insertAdjacentHTML('beforeend',
        `<a class="btn btn--primary" href="${campaignUrl('map')}">Войти в штаб</a>`);
    } else await connect();
  } else {
    try {
      show(await access.read());
    } catch (error) {
      message(error instanceof Error ? error.message : 'Не удалось открыть кампанию.');
    }
    if (initialError && !current) message(initialError);
  }
  async function refreshView() {
    if (!current || document.hidden || busy || refreshing) return;
    refreshing = true;
    const epoch = generation;
    try {
      const view = await access.read(current);
      if (!busy && epoch===generation) {
        const recovered=connection.blocked;
        show(view);
        if (recovered && !connection.blocked) message('');
      }
    } catch (error) {
      if (epoch!==generation || busy) return;
      connection.fail();
      if (error instanceof CampaignRequestError && error.status === 401 && !busy) {
        saveCampaignKey('');
        current = null;
        find('#campaign-nav').hidden = true;
        if (access.mode === 'multiplayer') find('#vote-shortcut').hidden = true;
        find('#campaign-body').hidden = true;
        entryScreen('login');
        message(error.message);
      }
      // Keep the last known campaign state visible while reconnecting.
    } finally {
      refreshing = false;
    }
  }
  if (access.mode==='multiplayer') {
    window.addEventListener('online',refreshView);
    window.addEventListener('offline',()=>connection.fail());
  }
  window.setInterval(refreshView, training ? 300 : 3000);
  document.addEventListener('visibilitychange', refreshView);
  window.addEventListener('pageshow', event => { if (event.persisted) void refreshView(); });
}
