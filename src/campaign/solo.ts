import type { CampaignAccess } from './access';
import { ensureContinentDeposits } from './content';
import { advanceCampaign, applyCampaignCommand, campaignView, createCampaign, joinCampaign } from './engine';
import { makePlayer } from './factory';
import { isFactorySite, newFactoryWarehouse } from './factory-sites';
import { factoryId, ROLES, type CampaignCommand, type CampaignState, type CampaignView, type Player, type Role } from './model';
import { quoteSoloOrder } from './solo-quote';
import { factoryStore } from './solo-factories';
import { rivalDecisionMinutes, runSoloRivalTurn, soloRivalMembers } from './solo-rival';
import { runSoloSuppliers, soloSuppliers } from './solo-suppliers';

const storageKey = 'room-factory:solo-campaign:v1';
const playerId = 'solo-director';
const minuteLength = 60_000;
const catchUpMinutes = 180;
type SoloStorage = Pick<Storage, 'getItem' | 'setItem'>;
type SoloAction = CampaignCommand | { type: 'solo-specialization'; role: Role };

function addSuppliers(state: CampaignState): boolean {
  if (state.ended) return false;
  const missing = soloSuppliers.filter(supplier => !state.players.some(member => member.id === supplier.id));
  for (const supplier of missing) joinCampaign(state, supplier.id, supplier.name, 'foundry', supplier.role, 'complete');
  return missing.length > 0;
}

function canChooseSpecialization(state: Pick<CampaignState, 'startedAt' | 'ended'>, player: Player): boolean {
  if (state.startedAt !== null || state.ended || player.policy || player.starterBlueprint !== 'incomplete') return false;
  const initial = makePlayer(player.id, player.name, player.faction, player.role, 'incomplete');
  return JSON.stringify(player.factory) === JSON.stringify(initial.factory) && JSON.stringify(player.ports) === JSON.stringify(initial.ports);
}

function chooseSpecialization(state: CampaignState, player: Player, role: Role): boolean {
  if (!ROLES.includes(role) || !canChooseSpecialization(state, player)) {
    throw new Error('Выберите специализацию в лобби до запуска кампании и настройки завода.');
  }
  if (role === player.role) return false;
  const store = factoryStore(state, player);
  const starter = makePlayer(player.id, player.name, player.faction, role, 'incomplete');
  Object.assign(player, starter, { revision: player.revision + 1 });
  Object.assign(store, newFactoryWarehouse(player, { sector: store.sector, plot: store.plot }, true));
  return true;
}

function populateSoloLobby(state: CampaignState): void {
  for (const member of soloRivalMembers) joinCampaign(state, member.id, member.name, 'relay', member.role, 'complete');
  addSuppliers(state);
}

export function newSoloCampaign(): CampaignState {
  const state = createCampaign();
  const player = joinCampaign(state, playerId, 'Управляющий', 'foundry', 'airframe', 'incomplete');
  player.lastActiveMinute = 0;
  populateSoloLobby(state);
  return state;
}

function elapsedMinute(state: CampaignState, now: number, minuteMs: number): number {
  if (state.startedAt === null) return 0;
  return Math.min(state.world!.duration, Math.floor((now - state.startedAt) / minuteMs));
}

export function advanceSoloCampaign(state: CampaignState, now: number, minuteMs: number, budget = catchUpMinutes): void {
  if (state.startedAt === null || state.ended) return;
  const target = Math.min(elapsedMinute(state, now, minuteMs), state.minute + budget);
  while (state.minute < target && !state.ended) {
    const decision = (Math.floor(state.minute / rivalDecisionMinutes) + 1) * rivalDecisionMinutes;
    advanceCampaign(state, state.startedAt + Math.min(target, decision) * minuteMs, minuteMs);
    if (state.minute === decision && !state.ended) {
      runSoloRivalTurn(state);
      runSoloSuppliers(state, humanPlayer(state));
    }
  }
}

function humanPlayer(state: CampaignState): Player {
  const player = state.players.find(member => member.id === playerId);
  if (!player) throw new Error('В сохранении отсутствует завод игрока.');
  return player;
}

