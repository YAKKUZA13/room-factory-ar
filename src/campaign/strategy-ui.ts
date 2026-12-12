import { ITEM_LABELS } from '../core/recipes';
import { PROJECTS, type Sector } from './content';
import { FACTION_NAMES, warehouseLoad, type CampaignView } from './model';
import { goalState, HOLD_CYCLES, isCenter, isGoal, nextCycle, REQUIRED_GOALS, seasonProgress, TERRITORY_INCOME } from './strategy';
import { safe } from './campaign-html';

export function seasonPanel(view: CampaignView) {
  const world = view.world!;
  const faction = view.player.faction;
  const progress = seasonProgress(view,faction);
  const own = view.player.contribution?.total;
  const remaining = Math.max(0,world.duration-view.minute);
  const next = nextCycle(view.minute);
  const status = view.ended ? (view.winner ? 'Победитель · ' + FACTION_NAMES[view.winner] : 'Ничья')
    : view.startedAt === null ? 'До запуска' : next > world.duration ? 'Расчётов больше нет'
    : 'Расчёт через ' + (next-view.minute) + ' мин';
  return `<summary><b>Цель сезона</b><span>Секторы <strong>${Math.min(progress.held, REQUIRED_GOALS)}/${REQUIRED_GOALS}</strong></span>
    <span>Лифт <strong>${progress.installed}/${progress.total}</strong></span><i>${status}</i></summary>
    <div class="season-body">
      <div><h3>Удержите любые ${REQUIRED_GOALS} цели по ${HOLD_CYCLES} цикла подряд</h3>
      <p>Литиевая котловина в центре даёт один зачётный сектор и доступ к литию. Можно победить без неё. В зачёте ${progress.held} из ${progress.goals.length}.</p>
      <div class="season-targets">${progress.goals.map(({sector:s,held,contested,counted}) =>
        `<a href="#territory/${s.id}" data-counted="${counted}"><b>${safe(s.name)}</b>
        <span>${contested ? 'Спор' : held ? held + '/' + HOLD_CYCLES + ' цикл.' : s.owner ? FACTION_NAMES[s.owner] : 'Нейтральный'}</span>
        <progress value="${held}" max="${HOLD_CYCLES}"></progress></a>`).join('')}</div></div>
      <div><h3>Введите космический лифт в строй</h3>
      <p>Оба условия проверяются вместе в конце цикла. Если их выполнили обе стороны, выигрывает сторона с большим числом зачётных секторов. При равенстве игра продолжается. Без победителя к концу срока — ничья.</p>
      <p>Сезон ${world.season} · ${view.ended ? 'завершён' : 'осталось ' + Math.floor(remaining/1440) + ' д ' + Math.floor(remaining%1440/60) + ' ч ' + remaining%60 + ' мин'}. Ваш вклад за сезон · доставлено ${own?.delivered ?? 0} ед., установлено модулей ${own?.modules ?? 0}.</p>
      <a class="btn btn--small" href="#projects/elevator">К стройке лифта →</a></div>
    </div>`;
}

export function sectorImpact(view:CampaignView, sector:Sector):string {
  const faction = view.player.faction;
  const own = sector.owner === faction;
  if (sector.kind === 'base') return 'Столица защищена от захвата.';
  const changes = [TERRITORY_INCOME + ' кр. в казну за цикл'];
  if (isGoal(sector)) changes.push('зачётная цель');
  if (sector.kind === 'power') changes.push('2 ед. мощности каждому заводу');
  if (sector.material) changes.push(ITEM_LABELS[sector.material] + ' через плацдарм');
  if (sector.kind === 'logistic') changes.push('склад плацдарма на 1536 ед. и ускоренная зарядка');
  if (sector.rail) changes.push('участок магистрали');
  const stores = view.warehouses.filter(w => w.faction === faction && w.sector === sector.id);
  const ids = new Set(stores.map(w=>w.id));
  const orders = view.contracts.filter(c=>c.to && ids.has(c.to) && c.deadline > view.minute && c.accepted < c.quantity);
  const projects = stores.flatMap(w => w.project ? [PROJECTS[w.project][0]+' · '+(w.projectModules?.length ?? 0)+' мод.'] : []);
  const lines = view.world!.regionalLines.filter(l=>l.faction===faction && l.sector===sector.id).length;
  const vehicles = view.drones.filter(d=>ids.has(d.home) && ['idle','maintenance','charging'].includes(d.phase)).length;
  const exposure = stores.length ? `Ваши склады · ${stores.length}, на них ${stores.reduce((n,w)=>n+warehouseLoad(w),0)} ед. с резервами. Линий · ${lines}, техники на стоянке · ${vehicles}. ${projects.join(', ')}` : '';
  return [`${own ? 'Потери при утрате сектора' : 'Выгода при захвате'} · ${changes.join(', ')}.`,exposure,
    'При смене контроля остатки складов, стоящий транспорт, линии и модули в секторе переходят победителю. Для запуска захваченной площадки нужны технология и выбор площадки.',
    orders.length ? `Заказы на эти склады закроются · ${orders.length}. Неиспользованная оплата вернётся плательщику.` : ''].filter(Boolean).join(' ');
}

export function sectorStrategy(view:CampaignView, sector:Sector, reachable:boolean) {
  if (sector.kind === 'base') return '';
  const own = sector.owner === view.player.faction;
  const g = goalState(view,view.player.faction,sector);
  const next = nextCycle(view.minute);
  const timing = view.ended || view.startedAt === null ? '' : next > view.world!.duration ? 'Срок раньше следующего расчёта'
    : 'Ближайший расчёт через ' + (next-view.minute) + ' мин';
  return `<div class="sector-strategy">
    ${isGoal(sector) ? `<strong>${isCenter(sector) ? 'Центр · ' : ''}Цель сезона · ${g.held}/${HOLD_CYCLES} цикл.</strong>` : ''}
    <div>${own ? 'Под контролем' : reachable ? 'Граничит с вашей территорией' : 'Нет общей границы'}</div>
    <div>${timing}</div>
    ${own && g.interrupted ? '<b>Удержание прервано. В этом цикле зачёта не будет.</b>' : ''}
    ${!own && reachable ? '<div>Для захвата нужен полный цикл единоличного присутствия и общая граница. Захват даёт первый цикл удержания.</div>' : ''}
    <details><summary>${own ? 'Что рискуем потерять' : 'Что изменится при захвате'}</summary>${safe(sectorImpact(view,sector))}</details>
  </div>`;
}
