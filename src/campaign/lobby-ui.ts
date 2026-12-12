import { ITEM_LABELS, RECIPES } from '../core/recipes';
import { formatRecipeInputs } from '../ui/recipe-options';
import { EQUIPMENT } from './content';
import { specializationDiscountPercent, specializationEquipment, starterAssembly } from './factory';
import { STARTER_LITHIUM } from './factory-sites';
import { suggestedRoles, type CampaignLobby } from './lobby';
import { FACTIONS, FACTION_NAMES, ROLES, ROLE_NAMES, type Faction, type Role } from './model';
import { roleTerms } from './municipal';

const machines: Record<Role, string> = {
  airframe: `<path fill="#d08d46" d="M22 62V14h9v48zm48 0V14h9v48z"/>
    <path fill="#526772" d="M17 7h67v13H17zm18 21h31v9H35zM31 55h39v6H31z"/>
    <path fill="#96a8b1" d="M42 20h17v8H42zm0 17h17v5H42z"/>
    <path fill="#ddb275" d="m37 54 6-7h14l6 7z"/><path stroke="#f4d7a2" d="M23 13h8m4 0h8m4 0h8m4 0h8m4 0h8"/>`,
  battery: `<path fill="none" stroke-width="4" d="M50 24V10H30v22m20-22h20v22"/>
    ${[20,61].map(x => `<g transform="translate(${x} 23)"><rect width="20" height="37" rx="8" fill="#62949b"/>
      <path fill="#d3dfe2" d="M-1 6h22v5H-1zm0 20h22v5H-1zM6-4h8v4H6z"/><path stroke="#c1eeed" d="M6 14v9"/></g>`).join('')}
    <rect x="41" y="34" width="19" height="26" fill="#596d75"/><circle cx="50" cy="42" r="5" fill="#eff3ef"/><path d="m50 42 2-3m-6 13h9"/>`,
  controller: `<path fill="#a2afb4" d="M21 57V10h60v48H70V23H32v34z"/>
    <path fill="#43686c" d="M16 50h69v12H16zM40 11h20v19H40z"/><path fill="#d8ae6d" d="M45 30h10v7H45z"/>
    <path d="M50 37v6m-6-6v5m12-5v5M25 14h6m40 0h6"/><path fill="#51b89d" d="M34 45h32v5H34z"/>
    <path stroke="#e4f6e8" d="M23 56h5m5 0h5m5 0h5"/><path fill="#344c5a" d="M65 25h23v15H65z"/>
    <path fill="none" stroke="#88efbc" d="M68 33h4l2-4 4 7 2-3h5"/>`,
};

export function roleCards(selected: Role, team?: CampaignLobby['teams'][Faction]): string {
  const suggested = team ? suggestedRoles(team.roles) : [];
  return ROLES.map(role => {
    const { level } = starterAssembly(role);
    const { quantity } = roleTerms[role];
    const count = team?.roles[role];
    const demand = suggested.includes(role);
    const equipment = specializationEquipment[role].map(id => EQUIPMENT[id].name.toLowerCase()).join(', ');
    return `<label class="role-card" data-role="${role}">
      <span class="role-name"><input type="radio" name="role" required aria-label="${ROLE_NAMES[role]}" value="${role}" ${role === selected ? 'checked' : ''}>
        <strong>${ROLE_NAMES[role]}</strong></span>
      <span class="role-diagram"><svg viewBox="0 0 100 74" aria-hidden="true" stroke="#2b414c" stroke-width="1.7" stroke-linejoin="round">
        ${machines[role]}<path fill="#738792" d="M13 62h75v6H13z"/></svg>
        <span><small>Этаж 0${level + 1}</small><b>${ITEM_LABELS[role]}</b></span></span>
      ${team ? `<span class="role-demand" data-needed="${demand}">${demand ? (count ? 'Рекомендуем' : 'Нужен специалист') : 'В команде'} · ${count} чел.</span>` : ''}
      <span><b>Сборка</b> · ${formatRecipeInputs(RECIPES[role])}</span>
      ${role === 'battery' ? `<span class="role-warning">Нужен литий. На старте ${STARTER_LITHIUM} ед., затем нужна доставка на завод.</span>` : ''}
      <span><b>−${specializationDiscountPercent}%</b> · ${equipment}</span>
      <span class="role-order">Установите станцию и отгрузите ${quantity} ед. на склад для первого заказа.</span>
    </label>`;
  }).join('');
}

