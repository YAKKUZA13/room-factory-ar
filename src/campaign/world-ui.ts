import { ITEM_LABELS, RECIPES, isRecipe } from '../core/recipes';
import type { CampaignMode } from './access';
import type { SeasonReport } from './contribution';
import { parkIsOpen } from './factory-sites';
import { municipalOffer } from './municipal';
import { CARGO_COMPONENTS, MATERIALS, PROJECTS, RESEARCH, TRANSPORT, getResearch, neighbors, type Sector, type ProjectId, type ResearchId, type TransportId } from './content';
import { FRONT_BATCH_LIMIT, FRONT_TRAVEL_MINUTES, frontDeploymentSources, frontRecoveryStores } from './front';
import { isNextSeasonCommand, proposalStatus } from './governance';
import { CYCLE_MINUTES, FACTIONS, FACTION_NAMES, isGood, operationWarehouse, warehouseLoad, type CampaignView, type Inventory, type Warehouse } from './model';
import { hasProject, installedProjectModules, projectWarehouse } from './projects';
import { canSupplyProjectSector } from './transport';
import { hasMaterials, type WorldCommand } from './world-model';

export const safe = (value: string | number): string =>
  String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
export const option = (id: string, label: string): string => `<option value="${safe(id)}">${safe(label)}</option>`;
export const materialList = (inventory: Inventory): string => MATERIALS
  .filter(good => (inventory[good] ?? 0) > 0).map(good => `${ITEM_LABELS[good]} × ${inventory[good]}`).join(' · ') || 'Пусто';

const projectIds = Object.keys(PROJECTS) as ProjectId[];

function renderProject(view: CampaignView, id: ProjectId, active: boolean, sectors: string): string {
  const [name, tech, modules] = PROJECTS[id];
  const { faction } = view.player;
  const world = view.world!;
  const installed = installedProjectModules(view, faction, id);
  const site = world.projectSites?.[faction][id];
  const store = projectWarehouse(view, faction, id);
  const complete = hasProject(view, faction, id);
  const unlocked = world.technologies[faction].includes(tech);
  const location = site ? world.sectors[site.sector]?.name : undefined;
  const goods = MATERIALS.filter(good => modules.some((bill, index) => !installed.includes(index) && Object.hasOwn(bill, good)));
  const siteSetup = !active || !unlocked || complete ? '' : sectors
    ? `<form class="campaign-form" data-world-form="project-site" data-project="${id}">
        <input type="hidden" name="project" value="${id}"><label>Сектор<select name="sector" aria-label="Сектор" required>${sectors}</select></label>
        <button type="submit" class="btn">${site ? 'Выбрать новую площадку' : 'Открыть стройплощадку'}</button></form>`
    : '<p>Для стройки нужен подконтрольный сектор, доступный флоту.</p>';
  return `<article><h3>${name}</h3><p>Технология · ${getResearch(tech).name}</p>
    <label class="campaign-project-progress"><span>Установлено ${installed.length}/${modules.length}</span>
      <progress value="${installed.length}" max="${modules.length}"></progress></label>
    ${store ? `<p>${safe(location ?? store.label)} · Склад ${warehouseLoad(store)}/${store.capacity}</p>
      <a class="btn btn--small" href="#territory/${store.sector}/${encodeURIComponent(store.id)}">Стройплощадка на карте</a>`
      : site ? `<p>Площадка потеряна · ${safe(location ?? site.sector)}. Установленные модули остались в секторе.</p>${siteSetup}`
        : `${complete ? '<p>Проект завершён.</p>' : siteSetup}`}
    <ol>${modules.map((bill: Inventory, index) => {
      const built = installed.includes(index);
      const ready = !!store && hasMaterials(store.stock, bill);
      const charged = store && !built ? MATERIALS.filter(item => Object.hasOwn(bill, item)).map(item =>
        `${ITEM_LABELS[item]} ${Math.min(store.stock[item] ?? 0, bill[item]!)}/${bill[item]}`).join(' · ') : '';
      return `<li><p>${safe(charged || materialList(bill))}</p>${built ? '<strong>Установлен</strong>'
        : `<button class="btn btn--small" data-world="project" data-id="${id}" data-module="${index}" ${active && unlocked && ready ? '' : 'disabled'}>Установить модуль</button>`}</li>`;
    }).join('')}</ol>
    ${store && active && !complete ? `<details data-project-orders="${id}"><summary>Заказать компоненты на стройку</summary>
      <form class="campaign-form" data-world-form="project-contract" data-project="${id}">
        <input type="hidden" name="project" value="${id}"><label>Компонент${materialsSelect('good', goods)}</label>
        <label>Объём${amount('quantity', 8, store.capacity)}</label><label>Цена${amount('price', 12, 1000)}</label>
        <label>Срок, игровые часы${amount('hours', 24, 72)}</label>
        <label class="campaign-check"><input name="factionFunds" type="checkbox" checked> Оплатить груз из казны</label>
        <small>Перевозку оплачивает заказчик.</small><button type="submit" class="btn btn--small">Открыть заказ</button>
      </form></details>` : ''}</article>`;
}

