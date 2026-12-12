import { mountResearch } from './research-ui';
import { mountProjects } from './project-ui';
import { sectorStrategy } from './strategy-ui';
import { claimCycle } from './strategy';
import { vehiclePortrait } from '../render/transport-art';
import { vehicleLabel } from './vehicle-labels';
import { cargoCost, type CargoPath } from './cargo-cost';
import { ITEM_LABELS, RECIPES, isRecipe, recipeInputs } from '../core/recipes';
import type { CampaignMode } from './access';
import type { SeasonReport } from './contribution';
import { parkIsOpen } from './factory-sites';
import { CARGO_COMPONENTS, EXCHANGE_DELIVERY_MINUTES, MATERIALS, PROJECTS, TRANSPORT, getResearch, neighbors, type Sector, type ProjectId, type ResearchId, type TransportId } from './content';
import { FRONT_BATCH_LIMIT, FRONT_TRAVEL_MINUTES, frontDeploymentSources, frontRecoveryStores } from './front';
import { isNextSeasonCommand, proposalStatus, vehicleBallot } from './governance';
import { CYCLE_MINUTES, FACTIONS, FACTION_NAMES, cargoSize, isGood, operationWarehouse, warehouseLoad, type CampaignView, type Warehouse } from './model';
import { hasProject } from './projects';
import type { WorldCommand } from './world-model';

