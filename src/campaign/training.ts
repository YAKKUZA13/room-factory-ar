import { getEnergyStats } from '../core/economy';
import { createInitialFactoryState } from '../core/initial-world';
import { firstLineStep } from '../core/tutorial';
import type { CampaignAccess } from './access';
import { advanceCampaign, applyCampaignCommand, campaignView, createCampaign, joinCampaign, warehouse } from './engine';
import { cargoSize, factoryId, hubId, type CampaignCommand, type CampaignState, type CampaignView, type Player } from './model';
import { reserveCargo } from './reservations';

const storageKey = 'room-factory-training-v1';
const trainingEpoch = 1000;
const minuteMs = 600;
const limit = 180;
const actionLimit = 64;
export const learnerId = 'training-operator';
export const trainingOrderId = 'УЧ-1';
export const trainingQuantity = 2;

interface TrainingAction { minute: number; command: CampaignCommand }
export interface TrainingProof { version: 1; minute: number; actions: TrainingAction[] }

function learner(state: CampaignState): Player {
  return state.players[0]!;
}

function initialTraining(): CampaignState {
  const state = createCampaign();
  const player = joinCampaign(state, learnerId, 'Ученик', 'foundry', 'airframe');
  const rival = joinCampaign(state, 'training-rival', 'Учебный соперник', 'relay', 'battery');
  player.factory = createInitialFactoryState({ factoryId: learnerId, credits: 220 });
  player.ports = [];
  rival.factory = createInitialFactoryState({ factoryId: rival.id });
  rival.factory.isPaused = true;
  rival.ports = [];
  applyCampaignCommand(state, player, { type: 'start' }, trainingEpoch);
  return state;
}

function order(state: Pick<CampaignState, 'contracts'>) {
  return state.contracts.find(entry => entry.id === trainingOrderId);
}

function completed(state: Pick<CampaignState, 'contracts'>, player: Player): boolean {
  return (player.produced.plate ?? 0) >= trainingQuantity && order(state)?.accepted === trainingQuantity;
}

function readyLine(player: Player): boolean {
  return !getEnergyStats(player.factory).brownout
    && firstLineStep(player.factory, true, 'plate', new Set(player.ports)) === 4;
}

function reachedLimit(state: CampaignState): boolean {
  return state.minute >= limit;
}

function advanceTraining(state: CampaignState, target: number): void {
  const player = learner(state);
  while (state.minute < target && !reachedLimit(state) && !completed(state, player)) {
    const contract = order(state);
    if (contract ? !state.drones.some(drone => drone.route?.contract === contract.id) : !readyLine(player)) return;
    advanceCampaign(state, trainingEpoch + (state.minute + 1) * minuteMs, minuteMs);
    const source = warehouse(state, factoryId(learnerId));
    if (!contract && reserveCargo(source, trainingOrderId, { plate: trainingQuantity })) {
      state.contracts.push({ id: trainingOrderId, buyer: 'municipal-foundry', supplier: player.id, faction: player.faction,
        good: 'plate', quantity: trainingQuantity, accepted: 0, price: 18, deadline: limit,
        to: hubId(player.faction), municipal: { cycle: 0, freightAllowance: 24, freightSpent: 0 } });
      state.events.push({ minute: state.minute, faction: player.faction,
        message: 'Учебный контракт. Доставьте две пластины в сборочный хаб.' });
    }
  }
}

function applyTrainingCommand(state: CampaignState, command: CampaignCommand): void {
  const player = learner(state);
  if (completed(state, player)) throw new Error('Обучение уже пройдено.');
  if (reachedLimit(state)) throw new Error('Учебную сессию нужно начать заново.');
  if (command.type === 'edit') {
    const edit = command.command;
    const unsupported = edit.type === 'place' && (player.factory.buildings.length >= 12 || edit.buildingType === 'lift'
      || (edit.buildingType === 'extractor' && edit.resource !== undefined && edit.resource !== 'ore'));
    const wrongFloor = (edit.type === 'place' || edit.type === 'move') && (edit.level ?? 0) !== 0;
    const wrongRecipe = 'recipe' in edit && edit.recipe !== undefined && edit.recipe !== 'plate';
    const wrongResource = 'resource' in edit && edit.resource !== undefined && edit.resource !== 'ore';
    if (unsupported || wrongFloor || wrongRecipe || wrongResource || edit.type === 'pause' || edit.type === 'reset-factory') {
      throw new Error('В учебной линии используются первый этаж, руда, конвейер и рецепт «Пластина».');
    }
  } else if (command.type === 'port') {
    const station = player.factory.buildings.find(building => building.id === command.building);
    if (station?.type !== 'processor' || station.recipe !== 'plate') throw new Error('Включите экспорт на станции пластин.');
  } else if (command.type === 'route') {
    if (command.contract !== trainingOrderId || command.from !== factoryId(player.id) || command.to !== hubId(player.faction)
      || command.cargo.plate !== trainingQuantity || cargoSize(command.cargo) !== trainingQuantity || command.repeat
      || command.batteryBelow !== null || cargoSize(command.backhaul ?? {})) {
      throw new Error('Выберите учебный контракт и отправьте две пластины в сборочный хаб.');
    }
  } else {
    throw new Error('Это действие доступно в полной кампании.');
  }
  applyCampaignCommand(state, player, command, trainingEpoch + state.minute * minuteMs);
}

