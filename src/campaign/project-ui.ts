import { ITEM_LABELS } from '../core/recipes';
import { PROJECTS, getResearch, type ProjectId } from './content';
import { factoryId, warehouseLoad, type CampaignView, type Good, type Warehouse } from './model';
import { projectArt } from './project-art';
import { hasProject, installedProjectModules, projectSupply, projectWarehouse } from './projects';
import { safe, option, materialList } from './campaign-html';
import { canSupplyProjectSector } from './transport';
import { hasMaterials } from './world-model';

const ids = Object.keys(PROJECTS) as ProjectId[];
const benefits:Record<ProjectId,string> = {
  orbit:'Время в пути × 0,8 для всех видов транспорта.',
  mobile:'Региональные линии на плацдармах. При первом запуске +128 мест на существующих складах.',
  fusion:'+20 ед. мощности каждому заводу.',
  hub:'Дальность +3, время в пути × 0,8. Базирование в любом своём секторе.',
  elevator:'Обязательное условие победы. Сохраните контроль над площадкой до расчёта.',
  rail:'Время железнодорожных перевозок × 0,75.',
};

function pending(view:CampaignView,id:ProjectId) {
  return view.factionProposals?.filter(p=>p.status==='pending' && p.expiresMinute>view.minute && p.command.type==='world'
    && 'project' in p.command.command && p.command.command.project===id) ?? [];
}

function siteChoice(view:CampaignView,id:ProjectId, lost:boolean) {
  const {faction} = view.player;
  const sectors = view.world!.sectors.filter(s=>canSupplyProjectSector(view,faction,s)).map(s=>{
    const existing = view.warehouses.find(w=>w.faction===faction && w.sector===s.id && w.project===id);
    return option(String(s.id),s.name + (existing ? ' · принять площадку, модулей ' + (existing.projectModules?.length ?? 0) : ''));
  }).join('');
  return sectors ? `<form class="campaign-form" data-world-form="project-site" data-project="${id}">
    <input type="hidden" name="project" value="${id}"><label>Сектор<select name="sector" required>${sectors}</select></label>
    <button class="btn">${lost ? 'Выбрать новую площадку' : 'Открыть стройплощадку'}</button>
    <small>При потере сектора переходят и запас, и смонтированные модули.</small></form>`
    : '<p>Для стройки нужен подконтрольный сектор, доступный флоту.</p>';
}

function component(view:CampaignView, site:Warehouse, good:Good, quantity:number, active:boolean) {
  const supply = projectSupply(view,site,good,quantity);
  const own = view.warehouses.find(w=>w.id===factoryId(view.player.id));
  const balance = own?.stock[good] ?? 0;
  const waiting = pending(view,site.project!).some(p=>p.command.type==='world' && p.command.command.action==='project-contract' && p.command.command.good===good);
  return `<div class="component">
    <strong>${ITEM_LABELS[good]} · ${supply.available}/${quantity}</strong>
    <progress value="${Math.min(quantity,supply.available)}" max="${quantity}"></progress>
    ${supply.reserved || supply.loaded || supply.ordered ? `<small>Резерв рейса ${supply.reserved} · на борту ${supply.loaded} · открытый спрос ${supply.ordered}</small>` : ''}
    ${balance && supply.available<quantity ? `<small>На вашем заводе ${balance} ед.</small>` : ''}
    ${supply.orders.map(c=>`<a href="#market/${encodeURIComponent(c.id)}">Заказ ${safe(c.id)} · принято ${c.accepted}/${c.quantity}</a>`).join('')}
    ${waiting ? '<small>Заявка на голосовании</small>' : active && supply.missing ?
      `<button class="btn btn--small" type="button" data-need="${good}" data-missing="${supply.missing}">Заказать ${supply.missing} ед.</button>` : ''}
    </div>`;
}

