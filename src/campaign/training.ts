import { getEnergyStats } from '../core/economy';
import { createInitialFactoryState } from '../core/initial-world';
import type { FactoryCommand } from '../core/types';
import { firstLineStep } from '../core/tutorial';
import type { CampaignAccess } from './access';
import { advanceCampaign, applyCampaignCommand, campaignView, createCampaign, joinCampaign, warehouse } from './engine';
import { cargoSize, factoryId, hubId, type CampaignCommand, type CampaignState, type CampaignView, type Player } from './model';
import { reserveCargo } from './reservations';
import { trainingQuantity, workshopStep, type LessonInput, type WorkshopStep } from './workshop-lesson';

const storageKey = 'room-factory-training-v1';
const trainingEpoch = 1000;
const minuteMs = 600;
const limit = 180;
const actionLimit = 64;
const compactAt = 40; // Reserve space for dispatch and the 8 KiB join request.
export const learnerId = 'training-operator';
export const trainingOrderId = 'УЧ-1';
export { trainingQuantity };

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
    if (state.drones.some(drone => drone.route?.contract === trainingOrderId)) throw new Error('Партия УЧ-1 уже в пути.');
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

function replay(input: unknown, parse: (raw: unknown) => CampaignCommand, stopAtOrder = false): { state: CampaignState; proof: TrainingProof } {
  const data = input as Partial<TrainingProof> | null;
  if (data?.version !== 1 || !Array.isArray(data.actions) || data.actions.length > actionLimit) throw new Error('Нет записи обучения.');
  const proof: TrainingProof = { version: 1, minute: validateMinute(data.minute), actions: [] };
  const state = initialTraining();
  for (const raw of data.actions) {
    const minute = validateMinute(raw?.minute);
    if (minute < state.minute || minute > proof.minute) throw new Error('Нарушена последовательность действий обучения.');
    advanceTraining(state, minute);
    if (stopAtOrder && order(state)) return { state, proof };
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

export function trainingProgress(): 'new' | 'started' | 'complete' {
  const { state, proof } = savedTraining();
  if (completed(state, learner(state))) return 'complete';
  return proof.actions.length ? 'started' : 'new';
}

export function completedTrainingProof(): TrainingProof | undefined {
  const { state, proof } = savedTraining();
  if (!completed(state, learner(state))) return undefined;
  return proof.actions.length >= compactAt ? compactTraining(state, proof).proof : proof;
}

async function withTrainingLock<T>(action: () => T): Promise<T> {
  const locks = globalThis.navigator?.locks;
  return locks ? locks.request(storageKey, async () => action()) : action();
}

// This marker only prevents automatic resubmission on shared devices.
// It cannot grant access. Only the authenticated server response can do that.
export function unsubmittedLesson(): TrainingProof | undefined {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw || JSON.parse(raw)?.submitted) return;
    return completedTrainingProof();
  } catch { return; }
}

export function markLessonSubmitted(proof: TrainingProof): Promise<void> {
  return withTrainingLock(() => {
    const raw = localStorage.getItem(storageKey);
    if (raw && JSON.stringify(unsubmittedLesson()) === JSON.stringify(proof)) {
      localStorage.setItem(storageKey, JSON.stringify({ ...JSON.parse(raw), submitted: true }));
    }
  });
}

export function resetTraining(): Promise<void> {
  return withTrainingLock(() => localStorage.removeItem(storageKey));
}

export function trainingSummary(view: CampaignView, input?: LessonInput): WorkshopStep & { completed: boolean; plates: number } {
  const player = view.player;
  const plates = Math.min(trainingQuantity, player.produced.plate ?? 0);
  if (completed(view, player)) return { plates, target: 'lesson-map', title: 'Обучение пройдено', text: 'Хаб принял две пластины. Обучение пройдено, можно вступать в кампанию.', completed: true };
  if (order(view)) {
    const travelling = view.drones.some(drone => drone.route?.contract === trainingOrderId);
    return { plates, target: 'lesson-map', title: '07 / Доставка', text: travelling ? 'Борт забирает партию и доставляет её в хаб. Дождитесь приёмки.'
      : 'Две пластины в резерве УЧ-1. Откройте «Карту» и отправьте их в сборочный хаб.', completed: false };
  }
  return { ...workshopStep(player.factory, player.ports, plates, input), plates, completed: false };
}

// Preserve production in progress when edits simply return to an earlier
// configuration in the same minute. Replay with contiguous edit revisions.
function withoutLoops(proof: TrainingProof): TrainingProof | undefined {
  const state = initialTraining();
  const player = learner(state);
  const actions: TrainingAction[] = [];
  const seen = new Map<string, number>();
  const signature = () => JSON.stringify([player.factory, player.ports]);
  for (const action of proof.actions) {
    if (action.minute !== state.minute || action.command.type === 'route') seen.clear();
    advanceTraining(state, action.minute);
    if (!seen.size) seen.set(signature(), actions.length);
    applyTrainingCommand(state, action.command);
    if (action.command.type === 'route') {
      actions.push(action);
      seen.clear();
      continue;
    }
    const key = signature();
    const previous = seen.get(key);
    if (previous === undefined) {
      actions.push(action);
      seen.set(key, actions.length);
    } else {
      actions.length = previous;
      for (const [k, index] of seen) if (index > previous) seen.delete(k);
    }
  }
  if (actions.length >= compactAt - 1) return;
  let revision = 0;
  return { ...proof, actions: actions.map(({ minute, command }) => ({ minute,
    command: command.type === 'edit' ? { ...command, revision: revision++ } : command })) };
}