function updateProjectCards(panel: HTMLElement, view: CampaignView, active: boolean): void {
  const world = view.world!;
  const { faction } = view.player;
  const canOpen = active && projectIds.some(id => world.technologies[faction].includes(PROJECTS[id][1])
    && !hasProject(view, faction, id) && !projectWarehouse(view, faction, id));
  const sectors = canOpen ? world.sectors.filter(sector => canSupplyProjectSector(view, faction, sector))
    .map(sector => option(String(sector.id), sector.name)).join('') : '';
  const markup = projectIds.map(id => renderProject(view, id, active, sectors)).join('');
  if (panel.dataset.rendered === markup) return;
  const drafts = new Map(Array.from(panel.querySelectorAll<HTMLFormElement>('form[data-project]'), form =>
    [`${form.dataset.project}:${form.dataset.worldForm}`, new FormData(form)]));
  const expanded = new Set(Array.from(panel.querySelectorAll<HTMLDetailsElement>('[data-project-orders][open]'), details => details.dataset.projectOrders));
  panel.innerHTML = markup;
  panel.dataset.rendered = markup;
  for (const details of panel.querySelectorAll<HTMLDetailsElement>('[data-project-orders]')) details.open = expanded.has(details.dataset.projectOrders);
  for (const form of panel.querySelectorAll<HTMLFormElement>('form[data-project]')) {
    const draft = drafts.get(`${form.dataset.project}:${form.dataset.worldForm}`);
    if (!draft) continue;
    for (const field of form.querySelectorAll<HTMLInputElement | HTMLSelectElement>('select, input:not([type=hidden])')) {
      if (field instanceof HTMLInputElement && field.type === 'checkbox') field.checked = draft.has(field.name);
      else if (typeof draft.get(field.name) === 'string') {
        const value = draft.get(field.name) as string;
        if (!(field instanceof HTMLSelectElement) || Array.from(field.options).some(option => option.value === value)) field.value = value;
      }
    }
  }
}

function materialsSelect(name = 'good', resources = MATERIALS): string {
  return `<select name="${name}" required>${resources.map(item => option(item, `${ITEM_LABELS[item]} · ${item}`)).join('')}</select>`;
}

function amount(name = 'quantity', value = 8, max = 1024, min = 1): string {
  return `<input name="${name}" type="number" value="${value}" min="${min}" max="${max}" required>`;
}

function unitForm(action: 'deploy-units' | 'recover-units', sector: Sector, stores: Warehouse[], units: number): string {
  const deploy = action === 'deploy-units';
  const capacities = stores.map(store => Math.min(FRONT_BATCH_LIMIT,
    deploy ? store.stock.drone ?? 0 : Math.min(units, store.capacity - warehouseLoad(store))));
  return `<form class="frontier-unit-form" data-world-form="${action}">
    <input type="hidden" name="sector" value="${sector.id}">
    <label>${deploy ? 'Склад отправления' : 'Склад возврата'}
      <select name="${deploy ? 'from' : 'to'}" required>${stores.map((store, index) =>
        `<option value="${safe(store.id)}" data-unit-capacity="${capacities[index]}">${safe(store.label)} · ${capacities[index]} ед.</option>`).join('')}</select>
    </label>
    <label>Дроны${amount('quantity', 1, capacities[0])}</label>
    <button class="btn${deploy ? ' btn--primary' : ''}">${deploy ? 'Отправить технику' : 'Вернуть на склад'}</button>
  </form>`;
}

