import { getEnergyStats } from '../core/economy';
import { ITEM_LABELS } from '../core/recipes';
import { PROJECTS, type ProjectId } from './content';
import { emptyContribution, type ContributionTotals } from './contribution';
import { factoryFlow } from './factory-flow';
import { waitingVotes, isNextSeasonCommand } from './governance';
import { describe } from './governance-ui';
import { CYCLE_MINUTES, GOODS, cargoSize, factoryId, warehouseLoad, type CampaignView, type Inventory } from './model';
import { municipalOffer } from './municipal';
import { installedProjectModules } from './projects';
import { safe } from './campaign-html';

interface Row { label:string; href:string; urgent?:boolean }
const projects = Object.keys(PROJECTS) as ProjectId[];
const signed = (n:number) => (n>0 ? '+' : '') + n;
const supply = '#production/supply';

export function factoryIssues(view:CampaignView):Row[] {
  const flow = factoryFlow(view);
  if (!flow) return [];
  const {player} = view;
  const rows:Row[] = [];
  if (player.factory.isPaused) rows.push({label:'Завод на паузе',href:'#production'});
  else if (player.policy?.status?.brownout ?? getEnergyStats(player.factory).brownout) rows.push({label:'Недостаточно мощности для работы завода',href:'#production'});
  else if (player.policy?.status?.shed?.length) rows.push({label:'Питание снято по приоритету · станций ' + player.policy.status.shed.length,href:'#production'});
  if (flow.room <= 0) rows.push({label:'Склад заполнен · ' + warehouseLoad(flow.store) + '/' + flow.store.capacity + ', нужен вывоз',href:supply});
  const line = flow.lines.find(l=>l.machine.enabled && l.stock+l.buffered<l.quantity);
  if (line) rows.push({label:'Не хватает сырья · '+ITEM_LABELS[line.good]+' · доступно '+line.stock+', в буфере '+line.buffered+', нужно '+line.quantity,href:supply});
  return rows;
}

// Net changes survive rotation of the shared 200-event log. Stock already
// excludes reservations. Never reconstruct revenue from the balance delta.
export interface ReturnPoint {
  minute:number;
  sequence:number;
  credits:number;
  skipped:number;
  total:ContributionTotals;
  stock:Inventory;
  received:Inventory;
  reserved:number;
  owners:(string|null)[];
  modules:string[];
  issues:string[];
  orders:string[];
  votes:string[];
}

export function returnPoint(view:CampaignView): ReturnPoint {
  const {player,world,minute} = view;
  const store = view.warehouses.find(w=>w.id===factoryId(player.id) && w.faction===player.faction);
  return {
    minute, sequence:view.sequence ?? 0, credits:player.factory.credits, skipped:player.offline?.skipped ?? 0,
    total:{...(player.contribution?.total ?? emptyContribution())}, stock:{...store?.stock}, received:{...player.received},
    reserved:store ? warehouseLoad(store)-cargoSize(store.stock) : 0,
    owners:world?.sectors.map(s=>s.owner) ?? [],
    modules:projects.map(id=>installedProjectModules(view,player.faction,id).join(',')),
    issues:factoryIssues(view).map(row=>row.label),
    orders:view.contracts.filter(c=>c.faction===player.faction && c.deadline>minute && c.accepted<c.quantity).map(c=>c.id),
    votes:waitingVotes(view,player).map(p=>p.id),
  };
}

export function validPoint(point:ReturnPoint):boolean {
  return Number.isSafeInteger(point?.minute) && point.minute>=0 && Number.isSafeInteger(point.sequence)
    && Number.isFinite(point.credits) && Number.isFinite(point.skipped) && !!point.total && !!point.stock
    && [point.owners,point.modules,point.issues,point.orders,point.votes].every(Array.isArray);
}