function startNote(missing: Faction[], organizer: string): string {
  return `${organizer} запускает сезон, когда есть игроки с обеих сторон. ${missing.length
    ? 'Ждём участников — ' + missing.map(side => FACTION_NAMES[side]).join(' и ') + '.' : 'Обе стороны готовы.'}`;
}

export function lobbyNote(lobby: CampaignLobby): string {
  const missing = FACTIONS.filter(side => !lobby.teams[side].members);
  return `Сезон ${lobby.season} · ${lobby.ended ? 'завершён. Набор закрыт.' : lobby.started
    ? 'уже идёт. Можно присоединиться при наличии мест.' : 'ожидание. ' + startNote(missing, 'Первый владелец завода')}`;
}

export function waitingNote(members: { faction: Faction }[], host: boolean) {
  const missing = FACTIONS.filter(side => !members.some(member => member.faction === side));
  return { ready: !missing.length, detail: startNote(missing, host ? 'Организатор (вы)' : 'Организатор') };
}

export function bindLobby(form: HTMLFormElement) {
  const faction = form.querySelector<HTMLSelectElement>('[name=faction]')!;
  const cards = form.querySelector<HTMLElement>('.role-cards')!;
  const submit = form.querySelector<HTMLButtonElement>('button[type=submit]')!;
  const counts = form.querySelector<HTMLElement>('.lobby-counts')!;
  const status = form.querySelector<HTMLElement>('[data-lobby-note]')!;
  let latest: CampaignLobby | undefined;
  function refreshRoles() {
    const team = latest?.teams[faction.value as Faction];
    cards.hidden = !team?.free;
    submit.disabled = !team?.free;
    if (team?.free) {
      const current = cards.querySelector<HTMLInputElement>('input:checked')?.value as Role | undefined;
      const focused = cards.contains(document.activeElement);
      cards.innerHTML = roleCards(current ?? suggestedRoles(team.roles)[0] ?? ROLES[0], team);
      if (focused) cards.querySelector<HTMLInputElement>('input:checked')?.focus({ preventScroll: true });
    } else cards.replaceChildren();
  }
  faction.addEventListener('change', refreshRoles);
  return (lobby: CampaignLobby, reset = false) => {
    if (!reset && JSON.stringify(latest) === JSON.stringify(lobby)) return;
    latest = lobby;
    const previous = faction.value as Faction;
    const open = FACTIONS.filter(side => lobby.teams[side].free);
    const smallest = open.sort((a, b) => lobby.teams[a].members - lobby.teams[b].members)[0];
    const lostSeat = !reset && !!previous && !open.includes(previous);
    status.textContent = lobbyNote(lobby) + (!open.length && !lobby.ended ? ' Свободных мест нет.' :
      lostSeat ? ' Выбранная сторона заполнилась. Выберите другую фракцию.' : '');
    counts.innerHTML = FACTIONS.map(side => {
      const team = lobby.teams[side];
      return `<div><span class="frontier-faction-dot" data-owner="${side}"></span><strong>${FACTION_NAMES[side]}</strong>
        <span>${team.members} чел. · ${team.free ? 'свободно ' + team.free : 'мест нет'}</span></div>`;
    }).join('');
    faction.replaceChildren(new Option('Выберите сторону', ''), ...FACTIONS.map(side => {
      const team = lobby.teams[side];
      const option = new Option(`${FACTION_NAMES[side]}${team.free ? '' : ' · мест нет'}`, side);
      option.disabled = !team.free;
      return option;
    }));
    faction.value = reset ? smallest ?? '' : lostSeat ? '' : previous;
    if (reset) cards.replaceChildren();
    refreshRoles();
    if (lostSeat) faction.focus();
  };
}