function frontDetails(view: CampaignView, sector: Sector, canDeploy: boolean, active: boolean): string {
  const front = view.world!.front;
  const presence = front?.sectors[sector.id];
  const own = view.player.faction;
  const standing = FACTIONS.map(faction => ({ faction, count: presence?.units[faction] ?? 0 })).filter(({ count }) => count > 0);
  const incoming = front?.marches.filter(march => march.sector === sector.id) ?? [];
  const ownUnits = presence?.units[own] ?? 0;
  const sources = active && canDeploy ? frontDeploymentSources(view, view.player, sector.id) : [];
  const recovery = active && ownUnits ? frontRecoveryStores(view, view.player, sector.id) : [];
  const claim = presence?.claim;
  const elapsed = claim ? Math.min(CYCLE_MINUTES, Math.max(0, view.minute - claim.since)) : 0;
  const minutesUntilCapture = claim ? Math.max(0, Math.ceil((claim.since + CYCLE_MINUTES) / CYCLE_MINUTES) * CYCLE_MINUTES - view.minute) : 0;
  const battle = standing.length > 1;
  if (!standing.length && !incoming.length && !sources.length && !(active && canDeploy)) return '';
  return `<section class="frontier-control" aria-label="Техника в секторе">
    <h4>Техника в секторе</h4>
    ${standing.length ? `<ul class="frontier-force-list">${standing.map(({ faction, count }) =>
      `<li data-owner="${faction}"><span>${FACTION_NAMES[faction]}</span><b>${count} ед.</b></li>`).join('')}</ul>` : ''}
    ${incoming.length ? `<ul class="frontier-force-list">${incoming.map(march =>
      `<li data-owner="${march.faction}"><span>${FACTION_NAMES[march.faction]} · в пути</span>
        <b>${march.quantity} ед. · ${Math.max(0, march.arrives - view.minute)} мин</b></li>`).join('')}</ul>` : ''}
    ${battle ? '<p class="frontier-conflict">Сектор оспаривается. Столкновение разрешится на границе цикла.</p>'
      : claim ? `<label class="frontier-control-progress"><span>Удерживает ${FACTION_NAMES[claim.faction]} <b>${minutesUntilCapture} мин до расчёта</b></span>
        <progress value="${elapsed}" max="${CYCLE_MINUTES}"></progress></label>` : ''}
    ${sources.length ? `<p>Переход между секторами занимает ${FRONT_TRAVEL_MINUTES} мин.</p>${unitForm('deploy-units', sector, sources, 0)}`
      : active && canDeploy ? '<p>Для отправки нужны готовые дроны на доступном складе.</p><a class="btn btn--small" href="#production">Открыть производство</a>' : ''}
    ${recovery.length ? unitForm('recover-units', sector, recovery, ownUnits) : ''}
  </section>`;
}

export function sectorDetails(view: CampaignView, sector: Sector): string {
  const world = view.world!;
  const operations = world.operations.filter(op => op.sector === sector.id);
  const own = view.player.faction;
  const owned = sector.owner === own;
  const operation = operations.find(op => op.faction === own);
  const yard = view.warehouses.find(store => store.id === operationWarehouse(own, sector.id));
  const active = view.startedAt !== null && !view.ended;
  const reachable = world.sectors.some(entry => entry.owner === own && neighbors(entry, sector) === 1);
  const line = world.regionalLines.find(entry => entry.sector === sector.id && entry.faction === own);
  const tech = world.technologies[own];
  const deployment = active && owned && yard && !line && hasProject(view, own, 'mobile');
  return `<h3>${safe(sector.name)}</h3>
    <p class="frontier-state" data-owner="${sector.owner ?? 'neutral'}">${sector.owner ? FACTION_NAMES[sector.owner] : 'Нейтральный сектор'}</p>
    <div class="frontier-sector-facts">
      ${sector.material ? `<span>Добыча<b>${ITEM_LABELS[sector.material]}</b></span>` : ''}
      ${sector.rail ? '<span>Инфраструктура<b>Магистраль</b></span>' : ''}
      ${sector.held ? `<span>Удержание<b>${sector.held} цикл.</b></span>` : ''}
    </div>
    ${frontDetails(view, sector, owned || reachable && sector.kind !== 'base', active)}
    ${operations.length ? `<p>Плацдармы · ${operations.map(op => FACTION_NAMES[op.faction]).join(' · ')}</p>` : ''}
    ${active && sector.kind !== 'base' ? `<div class="campaign-row">
      ${!operation && (owned || reachable) ? `<button class="btn" data-world="${owned ? 'fortify' : 'operation'}" data-id="${sector.id}">Открыть плацдарм</button>` : ''}
      ${owned && !sector.rail ? `<button class="btn" data-world="rail" data-id="${sector.id}">Проложить ветку</button>` : ''}
      ${owned && sector.material && operation ? `<button class="btn" data-world="mine" data-id="${sector.id}" ${operation.strength ? '' : 'disabled'}>
        Добыть до ${Math.min(operation.strength, 24)} ед.</button>` : ''}
    </div>` : ''}
    ${active && !reachable && !owned && sector.kind !== 'base' ? '<p>Для отправки техники нужен соседний подконтрольный сектор.</p>' : ''}
    ${line ? `<p>Региональная линия · ${safe(RECIPES[line.recipe].label)} · ${owned ? 'работает' : 'сектор утрачен'}</p>` : ''}
    ${deployment ? `<form class="campaign-form" data-world-form="regional-line">
      <input type="hidden" name="sector" value="${sector.id}">
      <label>Линия на плацдарме<select name="recipe">${Object.entries(RECIPES).filter(([, recipe]) => recipe.output
        && (!recipe.research || tech.some(id => id === recipe.research))).map(([id, recipe]) => option(id, recipe.label)).join('')}</select></label>
      <button class="btn">Развернуть производство</button></form>` : ''}`;
}