function orderForm(view:CampaignView,id:ProjectId,store:Warehouse,network:boolean) {
  const installed = installedProjectModules(view,view.player.faction,id);
  const goods = PROJECTS[id][2].flatMap((bill,i)=>installed.includes(i) ? [] : Object.keys(bill) as Good[]);
  return `<details data-project-orders="${id}"><summary>Заказать компоненты на стройку</summary>
    <form class="campaign-form" data-world-form="project-contract" data-project="${id}" data-site="${safe(store.id)}">
      <input type="hidden" name="project" value="${id}"><label>Компонент<select name="good">${goods.map(g=>option(g,ITEM_LABELS[g])).join('')}</select></label>
      <label>Объём<input name="quantity" type="number" min="1" max="${store.capacity}" value="1" required></label>
      <label>Цена за единицу<input name="price" type="number" min="1" max="1000" value="12" required></label>
      <label>Срок, игровые часы<input name="hours" type="number" min="1" max="72" value="24" required></label>
      <label class="campaign-check"><input name="factionFunds" type="checkbox" checked>Оплатить из казны</label>
      <output data-cost data-network="${network}" data-funds="${view.world!.treasury[view.player.faction]}" data-personal="${view.player.factory.credits}"></output>
      <small>Перевозку отдельно оплачивает заказчик. Срок ограничен концом сезона.</small>
      <button class="btn btn--primary">Открыть заказ</button>
    </form></details>`;
}

function quote(form:HTMLFormElement) {
  const out = form.querySelector<HTMLOutputElement>('[data-cost]')!;
  const data = new FormData(form);
  const shared = data.has('factionFunds');
  const funds = Number(shared ? out.dataset.funds : out.dataset.personal);
  const cost = Number(data.get('quantity')) * Number(data.get('price'));
  out.textContent = (shared ? 'Казна' : 'Ваш завод') + ' · ' + cost + ' из ' + funds + ' кр.' +
    (shared && out.dataset.network==='true' ? ' Нужно 51% голосов состава.' : '') + (cost>funds ? ' Недостаточно средств.' : '');
  form.querySelector('button')!.disabled = cost>funds;
}

