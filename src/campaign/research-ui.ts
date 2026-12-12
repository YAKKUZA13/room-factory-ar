import { ITEM_LABELS } from '../core/recipes';
import { RESEARCH, PROJECTS, getResearch, type ResearchId } from './content';
import { hubId, type CampaignView, type Good } from './model';
import { safe, option } from './campaign-html';
import { hasMaterials } from './world-model';
import { TRIAL_MINUTES } from './strategy';

const ids = Object.keys(RESEARCH) as ResearchId[];
const labels = { open:'Открыто', testing:'Испытания', ready:'Можно испытать', collect:'Нужны образцы', locked:'Зависимости' };

export function researchPath(goal:ResearchId): ResearchId[] {
  const result = new Set<ResearchId>();
  function visit(id:ResearchId) {
    if (result.has(id)) return;
    for (const need of RESEARCH[id][1]) visit(need);
    result.add(id);
  }
  visit(goal);
  return [...result];
}

export function mountResearch(section:HTMLElement, network:boolean) {
  section.innerHTML = `<h2>Технологии</h2>
    <div class="tech-filters">
      <label>Цель<select name="tech-goal"><option value="">Все ветви</option>
      ${Object.values(PROJECTS).map(([name,id])=>option(id,name)).join('')}</select></label>
      <label>Поиск<input type="search" placeholder="Название, сырьё" name="tech-query"></label>
      <label>Состояние<select name="tech-status"><option value="">Все</option>${Object.entries(labels).map(([k,v])=>option(k,v)).join('')}</select></label>
    </div>
    <div class="tech-workspace"><div id="tech-card"></div><div><p id="tech-count" role="status"></p><div id="research-list"></div></div></div>`;
  const goal = section.querySelector<HTMLSelectElement>('[name=tech-goal]')!;
  const query = section.querySelector<HTMLInputElement>('[name=tech-query]')!;
  const status = section.querySelector<HTMLSelectElement>('[name=tech-status]')!;
  const list = section.querySelector<HTMLElement>('#research-list')!;
  const card = section.querySelector<HTMLElement>('#tech-card')!;
  let selected:ResearchId|undefined;
  let previous = '';
  let current:CampaignView|undefined;
  function show() {
    const view = current;
    if (!view?.world) return;
    const { world, player } = view;
    const done = world.technologies[player.faction];
    const hub = view.warehouses.find(store=>store.id === hubId(player.faction));
    const trial = (id:ResearchId) => world.trials.find(t=>t.faction===player.faction && t.technology===id);
    function state(id:ResearchId):keyof typeof labels {
      if (done.includes(id)) return 'open';
      if (trial(id)) return 'testing';
      if (RESEARCH[id][1].some(p=>!done.includes(p))) return 'locked';
      return hub && hasMaterials(hub.stock,getResearch(id).inputs) ? 'ready' : 'collect';
    }
    const path = goal.value ? researchPath(goal.value as ResearchId) : ids;
    const term = query.value.trim().toLocaleLowerCase('ru');
    const matches = path.filter(id=>{
      const tech = getResearch(id);
      const terms = [tech.name,...Object.keys(tech.inputs).map(g=>ITEM_LABELS[g as Good])];
      return (!status.value || state(id)===status.value) && terms.some(s=>s.toLocaleLowerCase('ru').includes(term));
    });
    const first = (pool:ResearchId[]) => pool.find(k=>state(k)==='ready') ?? pool.find(k=>state(k)==='collect') ?? pool.find(k=>state(k)!=='open') ?? pool[0];
    if (!selected || !matches.includes(selected)) selected = first(matches);
    section.querySelector('#tech-count')!.textContent = 'Найдено ' + matches.length + ' · открыто в ветви ' + path.filter(id=>done.includes(id)).length + '/' + path.length;
    const nodes = matches.map(id=>`<button type="button" class="tech-node" data-tech="${id}" data-state="${state(id)}" aria-pressed="${selected===id}">
      <span>${RESEARCH[id][0]}</span><small>${labels[state(id)]}</small></button>`).join('');
    if (list.dataset.nodes !== nodes) {
      list.innerHTML = nodes;
      list.dataset.nodes = nodes;
    }
    if (!selected) {
      delete card.dataset.rendered;
      card.innerHTML = '<p>По этим условиям ничего нет. Смените фильтр или очистите поиск.</p>';
      return;
    }
    const id = selected;
    const tech = getResearch(id);
    const parents = RESEARCH[id][1];
    const next = path.filter(k=>getResearch(k).requires.includes(id));
    const link = (k:ResearchId)=>`<button type="button" data-tech="${k}">${done.includes(k) ? '✓ ' : ''}${RESEARCH[k][0]}</button>`;
    const need = first(researchPath(id).filter(k=>!done.includes(k)));
    const pending = trial(id);
    const targets = Object.entries(PROJECTS).filter(([,spec])=>spec[1]===id);
    const ballot = view.factionProposals?.find(p=>p.status==='pending' && p.command.type==='world' && p.command.command.action==='research' && p.command.command.technology===id);
    const markup = `<article class="tech-detail">
      <small>${labels[state(id)]} · ${network ? 'Вся фракция' : 'Соло'}</small><h3>${tech.name}</h3>
      ${parents.length ? `<div class="tech-edges">Требуется ${parents.map(link).join('')}</div>` : ''}
      ${state(id)==='locked' && need ? `<button type="button" class="btn btn--primary" data-tech="${need}">К ближайшему шагу · ${RESEARCH[need][0]} →</button>` : ''}
      ${done.includes(id) ? '<p>Технология доступна всей фракции.</p>' : pending ? `<p>Образцы переданы. До окончания испытания ${Math.max(0,pending.completion-view.minute)} мин.</p>`
       : `<h4>Образцы в сборочном хабе</h4>
        ${Object.entries(tech.inputs).map(([good,n])=>{
          const stock = hub?.stock[good as Good] ?? 0;
          return `<div class="sample"><span>${ITEM_LABELS[good as Good]}</span><b>${stock}/${n}</b><progress max="${n}" value="${Math.min(n,stock)}"></progress></div>`;
        }).join('')}
        <p>Испытание займёт ${TRIAL_MINUTES} мин. ${network ? 'После одобрения 51% состава хаб спишет образцы.' : 'Хаб спишет образцы при запуске.'}</p>
        ${ballot ? `<a href="#votes/${encodeURIComponent(ballot.id)}">К голосованию</a>` :
          `<button class="btn" data-world="research" data-id="${id}" ${view.startedAt!==null && !view.ended && state(id)==='ready' ? '' : 'disabled'}>${network ? 'Предложить испытание' : 'Испытать'}</button>`}
        ${hub ? `<a class="btn btn--small" href="#territory/${hub.sector}/${encodeURIComponent(hub.id)}">Хаб на карте</a>` : ''}`}
      ${next.length ? `<div class="tech-edges">Далее → ${next.map(link).join('')}</div>` : ''}
      ${targets.map(([key,[name]])=>`<a class="btn btn--small" href="#projects/${key}">${safe(name)} →</a>`).join('')}
      </article>`;
    if (card.dataset.rendered !== markup) {
      card.innerHTML = markup;
      card.dataset.rendered = markup;
    }
  }
  section.addEventListener('input',()=>{selected=undefined; show();});
  section.addEventListener('click', event=>{
    const button = (event.target as Element).closest<HTMLElement>('[data-tech]');
    if (!button) return;
    selected = button.dataset.tech as ResearchId;
    status.value = query.value = '';
    show();
    card.tabIndex = -1;
    card.focus({preventScroll:true});
    card.scrollIntoView({block:'nearest',behavior:'instant'});
  });
  return (view:CampaignView) => {
    current = view;
    if (location.hash !== previous) {
      previous = location.hash;
      const target = previous.split('/')[1] ?? '';
      if (previous.startsWith('#research/') && Object.hasOwn(RESEARCH,target)) {
        goal.value = target;
        if (!goal.value) goal.value = '';
        selected = target as ResearchId;
        status.value = query.value = '';
      }
    }
    show();
  };
}