// Keep the wire format and the server's 64-command bound. A fresh exercise can
// rebuild any legal layout using at most 12 placements, 12 switches and 12 ports.
// No stock, timers, rewards or client-supplied completion flags are imported.
function compactTraining(state: CampaignState, proof: TrainingProof) {
  const shorter = withoutLoops(proof);
  if (shorter) return replay(shorter, localCommand);
  const staged = order(state);
  const player = learner(staged ? replay(proof, localCommand, true).state : state);
  const rebuilt = initialTraining();
  const current = learner(rebuilt);
  const actions: TrainingAction[] = [];
  function record(command: CampaignCommand) {
    applyTrainingCommand(rebuilt, command);
    actions.push({ minute: rebuilt.minute, command });
  }
  const edit = (command: FactoryCommand) => record({ type: 'edit', revision: current.revision, command });
  for (const b of player.factory.buildings) {
    edit({ type: 'place', buildingType: b.type, x: b.x, z: b.z, rotation: b.rotation,
      resource: b.resource, recipe: b.recipe, conveyorRouting: b.conveyorRouting });
    const id = current.factory.buildings.at(-1)!.id;
    if (!b.enabled) edit({ type: 'toggle', id, enabled: false });
    if (player.ports.includes(b.id)) record({ type: 'port', building: id, enabled: true });
  }
  advanceTraining(rebuilt, staged ? limit : state.minute);
  const route = proof.actions.find(a => a.command.type === 'route');
  if (route) {
    record(route.command);
    advanceTraining(rebuilt, rebuilt.minute + state.minute - route.minute);
  }
  return { state: rebuilt, proof: { version: 1 as const, minute: rebuilt.minute, actions } };
}

function trainingSession(state: CampaignState, proof: TrainingProof) {
  let sequence = proof.actions.length + state.minute;
  // Old saves may already be at the cap, including one command short of dispatch.
  if (proof.actions.length >= compactAt && !completed(state, learner(state))) {
    ({ state, proof } = compactTraining(state, proof));
  }
  return {
    view(): CampaignView {
      return { ...structuredClone(campaignView(state, learner(state), minuteMs)),
        startedAt: Date.now() - state.minute * minuteMs, sequence };
    },
    advance(minutes: number): boolean {
      const before = state.minute;
      advanceTraining(state, Math.min(limit, state.minute + minutes));
      proof.minute = state.minute;
      sequence += state.minute - before;
      return before !== state.minute;
    },
    send(command: CampaignCommand): void {
      applyTrainingCommand(state, command);
      proof.actions.push({ minute: state.minute, command });
      sequence++;
      if (proof.actions.length >= compactAt) ({ state, proof } = compactTraining(state, proof));
    },
    proof: () => structuredClone(proof),
  };
}

export function newTrainingSession() {
  return trainingSession(initialTraining(), { version: 1, minute: 0, actions: [] });
}

export function openTrainingCampaign(): CampaignAccess {
  let lastRead = Date.now();
  let raw: string | null | undefined;
  let session: ReturnType<typeof trainingSession>;
  let sequence = 0;

  // Serialize tabs and reload an external change before ticking. Never apply
  // a command against a layout or reservation the operator has not yet seen.
  function transact(previous?: CampaignView, command?: CampaignCommand): CampaignView {
    const latest = localStorage.getItem(storageKey);
    const now = Date.now();
    if (latest !== raw) {
      if (command && raw !== undefined) throw new Error('Урок изменился в другой вкладке. Проверьте текущий шаг.');
      const saved = savedTraining();
      session = trainingSession(saved.state, saved.proof);
      raw = latest;
      sequence++;
      lastRead = now;
    }
    const elapsed = Math.max(0, Math.floor((now - lastRead) / minuteMs));
    if (command) session.send(command);
    if (command || session.advance(Math.min(7, elapsed))) {
      const next = JSON.stringify(session.proof());
      try {
        localStorage.setItem(storageKey, next);
      } catch {
        raw = undefined;
        throw new Error('Не удалось сохранить урок на устройстве.');
      }
      raw = next;
      sequence++;
    }
    lastRead = command ? now : lastRead + elapsed * minuteMs;
    if (previous?.sequence === sequence) return previous;
    return { ...session.view(), sequence };
  }
  return {
    mode: 'training',
    guidance: trainingSummary,
    read: previous => withTrainingLock(() => transact(previous)),
    send: command => withTrainingLock(() => transact(undefined, command)),
  };
}