function validateMinute(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > limit) throw new Error('Неверное время обучения.');
  return value;
}

function replay(input: unknown, parse: (raw: unknown) => CampaignCommand): { state: CampaignState; proof: TrainingProof } {
  const data = input as Partial<TrainingProof> | null;
  if (data?.version !== 1 || !Array.isArray(data.actions) || data.actions.length > actionLimit) throw new Error('Нет записи обучения.');
  const proof: TrainingProof = { version: 1, minute: validateMinute(data.minute), actions: [] };
  const state = initialTraining();
  for (const raw of data.actions) {
    const minute = validateMinute(raw?.minute);
    if (minute < state.minute || minute > proof.minute) throw new Error('Нарушена последовательность действий обучения.');
    advanceTraining(state, minute);
    if (state.minute !== minute) throw new Error('До этого шага не было выполнено предыдущее задание.');
    const command = parse(raw.command);
    applyTrainingCommand(state, command);
    proof.actions.push({ minute, command });
  }
  advanceTraining(state, proof.minute);
  if (state.minute !== proof.minute) throw new Error('Учебная сессия ещё не дошла до этого времени.');
  return { state, proof };
}

export function verifyTrainingProof(input: unknown, parse: (raw: unknown) => CampaignCommand): boolean {
  try {
    const { state } = replay(input, parse);
    return completed(state, learner(state));
  } catch {
    return false;
  }
}

const localCommand = (input: unknown) => input as CampaignCommand;

function savedTraining(): { state: CampaignState; proof: TrainingProof } {
  try {
    const raw = localStorage.getItem(storageKey);
    if (raw) return replay(JSON.parse(raw), localCommand);
  } catch { /* Start a new exercise if the local record cannot be loaded. */ }
  return { state: initialTraining(), proof: { version: 1, minute: 0, actions: [] } };
}

export function completedTrainingProof(): TrainingProof | undefined {
  const { state, proof } = savedTraining();
  return completed(state, learner(state)) ? proof : undefined;
}

export function resetTraining(): void {
  localStorage.removeItem(storageKey);
}

export function trainingSummary(view: CampaignView): { text: string; completed: boolean } {
  const player = view.player;
  if (completed(view, player)) return { text: 'Хаб принял две пластины. Обучение пройдено, можно вступать в кампанию.', completed: true };
  if (order(view)) {
    const travelling = view.drones.some(drone => drone.route?.contract === trainingOrderId);
    return { text: travelling ? 'Борт забирает партию и доставляет её в хаб. Дождитесь приёмки.'
      : 'На карте нажмите «Отправить груз», выберите сборочный хаб и контракт УЧ-1. Отправьте две пластины.', completed: false };
  }
  const step = firstLineStep(player.factory, true, 'plate');
  const guidance = [
    'Разместите завод на первом этаже.', 'Поставьте генератор на первом этаже.',
    'Поставьте добытчик руды. Стрелка показывает направление подачи.',
    'Соедините добытчик со станцией конвейером. Поверните стрелки к станции и выберите рецепт «Пластина».',
    readyLine(player) ? 'Линия работает. Дождитесь двух пластин на складе.'
      : getEnergyStats(player.factory).brownout ? 'Линии не хватает энергии. Включите генератор или добавьте ещё один.'
        : 'Выберите станцию пластин и включите «Отгрузку», чтобы пластины попали на склад.',
  ];
  return { text: guidance[step]!, completed: false };
}

function trainingSession(state: CampaignState, proof: TrainingProof) {
  return {
    view(): CampaignView {
      return { ...structuredClone(campaignView(state, learner(state), minuteMs)),
        startedAt: Date.now() - state.minute * minuteMs, sequence: state.minute + proof.actions.length };
    },
    advance(minutes: number): void {
      advanceTraining(state, Math.min(limit, state.minute + minutes));
      proof.minute = state.minute;
    },
    send(command: CampaignCommand): void {
      if (proof.actions.length >= actionLimit) throw new Error('Слишком много попыток. Начните учебную сессию заново.');
      applyTrainingCommand(state, command);
      proof.actions.push({ minute: state.minute, command });
    },
    proof: () => structuredClone(proof),
  };
}

export function newTrainingSession() {
  return trainingSession(initialTraining(), { version: 1, minute: 0, actions: [] });
}

export function openTrainingCampaign(): CampaignAccess {
  const { state, proof } = savedTraining();
  const session = trainingSession(state, proof);
  let lastRead = Date.now();
  const persist = () => localStorage.setItem(storageKey, JSON.stringify(proof));
  return {
    mode: 'training',
    guidance: trainingSummary,
    async read() {
      const now = Date.now();
      const before = state.minute;
      session.advance(Math.min(7, Math.floor((now - lastRead) / minuteMs)));
      if (state.minute !== before) persist();
      lastRead = now;
      return session.view();
    },
    async send(command) {
      session.send(command);
      persist();
      lastRead = Date.now();
      return session.view();
    },
  };
}
