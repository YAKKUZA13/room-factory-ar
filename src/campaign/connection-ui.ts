import type { CampaignMode } from './access';
import type { CampaignView } from './model';
import { OWNER_WINDOW } from './factory';

export function mountConnection(root:HTMLElement, mode:CampaignMode, refresh:()=>void) {
  const local = mode==='solo';
  let stale = false;
  let expired = false;
  let unknown = '';
  let notice = '';
  let requiresReview = false;
  let prevented = false;
  let latest: CampaignView | undefined;
  let received = 0;
  let timeout = 0;
  const stamp = root.querySelector('span')!;
  const detail = root.querySelector('strong')!;
  const retry = root.querySelector('button')!;
  const progress = root.querySelector('progress')!;
  function paint() {
    if (!latest || mode==='training') return;
    const {minute,catchUpTo,player,startedAt,ended} = latest;
    root.hidden = startedAt===null && !stale && !notice;
    root.dataset.state = stale ? 'stale' : catchUpTo ? 'computing' : requiresReview ? 'review' : 'current';
    const age = Math.max(0,Math.floor((Date.now()-received)/1000));
    stamp.textContent = (local ? 'Сохранено' : 'Подтверждено')+' · тик '+minute+(stale ? ' · '+age+' с назад':'');
    const offline = player.offline?.through===minute && !ended && !catchUpTo;
    detail.textContent = expired ? 'Данные устарели. Ждём обновления.' : stale ? (local?'Сохранение недоступно':'Связь потеряна')+' · данные устарели. '+(unknown?'Проверим команду без повтора.':'')
      : catchUpTo ? 'Досчёт · '+minute+' из '+catchUpTo+' мин. Дождитесь окончания.'
      : notice || (offline ? 'Предел 24 ч без владельца · запуск со следующего тика' :
        !ended && minute>0 && minute-(player.lastActiveMinute ?? minute)===OWNER_WINDOW ? 'Достигнут предел автономности 24 ч' : '');
    if (prevented) detail.textContent+=' Новая команда не отправлена.';
    progress.hidden = !catchUpTo;
    if (catchUpTo) { progress.max = catchUpTo; progress.value = minute; }
    retry.hidden = !stale && !notice;
    retry.textContent = stale ? 'Обновить' : 'Понятно';
  }
  retry.addEventListener('click',()=>{
    if (stale) refresh();
    else { notice=''; requiresReview=prevented=false; paint(); }
  });
  function fail(id='') {
    expired=false;
    if (id) unknown=id;
    stale=true;
    paint();
  }
  return {
    fail,
    get blocked() { return stale || requiresReview || !!latest?.catchUpTo; },
    explain() { prevented=true; paint(); root.scrollIntoView({block:'center',behavior:'instant'}); },
    accept(view:CampaignView) {
      if (mode==='training') return;
      if (latest?.player.id!==view.player.id) { stale=requiresReview=prevented=false; notice=unknown=''; }
      if (!view.catchUpTo && !requiresReview) prevented=false;
      if ((stale && !expired || unknown) && !view.catchUpTo && !requiresReview) {
        requiresReview=!!unknown;
        notice = local ? 'Сохранение доступно.' : 'Связь восстановлена.';
        if (unknown) notice += view.player.commandReceipt?.id===unknown ?
          ' Команда подтверждена сервером.' : ' Подтверждение команды не найдено. Проверьте результат перед повтором.';
        unknown='';
      }
      latest=view;
      received=Date.now();
      stale=expired=false;
      window.clearTimeout(timeout);
      timeout=window.setTimeout(()=>{
        if (stale) return;
        stale=expired=true;
        paint();
      },15_000);
      paint();
    },
  };
}