function seasonResults(report: SeasonReport, playerId: string): string {
  const personal = report.personal[playerId];
  const rows = FACTIONS.map(faction => ({ label: FACTION_NAMES[faction], total: report.factions[faction], own: false }));
  if (personal) rows.push({ label: 'Ваш вклад', total: personal, own: true });
  return `<div class="campaign-season-results"><table aria-label="Вклад за сезон"><thead><tr>
    <th scope="col">Участник</th><th scope="col">Выпуск</th><th scope="col">Доставка</th><th scope="col">Заказы</th><th scope="col">Модули</th>
    </tr></thead><tbody>${rows.map(({ label, total, own }) => `<tr ${own ? 'data-personal' : ''}>
      <th scope="row">${label}</th><td>${total.produced}</td><td>${total.delivered}</td><td>${total.orders}</td><td>${total.modules}</td></tr>`).join('')}</tbody></table></div>`;
}

export function mountWorldUi(root: HTMLElement, dispatch: (command: WorldCommand) => void, mode: CampaignMode): (view: CampaignView) => void {
  let view: CampaignView | undefined;
  const industry = root.querySelector<HTMLElement>('#campaign-industry')!;
  industry.innerHTML = `
      <section id="exchange" class="campaign-panel" data-campaign-page="economy">
        <h2>Биржа и промышленный фонд</h2>
        <div id="market-status"></div>
        <div id="municipal-order" class="campaign-municipal"></div>
        <form class="campaign-form" data-world-form="order">
          <label>Площадка<select name="market" aria-label="Площадка"></select></label>
          <label>Ордер<select name="side"><option value="bid">Купить</option><option value="ask">Продать</option></select></label>
          <label>Материал${materialsSelect()}</label>
          <label>Объём${amount('quantity', 8, 2000)}</label>
          <label>Лимит цены${amount('price', 12, 1000)}</label>
          <button class="btn">Выставить заявку</button>
        </form>
        <p id="exchange-delivery"></p>
        <div id="exchange-orders"></div>
        <div id="exchange-trades"></div>
        <form class="campaign-form" data-world-form="financing">
          <label>Промышленный фонд<select name="action"><option value="investment">Инвестировать</option><option value="funding">Получить финансирование</option><option value="loan">Кредит на оборудование</option></select></label>
          <label>Сумма${amount('quantity', 100, 2000)}</label>
          <button class="btn">Подтвердить</button>
          <button class="btn" type="button" data-world="repay">Погасить кредит</button>
        </form>
        <form class="campaign-form" data-world-form="insurance">
          <label>Личный контракт<select name="contract" required></select></label><button class="btn">Застраховать заказ с залогом</button>
        </form>
        <form class="campaign-form" data-world-form="outpost-contract">
          <h3>Контракт снабжения операции</h3>
          <label>Плацдарм<select name="sector" required></select></label>
          <label>Материал${materialsSelect()}</label>
          <label>Объём${amount('quantity', 8, 2000)}</label>
          <label>Цена за единицу${amount('price', 10, 1000)}</label>
          <label>Срок, игровые часы${amount('hours', 24, 72)}</label>
          <label class="campaign-check"><input name="factionFunds" type="checkbox"> Оплатить из бюджета фракции</label>
          <button class="btn">Открыть заказ</button>
        </form>
      </section>
      <section id="research" class="campaign-panel" data-campaign-page="progress"><h2>Технологии</h2>
        <p>Соберите образцы и доставьте их в исследовательский центр хаба. Рецепты и оборудование становятся доступны всей фракции после испытаний.</p>
        <p><a class="btn btn--small" href="#projects">Мегапроекты</a></p>
        <div class="campaign-catalog" id="research-list"></div>
      </section>
      <section id="projects" class="campaign-panel" data-campaign-page="progress"><h2>Мегапроекты</h2>
        <p>Выберите сектор стройки, закажите компоненты и доставьте их на площадку. Модули устанавливаются по отдельности.</p>
        <div class="campaign-catalog campaign-projects" id="projects-list"></div>
      </section>
      <section class="campaign-panel" data-campaign-page="progress"><h2>Калькулятор Cargo-02</h2>
        <p>Устойчивый выпуск по доставляемым компонентам. Запасы и задержки рейсов в расчёт не входят.</p>
        <form class="campaign-form" id="cargo-calculator">
          ${Object.keys(CARGO_COMPONENTS).map((good, index) => `<label>${ITEM_LABELS[good as keyof typeof CARGO_COMPONENTS]}, ед./ч${amount(good, [55, 16, 8, 5, 6][index], 10000, 0)}</label>`).join('')}
          <label>Мощность сборки, ед./ч${amount('assembly', 6, 10000, 1)}</label>
        </form>
        <output id="cargo-calculator-result" aria-live="polite"></output>
      </section>
      <section class="campaign-panel" data-campaign-page="journal"><h2>Сезоны и достижения</h2><div id="world-record"></div>
        <form class="campaign-form" data-world-form="next" hidden><label>Следующий сезон<select name="weeks">
          <option value="2">2 недели</option><option value="3" selected>3 недели</option><option value="4">4 недели</option></select>
        </label><button class="btn">${mode === 'multiplayer' ? 'Предложить новый сезон' : 'Открыть новый сезон'}</button></form>
      </section>`;
  const fleet = root.querySelector<HTMLElement>('#fleet')!;
  const transport = document.createElement('form');
  transport.className = 'campaign-form';
  transport.dataset.worldForm = 'assemble';
  transport.innerHTML = `<label>Сборка транспорта<select name="vehicle">${Object.entries(TRANSPORT).map(([id, spec]) =>
    option(id, `${spec[0]} · ${spec[1]} ед.`)).join('')}</select></label>
    <p id="vehicle-spec"></p><button class="btn">Собрать транспорт в хабе</button>`;
  const rebase = document.createElement('form');
  rebase.className = 'campaign-form';
  rebase.dataset.worldForm = 'rebase';
  rebase.innerHTML = `<label>Перебазировать транспорт<select name="vehicle" required></select></label>
    <label>Новая база<select name="to" required></select></label><button class="btn">Перебазировать</button>`;
  fleet.querySelector('#campaign-commission-bill')!.after(transport, rebase);
  transport.hidden = true;
  rebase.hidden = true;
  const market = root.querySelector<HTMLSelectElement>('[data-world-form="order"] [name="market"]')!;

  const replace = (selector: string, markup: string) => {
    const element = root.querySelector<HTMLElement>(selector)!;
    if (element.dataset.rendered === markup) return;
    element.innerHTML = markup;
    element.dataset.rendered = markup;
  };
  function updateOptions(selector: string, options: string): void {
    const element = root.querySelector<HTMLSelectElement>(selector)!;
    if (element.dataset.current === options) return;
    const value = element.value;
    element.innerHTML = options;
    if ([...element.options].some(entry => entry.value === value)) element.value = value;
    element.dataset.current = options;
  }

  function showExchange(): void {
    if (!view?.world) return;
    const local = market.value || undefined;
    const orders = view.world.orders.filter(order => order.market === local);
    const trades = view.world.trades.filter(trade => trade.market === local);
    replace('#exchange-delivery', local ? 'Товар резервируется у продавца. После совпадения заявок откройте контракт и согласуйте рейс до завода покупателя.'
      : 'После расчёта центральная биржа отправляет товар в сборочный хаб. При переполнении поставка ждёт разгрузки.');
    replace('#exchange-orders', orders.length ? `<ul class="campaign-orders">${orders.map(order => `<li>${order.side === 'ask' ? 'Продажа' : 'Покупка'}
      · ${ITEM_LABELS[order.good]} × ${order.amount} · ${order.price} кр./ед.
      ${order.member === view!.player.id ? `<button class="btn btn--small" data-world="cancel-order" data-id="${safe(order.id)}">Снять заявку</button>` : ''}</li>`).join('')}</ul>` : '<p>Заявок на этой площадке пока нет.</p>');
    replace('#exchange-trades', `<p>Последние сделки</p><ul class="campaign-inline">${trades.slice(-6).reverse().map(trade =>
      `<li>${ITEM_LABELS[trade.good]} × ${trade.amount} · ${trade.price} кр./ед.</li>`).join('') || '<li>Сделок пока нет.</li>'}</ul>`);
  }

  function refreshVehicle(): void {
    const id = (transport.elements.namedItem('vehicle') as HTMLSelectElement).value as TransportId;
    const spec = TRANSPORT[id];
    replace('#vehicle-spec', `${spec[1]} ед. · дальность ${spec[3]} секторов · нагрузка ${spec[4]} · обслуживание через ${spec[5]} рейсов · ${safe(materialList(spec[7]))}`);
  }
  function calculate(): void {
    const form = root.querySelector<HTMLFormElement>('#cargo-calculator')!;
    const data = new FormData(form);
    const assembly = Math.max(1, Number(data.get('assembly')));
    const budgets = Object.entries(CARGO_COMPONENTS).map(([item, need]) => ({
      item: item as keyof typeof CARGO_COMPONENTS, rate: Math.max(0, Number(data.get(item))), need,
    }));
    const output = Math.min(assembly, ...budgets.map(budget => budget.rate / budget.need));
    const bottlenecks = budgets.filter(budget => budget.rate / budget.need === output).map(budget => ITEM_LABELS[budget.item]);
    replace('#cargo-calculator-result', `<p><strong>${output.toLocaleString('ru', { maximumFractionDigits: 2 })} БПЛА/ч</strong> · загрузка сборки ${Math.round(100 * output / assembly)}%
      · узкие места: ${bottlenecks.join(', ') || 'сборочная станция'}</p>
      <table><thead><tr><th>Компонент</th><th>На борт</th><th>Резерв/ч</th></tr></thead><tbody>${budgets.map(budget =>
        `<tr><th scope="row">${ITEM_LABELS[budget.item]}</th><td>${budget.need}</td><td>${Number((budget.rate - output * budget.need).toFixed(2))}</td></tr>`).join('')}</tbody></table>`);
  }
  root.querySelector('#cargo-calculator')!.addEventListener('input', calculate);
  calculate();

  root.addEventListener('change', event => {
    const target = event.target as HTMLSelectElement;
    if (target.closest('[data-world-form=assemble]')) refreshVehicle();
    if (target.matches('.frontier-unit-form select')) {
      const quantity = target.form?.elements.namedItem('quantity') as HTMLInputElement | null;
      const max = target.selectedOptions[0]?.dataset.unitCapacity;
      if (quantity && max) {
        quantity.max = max;
        if (quantity.valueAsNumber > Number(max)) quantity.value = max;
      }
    }
    if (target === market) showExchange();
  });
  root.addEventListener('submit', event => {
    const form = event.target as HTMLFormElement;
    const action = form.dataset.worldForm;
    if (!action) return;
    event.preventDefault();
    const data = new FormData(form);
    const str = (key: string) => String(data.get(key) ?? '');
    const num = (key: string) => Number(str(key));
    const good = str('good');
    switch (action) {
      case 'order': if (isGood(good)) dispatch({ action, good, side: str('side') === 'bid' ? 'bid' : 'ask', price: num('price'), quantity: num('quantity'),
        market: str('market') || undefined }); break;
      case 'financing': dispatch({ action: str('action') as 'investment' | 'funding' | 'loan', quantity: num('quantity') }); break;
      case 'insurance': dispatch({ action, contract: str('contract') }); break;
      case 'outpost-contract': if (isGood(good)) dispatch({ action, good, sector: num('sector'), price: num('price'), quantity: num('quantity'),
        hours: num('hours'), factionFunds: data.has('factionFunds') }); break;
      case 'project-site': if (Object.hasOwn(PROJECTS, str('project'))) dispatch({ action, project: str('project') as ProjectId, sector: num('sector') }); break;
      case 'project-contract': if (isGood(good) && Object.hasOwn(PROJECTS, str('project'))) dispatch({ action, project: str('project') as ProjectId,
        good, quantity: num('quantity'), hours: num('hours'), price: num('price'), factionFunds: data.has('factionFunds') }); break;
      case 'rebase': dispatch({ action, vehicle: str('vehicle'), to: str('to') }); break;
      case 'deploy-units': dispatch({ action, from: str('from'), sector: num('sector'), quantity: num('quantity') }); break;
      case 'recover-units': dispatch({ action, to: str('to'), sector: num('sector'), quantity: num('quantity') }); break;
      case 'regional-line': {
        const recipe = str('recipe');
        if (isRecipe(recipe)) dispatch({ action, recipe, sector: num('sector') });
        break;
      }
      case 'assemble': dispatch({ action, vehicle: str('vehicle') as TransportId }); break;
      case 'next': dispatch({ action, weeks: num('weeks') }); break;
    }
  });
  root.addEventListener('click', event => {
    const target = event.target as HTMLElement;
    const depot = target.closest<HTMLElement>('[data-market-depot]')?.dataset.marketDepot;
    if (depot && Array.from(market.options).some(entry => entry.value === depot)) {
      market.value = depot;
      showExchange();
    }
    const button = target.closest<HTMLButtonElement>('[data-world]');
    if (!button || !view?.world) return;
    const id = button.dataset.id ?? '';
    switch (button.dataset.world) {
      case 'operation':
      case 'fortify':
      case 'rail':
        dispatch({ action: button.dataset.world, sector: Number(id) }); break;
      case 'mine': {
        const op = view.world.operations.find(entry => entry.faction === view!.player.faction && entry.sector === Number(id));
        if (op) dispatch({ action: 'mine', sector: Number(id), quantity: Math.min(op.strength, 24) });
        break;
      }
      case 'research': dispatch({ action: 'research', technology: id as ResearchId }); break;
      case 'project': dispatch({ action: 'project', project: id as ProjectId, module: Number(button.dataset.module) }); break;
      case 'cancel-order': dispatch({ action: 'cancel-order', order: id }); break;
      case 'municipal-order': dispatch({ action: 'municipal-order' }); break;
      case 'reserve-contract': dispatch({ action: 'reserve-contract', contract: id }); break;
      case 'repay': dispatch({ action: 'repay' }); break;
      case 'recall': dispatch({ action: 'recall', vehicle: id }); break;
    }
  });

  return latest => {
    view = latest;
    const world = view.world;
    industry.hidden = !world;
    transport.hidden = !world;
    rebase.hidden = !world;
    if (!world) return;
    refreshVehicle();
    const faction = view.player.faction;
    const active = view.startedAt !== null && !view.ended;
    const research = world.technologies[faction];
    updateOptions('[data-world-form=rebase] [name=vehicle]', view.drones.filter(drone => drone.phase === 'idle')
      .map(drone => option(drone.id, drone.id)).join(''));
    updateOptions('[data-world-form=rebase] [name=to]', view.warehouses.filter(store => {
      const sector = world.sectors[store.sector];
      return sector?.owner === faction && (sector.kind === 'base' || sector.kind === 'logistic' || hasProject(view!, faction, 'hub'));
    }).map(store => option(store.id, store.label)).join(''));
    const loan = world.loans.find(entry => entry.player === view!.player.id);
    replace('#market-status', `<p>Казна · ${world.treasury[faction]} кр.
      ${loan ? ` · долг ${loan.amount} кр. · срок ${Math.max(0, loan.due - view.minute)} игровых мин` : ''}</p>`);
    const offer = municipalOffer(view, view.player);
    const municipalMessage = !offer.active ? 'Заказы доступны после запуска сезона.'
      : offer.claimed ? 'Заказ этого цикла уже принят. Его состояние видно в контрактах.'
        : offer.remaining < offer.cost ? 'Бюджет этого цикла исчерпан.'
          : `На заводском складе ${offer.supply}/${offer.quantity} ед. · бюджет цикла ${offer.remaining} кр.`;
    replace('#municipal-order', `<h3>Муниципальный заказ</h3>
      <p>${ITEM_LABELS[offer.good]} × ${offer.quantity} · ${offer.quantity * offer.price} кр. после приёмки в хабе</p>
      <p>${municipalMessage}</p>
      ${offer.active && !offer.claimed && offer.remaining >= offer.cost ? `<p>Срок до расчёта цикла. Муниципалитет оплачивает рейс в пределах ${offer.freightAllowance} кр.</p>
        <button type="button" class="btn btn--primary" data-world="municipal-order" ${offer.supply < offer.quantity ? 'disabled' : ''}>Принять муниципальный заказ</button>` : ''}`);
    updateOptions('[data-world-form="order"] [name="market"]', option('', 'Центральная биржа') + view.warehouses.filter(store => parkIsOpen(view!, store, faction))
      .map(store => option(store.id, store.label)).join(''));
    showExchange();
    updateOptions('[data-world-form=insurance] select', view.contracts.filter(contract => contract.buyer === view!.player.id && contract.deadline > view!.minute
      && contract.supplier && contract.collateral && !contract.accepted && !world.policies.some(policy => policy.contract === contract.id))
      .map(contract => option(contract.id, `${contract.id} · ${ITEM_LABELS[contract.good]}`)).join(''));
    updateOptions('[data-world-form=outpost-contract] [name=sector]', world.operations.filter(op => op.faction === faction)
      .map(op => option(String(op.sector), world.sectors[op.sector]!.name)).join(''));
    replace('#research-list', Object.keys(RESEARCH).map(key => {
      const id = key as ResearchId;
      const tech = getResearch(id);
      const trial = world.trials.find(entry => entry.faction === faction && entry.technology === id);
      const unlocked = research.includes(id);
      const prerequisites = tech.requires.map(need => getResearch(need as ResearchId).name).join(', ');
      return `<article><h3>${tech.name}</h3><p>${safe(materialList(tech.inputs))}</p>
        ${prerequisites ? `<small>Требует ${safe(prerequisites)}</small>` : ''}
        ${unlocked ? '<p>Открыто</p>' : trial ? `<p>Испытания · ${trial.completion - view!.minute} мин</p>`
          : `<p><button class="btn" data-world="research" data-id="${id}" ${active && tech.requires.every(need => research.some(entry => entry === need)) ? '' : 'disabled'}>Испытать</button></p>`}</article>`;
    }).join(''));
    updateProjectCards(root.querySelector('#projects-list')!, latest, active);
    const pendingSeason = latest.factionProposals?.some(proposal => isNextSeasonCommand(proposal.command)
      && proposalStatus(proposal, latest) === 'pending');
    replace('#world-record', `<p>Сезон ${world.season} · ${Math.round(world.duration / 1440)} дней</p>
      ${latest.ended ? `<p>${latest.winner ? `Победитель · ${FACTION_NAMES[latest.winner]}` : 'Сезон завершён без победителя'}</p>
        ${world.report ? seasonResults(world.report, latest.player.id) : ''}
        ${pendingSeason ? '<a class="btn btn--small" href="#votes">Голосование за следующий сезон</a>' : ''}` : ''}
      <p>${(world.achievements[view.player.id] ?? []).map(safe).join(' · ') || 'Достижений пока нет.'}</p>
      ${world.archive.length ? `<div class="campaign-season-history"><h3>Прошлые сезоны</h3>${[...world.archive].reverse().map(entry => {
        const summary = `Сезон ${entry.season} · ${entry.winner ? FACTION_NAMES[entry.winner] : 'без победителя'}`;
        return entry.report ? `<details><summary>${summary}</summary>${seasonResults(entry.report, latest.player.id)}</details>`
          : `<p>${summary}</p>`;
      }).join('')}</div>` : ''}`);
    root.querySelector<HTMLElement>('[data-world-form=next]')!.hidden = !view.ended || view.host !== view.player.id || !!pendingSeason;
  };
}