import { safe, option, materialList } from './campaign-html';
export { safe, option, materialList } from './campaign-html';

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
  const minutesUntilCapture = claim ? Math.max(0, claimCycle(claim.since) - view.minute) : 0;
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
      : claim ? `<label class="frontier-control-progress"><span>Удерживает ${FACTION_NAMES[claim.faction]} <b>${claimCycle(claim.since) > view.world!.duration ? 'До конца сезона захват невозможен' : minutesUntilCapture + ' мин до расчёта'}</b></span>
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
    ${sectorStrategy(view,sector,reachable)}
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

function cargoCard(view: CampaignView, path: CargoPath, compact: boolean) {
  const quote = cargoCost(view, path, compact);
  const title = path === 'hub' ? 'Сборка в хабе' : 'Переоборудование на заводе';
  if (!quote) return `<article><h3>${title}</h3>Завод или хаб недоступен</article>`;
  const { full, work, deficit, market, locked, inbound, outbound, total } = quote;
  const route = (trip: typeof inbound) => trip ? `${trip.fee} кр. · ${trip.minutes} мин${trip.fuel ? ' · топливо × ' + trip.fuel : ''}` : 'нет подходящего рейса или места';
  const lines = [...full.runs].map(([id, count]) => {
    const recipe = RECIPES[id];
    return `<li><b>${ITEM_LABELS[recipe.output!]} × ${count}</b> · ${count * recipe.seconds} с<br>${materialList(Object.fromEntries(recipeInputs(recipe).map(([item,n]) => [item,n*count])))}</li>`;
  }).join('');
  return `<article data-cargo-path="${path}">
    <h3>${title}</h3>
    <p>${materialList(quote.bill)}</p>
    <div class="cargo-figures">
      <span>Сырьё<b>${cargoSize(full.raw)} ед.</b></span>
      <span>Станции<b>${full.runs.size} шт.</b></span>
      <span>Работа<b>${full.seconds.toLocaleString('ru')} с</b></span>
    </div>
    <p class="cargo-deficit">${cargoSize(deficit) ? 'Не хватает · ' + materialList(deficit) : 'Комплект в наличии'}</p>
    <p>${locked.length ? 'Для выпуска нужно открыть · ' + locked.map(id => getResearch(id).name).join(', ') : 'Необходимые технологии доступны'}</p>
    <p>С учётом запасов · ${work.seconds.toLocaleString('ru')} с работы. ${total === null ? 'Неполная смета.' : 'Закупка и рейсы · ' + total + ' кр.'}</p>
    <details><summary>Сырьё, цены и доставка</summary>
      <p>С нуля · ${materialList(full.raw)}. Станции · ${full.stationCost} кр. отдельно.</p>
      ${locked.map(id => {
        const trial = view.world!.trials.find(entry => entry.faction === view.player.faction && entry.technology === id);
        return `<p>${getResearch(id).name} · ${trial ? 'идут испытания' : 'образцы отдельно · ' + materialList(getResearch(id).inputs)}</p>`;
      }).join('')}
      <p>Забрать в хабе после закупки · ${cargoSize(work.raw) ? materialList(work.raw) : 'ничего'}.</p>
      <p>К закупке · ${cargoSize(quote.purchases) ? materialList(quote.purchases) : 'ничего'}. По заявкам · ${market.price} кр.</p>
      ${cargoSize(market.shortage) ? `<p>Нет цены или объёма · ${materialList(market.shortage)}</p>` : ''}
      <p>Хаб → завод · ${route(inbound)}<br>Завод → хаб · ${route(outbound)}</p>
      ${quote.parts ? `<p>Альтернатива · купить недостающие детали прямо в хаб. ${cargoSize(quote.parts.shortage)
        ? 'Нет предложений на весь комплект.' : quote.parts.price + ' кр. · ' + EXCHANGE_DELIVERY_MINUTES + ' мин.'}</p>` : ''}
      ${total !== null && total > view.player.factory.credits ? '<p>Личных кредитов не хватает.</p>' : ''}
    </details>
    <details><summary>Цепочка с нуля · ${full.runs.size} рецептов</summary><ol>${lines}</ol></details>
  </article>`;
}

export function mountWorldUi(root: HTMLElement, dispatch: (command: WorldCommand) => void, mode: CampaignMode): (view: CampaignView) => void {
  let view: CampaignView | undefined;
  const industry = root.querySelector<HTMLElement>('#campaign-industry')!;
  industry.innerHTML = `
      <section id="exchange" class="campaign-panel" data-campaign-page="economy">
        <h2>Биржа и промышленный фонд</h2>
        <div id="market-status"></div>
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
      <nav class="growth-tabs" data-campaign-page="progress" aria-label="Развитие фракции">
        <a href="#research">Технологии</a><a href="#projects">Мегапроекты</a><a href="#research/cargo">Cargo-02</a>
      </nav>
      <section id="research" class="campaign-panel" data-campaign-page="progress"></section>
      <section id="projects" class="campaign-panel" data-campaign-page="progress">
        <h2>Мегапроекты</h2><div id="projects-list"></div>
      </section>
      <section id="cargo-comparison" class="campaign-panel" data-campaign-page="progress">
        <h2>Калькулятор Cargo-02</h2>
        <p>Один борт · показатели с нуля и нехватка по свободным остаткам.</p>
        <label>Цепочки производства<select id="cargo-recipes">
          <option value="compact">Аналоговое радио · полевая</option>
          <option value="base">Базовое радио · электроника</option>
        </select></label>
        <div id="cargo-paths" class="campaign-catalog" aria-live="polite"></div>
        <details><summary>Как читать смету</summary>
          <p>На каждый рецепт заложена одна стандартная станция без ускорения. Время суммирует работу станций. Это не время ожидания. Энергия, площади, ленты, добыча, исследования и модернизация в смету не входят.</p>
          <p>Завод производит недостающее из своих свободных запасов. Сырьё берём в хабе и докупаем по предложениям союзников на центральной бирже. Покупки идут в хаб ${EXCHANGE_DELIVERY_MINUTES} мин. Отсутствующие цены не считаем нулевыми.</p>
          <p>Для каждого направления оценён один отдельный рейс после подготовки груза по текущим тарифам и свободным бортам. Время до приёмки без очереди, возврата, зарядки и согласования. Свои запасы и топливо в кредиты не пересчитываем. В сети для ввода борта и рейсов нужны голоса 51% состава.</p>
        </details>
        <h3>Прогноз по поставкам</h3>
        <p>Условный поток за час. Меняйте значения для проверки загрузки. Лимит ввода и темпы поставок заданы для примера.</p>
        <form class="campaign-form" id="cargo-calculator">
          ${Object.keys(CARGO_COMPONENTS).map((good, index) => `<label>${ITEM_LABELS[good as keyof typeof CARGO_COMPONENTS]}, ед./ч${amount(good, [55, 16, 8, 6][index], 10000, 0)}</label>`).join('')}
          <label>Готовые дроны, ед./ч${amount('drone', 4, 10000, 0)}</label>
          <label>Лимит ввода, ед./ч${amount('assembly', 6, 10000, 1)}</label>
        </form>
        <output id="cargo-calculator-result" aria-live="polite"></output>
        <a class="btn" href="#fleet">К флоту</a>
      </section>
      <section class="campaign-panel" data-campaign-page="journal"><h2>Сезоны и достижения</h2><div id="world-record"></div>
        <form class="campaign-form" data-world-form="next" hidden><label>Следующий сезон<select name="weeks">
          <option value="2">2 недели</option><option value="3" selected>3 недели</option><option value="4">4 недели</option></select>
        </label><button class="btn">${mode === 'multiplayer' ? 'Предложить новый сезон' : 'Открыть новый сезон'}</button></form>
      </section>`;
  const showProjects = mountProjects(industry.querySelector('#projects-list')!,mode==='multiplayer');
  const showResearch = mountResearch(industry.querySelector('#research')!,mode==='multiplayer');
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
    replace('#vehicle-spec', `${vehiclePortrait(id)}${spec[1]} ед. · дальность ${spec[3]} секторов · нагрузка ${spec[4]} · обслуживание через ${spec[5]} рейсов · ${safe(materialList(spec[7]))}`);
  }
  const recipes = root.querySelector<HTMLSelectElement>('#cargo-recipes')!;
  function compare(): void {
    if (!view?.world) return;
    const container = root.querySelector<HTMLElement>('#cargo-paths')!;
    const expanded = [...container.querySelectorAll('details')].map(entry => entry.open);
    const compact = recipes.value === 'compact';
    replace('#cargo-paths', cargoCard(view, 'hub', compact) + cargoCard(view, 'factory', compact));
    container.querySelectorAll('details').forEach((entry, i) => { entry.open = !!expanded[i]; });
  }
  recipes.addEventListener('change', compare);
  function calculate(): void {
    const form = root.querySelector<HTMLFormElement>('#cargo-calculator')!;
    const data = new FormData(form);
    const assembly = Math.max(1, Number(data.get('assembly')));
    const budgets = Object.entries(CARGO_COMPONENTS).map(([item, need]) => ({
      item: item as keyof typeof CARGO_COMPONENTS, rate: Math.max(0, Number(data.get(item))), need,
    }));
    const output = Math.min(assembly, ...budgets.map(budget => budget.rate / budget.need));
    const bottlenecks = budgets.filter(budget => budget.rate / budget.need === output).map(budget => ITEM_LABELS[budget.item]);
    const converted = Math.min(assembly, Math.max(0, Number(data.get('drone'))));
    replace('#cargo-calculator-result', `<p>Хаб · <strong>${output.toLocaleString('ru', { maximumFractionDigits: 2 })} БПЛА/ч</strong> · загрузка сборки ${Math.round(100 * output / assembly)}%
      · узкие места: ${bottlenecks.join(', ') || 'лимит ввода'}</p>
      <p>Завод · <strong>${converted} БПЛА/ч</strong> · загрузка ${Math.round(100 * converted / assembly)}% · ограничение · ${converted < assembly ? 'готовые дроны' : 'лимит ввода'}</p>
      <table><thead><tr><th>Компонент</th><th>На борт</th><th>Резерв/ч</th></tr></thead><tbody>${budgets.map(budget =>
        `<tr><th scope="row">${ITEM_LABELS[budget.item]}</th><td>${budget.need}</td><td>${Number((budget.rate - output * budget.need).toFixed(2))}</td></tr>`).join('')}</tbody></table>`);
  }
  root.querySelector('#cargo-calculator')!.addEventListener('input', calculate);
  root.querySelector('#cargo-calculator')!.addEventListener('submit', event => event.preventDefault());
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
    compare();
    const faction = view.player.faction;
    updateOptions('[data-world-form=rebase] [name=vehicle]', view.drones.filter(drone => drone.phase === 'idle' && !drone.route && !vehicleBallot(latest, drone.id, drone.faction))
      .map(drone => option(drone.id, vehicleLabel(drone))).join(''));
    updateOptions('[data-world-form=rebase] [name=to]', view.warehouses.filter(store => {
      const sector = world.sectors[store.sector];
      return sector?.owner === faction && (sector.kind === 'base' || sector.kind === 'logistic' || hasProject(view!, faction, 'hub'));
    }).map(store => option(store.id, store.label)).join(''));
    const loan = world.loans.find(entry => entry.player === view!.player.id);
    replace('#market-status', `<p>Казна · ${world.treasury[faction]} кр.
      ${loan ? ` · долг ${loan.amount} кр. · срок ${Math.max(0, loan.due - view.minute)} игровых мин` : ''}</p>`);
    updateOptions('[data-world-form="order"] [name="market"]', option('', 'Центральная биржа') + view.warehouses.filter(store => parkIsOpen(view!, store, faction))
      .map(store => option(store.id, store.label)).join(''));
    showExchange();
    updateOptions('[data-world-form=insurance] select', view.contracts.filter(contract => contract.buyer === view!.player.id && contract.deadline > view!.minute
      && contract.supplier && contract.collateral && !contract.accepted && !world.policies.some(policy => policy.contract === contract.id))
      .map(contract => option(contract.id, `${contract.id} · ${ITEM_LABELS[contract.good]}`)).join(''));
    updateOptions('[data-world-form=outpost-contract] [name=sector]', world.operations.filter(op => op.faction === faction)
      .map(op => option(String(op.sector), world.sectors[op.sector]!.name)).join(''));
    showResearch(latest);
    showProjects(latest);
    const pendingSeason = latest.factionProposals?.some(proposal => isNextSeasonCommand(proposal.command)
      && proposalStatus(proposal, latest) === 'pending');
    replace('#world-record', `<p>Сезон ${world.season} · ${Math.round(world.duration / 1440)} дней</p>
      ${latest.ended ? `<p>${latest.winner ? `Победитель · ${FACTION_NAMES[latest.winner]}` : 'Сезон завершён без победителя'}</p>
        ${world.report ? seasonResults(world.report, latest.player.id) : ''}
        <p>В новом сезоне заводы и склады вернутся к стартовому состоянию. Заказы, рейсы и голоса сбросятся. Итоги и достижения останутся в архиве профиля.
          ${mode === 'multiplayer' ? 'Предложить сезон может любой игрок. Нужно 51% каждой фракции.' : ''}</p>
        ${pendingSeason ? '<a class="btn btn--small" href="#votes">Голосование за следующий сезон</a>' : ''}` : ''}
      <p><strong>Ваши достижения</strong> · ${(world.achievements[view.player.id] ?? []).map(safe).join(' · ') || 'Достижений пока нет.'}</p>
      ${world.archive.length ? `<div class="campaign-season-history"><h3>Прошлые сезоны</h3>${[...world.archive].reverse().map(entry => {
        const profile = entry.profiles?.[latest.player.id];
        const summary = `Сезон ${entry.season} · ${entry.winner ? FACTION_NAMES[entry.winner] : 'без победителя'}`;
        return entry.report ? `<details><summary>${summary}</summary>
          ${profile ? `<p>Ваша сторона · ${FACTION_NAMES[profile.faction]}</p>${profile.awards.length ? `<p>Получено за сезон · ${profile.awards.map(safe).join(' · ')}</p>` : ''}` : ''}
          <p>Длительность · ${Math.floor(entry.duration / 1440)} д ${Math.floor(entry.duration % 1440 / 60)} ч ${entry.duration % 60} мин</p>${seasonResults(entry.report, latest.player.id)}</details>`
          : `<p>${summary}</p>`;
      }).join('')}</div>` : ''}`);
    root.querySelector<HTMLElement>('[data-world-form=next]')!.hidden = !view.ended || !!pendingSeason;
  };
}