export function mountProjects(panel:HTMLElement,network:boolean) {
  panel.addEventListener('click',e=>{
    const button = (e.target as Element).closest<HTMLElement>('[data-need]');
    const details = panel.querySelector<HTMLDetailsElement>('[data-project-orders]');
    if (!button || !details) return;
    details.open = true;
    const form = details.querySelector('form')!;
    form.querySelector('select')!.value = button.dataset.need!;
    const qty = form.querySelector<HTMLInputElement>('[name=quantity]')!;
    qty.value = button.dataset.missing!;
    quote(form);
    qty.focus({preventScroll:true});
    form.scrollIntoView({block:'center',behavior:'instant'});
  });
  panel.addEventListener('input',e=>{
    const form = (e.target as Element).closest<HTMLFormElement>('[data-world-form="project-contract"]');
    if (form) quote(form);
  });
  let selected:ProjectId|undefined;
  let previous = '';
  let owner = '';
  return (view:CampaignView) => {
    const {player} = view;
    const {faction} = player;
    const world = view.world!;
    const active = view.startedAt!==null && !view.ended;
    const scope = [player.id,faction,world.season].join('/');
    const unlocked = (key:ProjectId)=>world.technologies[faction].includes(PROJECTS[key][1]);
    if (owner!==scope) { selected = undefined; panel.innerHTML = ''; delete panel.dataset.rendered; owner = scope; }
    if (!selected || previous!==location.hash) {
      previous = location.hash;
      const hash = previous.split('/')[1] ?? '';
      if (previous.startsWith('#projects/') && Object.hasOwn(PROJECTS,hash)) selected = hash as ProjectId;
      selected ??= ids.find(key=>projectWarehouse(view,faction,key)) ?? ids.find(unlocked) ?? 'elevator';
    }
    const id = selected;
    const [name,tech,modules] = PROJECTS[id];
    const site = world.projectSites?.[faction][id];
    const store = projectWarehouse(view,faction,id);
    const complete = hasProject(view,faction,id);
    const installed = installedProjectModules(view,faction,id);
    const votes = pending(view,id);
    const creationPending = votes.some(p=>p.command.type==='world' && p.command.command.action==='project-site');
    const gallery = ids.map(key=>{
      const built = installedProjectModules(view,faction,key);
      const hasSite = projectWarehouse(view,faction,key);
      const status = hasProject(view,faction,key) ? 'Готов' : hasSite ? 'Стройка' : world.projectSites?.[faction][key] ? 'Утрачен' : unlocked(key) ? 'Выбор места' : 'Исследование';
      return `<a href="#projects/${key}" aria-current="${key===id}" data-site-art="${key}">${projectArt(key,built)}
        <span>${PROJECTS[key][0]}</span><small>${status} · ${built.length}/${PROJECTS[key][2].length}</small></a>`;
    }).join('');
    const markup = `<div class="site-gallery">${gallery}</div><article data-project-detail="${id}" tabindex="-1">
      <a href="#projects">↑ Все проекты</a>
      <div class="site-heading">${projectArt(id,installed)}<div><h3>${name}</h3>
      <label class="campaign-project-progress">Установлено ${installed.length}/${modules.length}
      <progress value="${installed.length}" max="${modules.length}"></progress></label></div></div>
      <p>${benefits[id]}</p>
      <a class="btn btn--small" href="#research/${tech}">${unlocked(id)?'Открыто':'К исследованию'} · ${getResearch(tech).name}</a>
      ${store ? `<p>${safe(world.sectors[store.sector]!.name)} · Склад ${warehouseLoad(store)}/${store.capacity}</p>
        <a class="btn btn--small" href="#territory/${store.sector}/${encodeURIComponent(store.id)}">Стройплощадка на карте</a>`
        : site ? `<p>Площадка потеряна · ${safe(world.sectors[site.sector]?.name ?? site.sector)}. Модули остались в секторе.</p>` : ''}
      ${votes.map(p=>`<a class="btn" href="#votes/${encodeURIComponent(p.id)}">Голосование ${safe(p.id)} →</a>`).join('')}
      ${!store && !complete && active && unlocked(id) && !creationPending ? siteChoice(view,id,!!site) : ''}
      ${complete ? '<p>Проект завершён.</p>' : ''}
      ${network && active && !complete ? '<p>Для выбора площадки и установки модуля нужно 51% голосов всего состава.</p>' : ''}
      <ol class="site-modules">${modules.map((bill,index)=>{
        const waiting = votes.some(p=>p.command.type==='world' && p.command.command.action==='project' && p.command.command.module===index);
        const ready = store && hasMaterials(store.stock,bill);
        return `<li><b>Модуль ${index+1}</b>${installed.includes(index) ? '<strong>Установлен</strong>'
          : store ? `${Object.entries(bill).map(([g,n])=>component(view,store,g as Good,n,active)).join('')}
            <button type="button" class="btn btn--small" data-world="project" data-id="${id}" data-module="${index}" ${active && unlocked(id) && ready && !waiting ? '' : 'disabled'}>${waiting ? 'На голосовании' : 'Установить модуль'}</button>`
            : `<p>${safe(materialList(bill))}</p>`}</li>`;
      }).join('')}</ol>
      ${store && active && !complete ? orderForm(view,id,store,network) : ''}
    </article>`;
    if (panel.dataset.rendered === markup) return;
    const old = panel.querySelector('form');
    const draft = old && new FormData(old);
    const expanded = panel.querySelector('details')?.open;
    const focus = old?.contains(document.activeElement) && (document.activeElement as HTMLInputElement).name;
    panel.innerHTML = markup;
    panel.dataset.rendered = markup;
    const form = panel.querySelector('form');
    if (!form) return;
    if (draft && old && old.dataset.project===id && old.dataset.site===form.dataset.site) {
      const details = panel.querySelector('details');
      if (details && expanded) details.open = true;
      for (const field of form.querySelectorAll<HTMLInputElement|HTMLSelectElement>('select,input')) {
        const value = draft.get(field.name);
        if (field instanceof HTMLInputElement && field.type==='checkbox') field.checked = draft.has(field.name);
        else if (typeof value==='string' && (!(field instanceof HTMLSelectElement) || [...field.options].some(o=>o.value===value))) field.value = value;
        if (focus && focus===field.name) field.focus({preventScroll:true});
      }
    }
    if (form.dataset.site) quote(form);
  };
}