export function returnRows(view:CampaignView, previous:ReturnPoint, now=returnPoint(view)):Row[] {
  const {player,minute,world} = view;
  if (!world || view.startedAt===null || minute<previous.minute || now.sequence<previous.sequence) return [];
  const rows:Row[] = [];
  const skipped = now.skipped-previous.skipped;
  if (skipped>0) rows.push({href:view.ended?'#journal/contribution':supply,urgent:true,label:'Предел автономности 24 ч · пропущено '+skipped+' мин работы завода'});
  const elapsed = minute-previous.minute;
  for (const issue of factoryIssues(view)) {
    if (!previous.issues.includes(issue.label)) rows.push({...issue,urgent:true});
  }
  for (const vote of waitingVotes(view,player)) {
    const season = isNextSeasonCommand(vote.command);
    if (previous.votes.includes(vote.id) && (season || vote.expiresMinute-minute>60 || vote.expiresMinute-previous.minute<=60)) continue;
    rows.push({urgent:true,href:'#votes/'+encodeURIComponent(vote.id),
      label:'Голосование · '+(season?'новый сезон':(vote.expiresMinute-minute)+' мин · '+describe(vote,view))});
  }
  const opportunities:Row[]=[];
  for (const c of [...view.contracts].sort((a,b)=>a.deadline-b.deadline)) {
    if (c.faction!==player.faction || c.accepted===c.quantity) continue;
    const known = previous.orders.includes(c.id);
    const mine = [c.buyer,c.supplier,c.requestedSupplier].includes(player.id);
    if (c.deadline<=minute && (!known || !mine)) continue;
    if (known && (!mine || !elapsed || c.deadline-minute>60 ||
      c.deadline>minute && c.deadline-previous.minute<=60)) continue;
    if (!mine && (c.supplier || c.requestedSupplier)) continue;
    const href='#market/'+encodeURIComponent(c.id);
    const label=c.id+' · '+ITEM_LABELS[c.good]+' × '+(c.quantity-c.accepted)+' · '+(c.deadline<=minute?'срок истёк':(c.deadline-minute)+' мин до срока');
    if (mine) rows.push({href,label,urgent:true});
    else opportunities.push({href,label:'Новый заказ · '+label});
  }
  if (now.credits!==previous.credits)
    rows.push({href:'#journal/contribution',label:'Баланс '+signed(now.credits-previous.credits)+' кр. · сейчас '+now.credits+' кр.'});
  const arrived = GOODS.flatMap(g=>{
    const amount=(now.received[g] ?? 0)-(previous.received?.[g] ?? 0);
    return amount>0 ? [ITEM_LABELS[g]+' × '+amount] : [];
  });
  if (arrived.length) rows.push({href:view.ended?'#production/stock':supply,
    label:'Разгружено на заводе · '+arrived.slice(0,3).join(', ')+(arrived.length>3?' и ещё '+(arrived.length-3):'')});
  const changes = GOODS.flatMap(g=>{
    const value = now.stock[g] ?? 0;
    const delta = value-(previous.stock[g] ?? 0);
    return delta ? [ITEM_LABELS[g]+' '+signed(delta)+' → '+value] : [];
  });
  if (now.reserved!==previous.reserved) changes.push('В резерве '+now.reserved+' ед.');
  if (changes.length) rows.push({href:'#production/stock',label:'Свободно · '+changes.slice(0,3).join(', ')+(changes.length>3?' и ещё '+(changes.length-3):'')});
  const metrics = {produced:'Выпуск',delivered:'Доставлено',orders:'Закрыто заказов',modules:'Установлено модулей'};
  const work = (Object.keys(metrics) as (keyof ContributionTotals)[]).flatMap(key=>{
    const n=now.total[key]-previous.total[key];
    return n>0 ? [metrics[key]+' '+n] : [];
  });
  if (work.length) rows.push({href:'#journal/contribution',label:work.join(' · ')});
  for (const [i,s] of world.sectors.entries()) {
    if (s.owner===previous.owners[i] || (s.owner!==player.faction && previous.owners[i]!==player.faction)) continue;
    rows.push({href:'#territory/'+s.id,label:(s.owner===player.faction?'Под контролем · ':'Потерян сектор · ')+s.name});
  }
  projects.forEach((id,index)=>{
    const layers = now.modules[index];
    if (layers===previous.modules[index]) return;
    rows.push({href:'#projects/'+id,label:PROJECTS[id][0]+' · установлено '+(layers ? layers.split(',').length : 0)+'/'+PROJECTS[id][2].length});
  });
  const offer = municipalOffer(view,player);
  if (offer.status==='ready' && Math.floor(previous.minute/CYCLE_MINUTES)!==offer.cycle)
    opportunities.push({href:'#exchange/municipal',label:'Муниципальный заказ · '+ITEM_LABELS[offer.good]+' × '+offer.quantity+' · '+offer.quantity*offer.price+' кр.'});
  return rows.concat(opportunities);
}

export function returnLinks(rows:Row[]):string {
  return rows.map(({label,href,urgent})=>`<a href="${safe(href)}" data-urgent="${!!urgent}"><span>${safe(label)}</span><b aria-hidden="true">→</b></a>`).join('');
}

export function workHistory(view:CampaignView):string {
  const work = view.player.contribution?.recent;
  if (!work?.length) return '';
  const rows = work.slice(-5).reverse().map(entry=>{
    const project = entry.project && PROJECTS[entry.project][0];
    const cycle = Math.ceil(Math.max(1,entry.minute+(entry.kind==='module'?1:0))/CYCLE_MINUTES);
    const target = entry.kind==='module' ? '#projects/'+entry.project : entry.order && view.contracts.some(c=>c.id===entry.order)
      ? '#market/'+encodeURIComponent(entry.order) : entry.project ? '#projects/'+entry.project : '#territory/vehicle/'+encodeURIComponent(entry.vehicle);
    const detail = entry.kind==='module' ? project+' · установлен модуль '+(entry.module+1)
      : entry.destination+' · принято '+entry.units+' ед.'+(entry.order?' · '+entry.order:'')+(entry.paid?' · +'+entry.paid+' кр.':'');
    return {href:target,label:'Цикл '+cycle+' · '+detail};
  });
  return '<h3>Последние поставки и монтаж</h3><div class="return-links">'+returnLinks(rows)+'</div>';
}