function loadSolo(storage: SoloStorage): { state: CampaignState; fresh: boolean } {
  const raw = storage.getItem(storageKey);
  if (raw === null) return { state: newSoloCampaign(), fresh: true };
  try {
    const state = JSON.parse(raw) as CampaignState;
    if (state.version === 1 && state.world && Array.isArray(state.players) && Array.isArray(state.warehouses)
      && state.host === playerId && Number.isSafeInteger(state.minute)) {
      humanPlayer(state);
      return { state, fresh: false };
    }
  } catch {
    // Keep an unreadable save available for recovery.
  }
  throw new Error('Сохранение одиночной кампании не удалось прочитать.');
}

export function createSoloAccess(storage: SoloStorage, clock = Date.now, minuteMs = minuteLength): CampaignAccess {
  let latest: CampaignState | undefined;
  function transact(previous: CampaignView | undefined, command?: SoloAction): CampaignView {
    const { state, fresh } = loadSolo(storage);
    const now = clock();
    const before = state.minute;
    const depositsAdded = ensureContinentDeposits(state.world!.sectors);
    const suppliersAdded = addSuppliers(state);
    advanceSoloCampaign(state, now, minuteMs);
    const player = humanPlayer(state);
    let changed = fresh || depositsAdded || suppliersAdded || state.minute !== before;

    function save(): void {
      state.sequence = (state.sequence ?? 0) + 1;
      storage.setItem(storageKey, JSON.stringify(state));
    }

    if (changed) save();
    if (!state.ended && state.minute < elapsedMinute(state, now, minuteMs)) {
      if (command) throw new Error('Кампания досчитывает пропущенное время. Повторите действие через несколько секунд.');
    } else {
      changed = false;
      if (!state.ended && player.lastActiveMinute !== state.minute) {
        player.lastActiveMinute = state.minute;
        changed = true;
      }
      if (command) {
        if (command.type === 'solo-specialization') {
          changed = chooseSpecialization(state, player, command.role) || changed;
        } else if (command.type === 'vote' || command.type === 'launch' || command.type === 'world'
          && ['switch-faction', 'offer-swap', 'accept-swap', 'cancel-swap'].includes(command.command.action)) {
          throw new Error('Это действие доступно в сетевой кампании.');
        } else {
          if (command.type === 'contract') {
            const quote = quoteSoloOrder(state, player, command);
            if (!quote.quantity || quote.quantity !== command.quantity)
              throw new Error(`К сроку доступно ${quote.quantity} из ${command.quantity}. ${quote.reason}. Деньги не списаны.`);
          }
          applyCampaignCommand(state, player, command, now);
          if (command.type === 'world' && command.command.action === 'next') {
            // Archive the actual old roster first. Only the new lobby uses today's AI lineup.
            state.players = [player];
            state.warehouses = state.warehouses.filter(store => !isFactorySite(store) || store.id === factoryId(player.id));
            populateSoloLobby(state);
          }
          changed = true;
        }
      }
      if (changed) save();
    }
    latest = state;
    if (previous?.sequence === state.sequence && previous) return previous;
    const view = campaignView(state, humanPlayer(state), minuteMs);
    const target = elapsedMinute(state, now, minuteMs);
    if (!state.ended && state.minute < target) view.catchUpTo = target;
    return view;
  }

  function run(previous: CampaignView | undefined, command?: SoloAction): Promise<CampaignView> {
    const locks = globalThis.navigator?.locks;
    if (locks) return locks.request(storageKey, async () => transact(previous, command));
    return Promise.resolve().then(() => transact(previous, command));
  }

  return {
    mode: 'solo',
    quoteOrder: command => latest && quoteSoloOrder(latest, humanPlayer(latest), command),
    read: previous => run(previous),
    send: command => run(undefined, command),
    specialization: {
      available: view => canChooseSpecialization(view, view.player),
      change: role => run(undefined, { type: 'solo-specialization', role }),
    },
  };
}

export function openSoloCampaign(): CampaignAccess {
  return createSoloAccess({
    getItem: key => localStorage.getItem(key),
    setItem: (key, value) => localStorage.setItem(key, value),
  });
}
