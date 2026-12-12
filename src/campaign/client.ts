import type { CampaignLobby } from './lobby';
import type { TrainingProof } from './training';
import type { LessonInput } from './workshop-lesson';
import { APP_BASE } from '../config';
import { domainError, err, ok, type FactoryCommand } from '../core/types';
import { FactoryEngine } from '../core/simulation';
import { factoryId, type CampaignCommand, type CampaignView } from './model';
import { factoryFlow, type Flow } from './factory-flow';
import { starterObjective } from './factory';
import { applyCampaignDelta, campaignCursorHeader, campaignSyncHeader, type CampaignSync } from './sync';
import type { CampaignAccess, CampaignMode } from './access';
import { campaignApiPath, httpsOrigin } from './endpoint';

const externalApi = (import.meta.env.VITE_CAMPAIGN_API_ORIGIN as string | undefined)?.trim();
export const campaignUsesRemoteApi = Boolean(externalApi);
const apiBase = externalApi ? httpsOrigin(externalApi) + campaignApiPath : APP_BASE + campaignApiPath.slice(1);
const keyName = externalApi ? `room-factory-campaign-key:${apiBase}` : 'room-factory-campaign-key';
let temporaryKey = '';

export class CampaignRequestError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) { super(message); }
}

export function campaignKey(): string {
  try {
    return sessionStorage.getItem(keyName) ?? (externalApi ? undefined : localStorage.getItem(keyName)) ?? temporaryKey;
  } catch {
    return temporaryKey;
  }
}

export function saveCampaignKey(key: string): void {
  temporaryKey = key;
  try {
    sessionStorage.setItem(keyName, key);
    if (externalApi) return;
    if (key) localStorage.setItem(keyName, key);
    else localStorage.removeItem(keyName);
  } catch {
    // The active page still holds the key when browser storage is disabled.
  }
}

async function request<T>(path: string, method = 'GET', body?: unknown, key = campaignKey(), cursor?: string): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (key) headers.Authorization = `Bearer ${key}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cursor !== undefined) headers[campaignSyncHeader] = cursor;
  const response = await fetch(apiBase + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'omit', redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.headers.get('content-type')?.includes('application/json')) {
    throw new CampaignRequestError(response.status, 'Для кампании нужен запущенный сервер Room Factory.');
  }
  const data = await response.json();
  if (!response.ok) throw new CampaignRequestError(response.status, data.error ?? 'Не удалось выполнить запрос.', data.code);
  const savedCursor = response.headers.get(campaignCursorHeader);
  if (savedCursor && data?.player) cursors.set(data, savedCursor);
  return data as T;
}

const cursors = new WeakMap<CampaignView, string>();

async function syncCampaign(previous?: CampaignView, key?: string): Promise<CampaignView> {
  const cursor = previous ? cursors.get(previous) : undefined;
  const read = (since: string) => request<CampaignView | CampaignSync>('state', 'GET', undefined, key, since);
  const response = await read(cursor ?? 'full');
  if (!('kind' in response)) return response;
  if (response.kind === 'snapshot') {
    cursors.set(response.view, response.cursor);
    return response.view;
  }
  if (previous && response.from === cursor) {
    try {
      const view = applyCampaignDelta(previous, response.changes);
      cursors.set(view, response.cursor);
      return view;
    } catch {
      // Fetch a fresh baseline when this cursor cannot be applied locally.
    }
  }
  const snapshot = await read('full');
  if (!('kind' in snapshot)) return snapshot;
  if (snapshot.kind !== 'snapshot') throw new CampaignRequestError(502, 'Сервер не вернул полное состояние кампании.');
  cursors.set(snapshot.view, snapshot.cursor);
  return snapshot.view;
}

export const getCampaign = (key?: string) => syncCampaign(undefined, key);
export const refreshCampaign = (previous: CampaignView) => syncCampaign(previous);
export const readLobby = () => request<CampaignLobby>('lobby');
export const campaignStatus = () => request<{ enabled: boolean }>('status', 'GET', undefined, '');
export const register = (input: { login: string; password: string; confirmPassword: string }) =>
  request<{ key: string }>('register', 'POST', input, '');
export const trainingCredit = (proof?: TrainingProof) => proof
  ? request<{ completed: boolean }>('training', 'POST', { training: proof })
  : request<{ completed: boolean }>('training');
export const join = (input: unknown) => request<CampaignView>('join', 'POST', input);
export const login = (input: { login: string; password: string }) => request<{ key: string; view: CampaignView | null }>('login', 'POST', input, '');
export const campaignIdentity = () => request<{ login: string | null }>('identity');
export const setCampaignCredentials = (input: { login: string; password: string; confirmPassword: string }) =>
  request<{ key: string; login: string }>('credentials', 'POST', input);
export const logoutCampaign = () => request<{ loggedOut: boolean }>('logout', 'POST');
export class UnconfirmedCommand extends Error {
  constructor(readonly id:string) {
    super('Ответ на команду потерян. Сверяем состояние. Не отправляйте команду повторно.');
  }
}

export async function sendCommand(command: CampaignCommand, previous?: CampaignView): Promise<CampaignView> {
  const view = previous ?? await getCampaign();
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), n=>n.toString(16).padStart(2,'0')).join('');
  const intent = {id, player:view.player.id, faction:view.player.faction, serial:(view.player.commandReceipt?.serial ?? 0)+1, season:view.world?.season ?? 0};
  try {
    return await request<CampaignView>('command', 'POST', {...command,intent}, undefined, 'full');
  } catch (error) {
    if (error instanceof CampaignRequestError && (error.status < 500 || error.code === 'refresh-required')) throw error;
    // Read only. An ambiguous timeout is never a reason to repeat a mutation.
    throw new UnconfirmedCommand(id);
  }
}
export const multiplayerCampaign: CampaignAccess = {
  mode: 'multiplayer',
  read: previous => previous ? refreshCampaign(previous) : getCampaign(),
  send: sendCommand,
};

export function isStaleCampaignView(previous: CampaignView, current: CampaignView): boolean {
  const before = cursors.get(previous);
  const after = cursors.get(current);
  if (before && after && before.split('.')[0] !== after.split('.')[0]) return false;
  const season = current.world?.season ?? 0;
  const previousSeason = previous.world?.season ?? 0;
  return (current.sequence ?? 0) < (previous.sequence ?? 0) || season < previousSeason || (season === previousSeason
    && (current.player.revision < previous.player.revision || current.minute < previous.minute));
}

export function campaignUrl(mode: 'map' | 'factory' | 'workshop', campaign: CampaignMode = 'multiplayer'): string {
  const url = new URL(APP_BASE, location.origin);
  const route = mode === 'workshop' || campaign === 'multiplayer' ? mode : mode === 'map' ? campaign : `${campaign}-factory`;
  url.searchParams.set('campaign', route);
  return url.href;
}

export class CampaignFactoryEngine extends FactoryEngine {
  private view: CampaignView;
  private sending = false;
  private reading = false;
  private needsRefresh = false;
  private generation = 0;
  private batchTimer = 0;
  onSync?: (text:string)=>void;
  get syncMessage() {
    if (this.needsRefresh) return 'Данные устарели · последний тик '+this.minute+'. Восстанавливаем связь…';
    return this.view.catchUpTo ? 'Досчёт · '+this.minute+' из '+this.view.catchUpTo+' мин' : '';
  }
  private stopped = false;
  private readonly timer: number;

  constructor(view: CampaignView, private readonly access: CampaignAccess = multiplayerCampaign) {
    super(view.player.factory);
    this.view = view;
    this.timer = window.setInterval(() => { void this.refresh(); }, access.mode === 'training' ? view.minuteMs : 2500);
  }

  get policy() { return this.view.player.policy; }
  get role() { return this.view.player.role; }
  get starter() { return starterObjective(this.view.player); }
  get ports() { return this.view.player.ports; }
  get research() { return this.view.world?.technologies[this.view.player.faction] ?? []; }
  private flow?: Flow | null;
  get supply() {
    if (this.flow === undefined) this.flow = factoryFlow(this.view) ?? null;
    return this.flow;
  }
  get warehouse() { return this.view.warehouses.find(store => store.id === factoryId(this.view.player.id)); }
  get started() { return this.view.startedAt !== null; }
  get ended() { return this.view.ended; }
  get minute() { return this.view.minute; }
  get pending() { return this.sending; }
  guidance(input: LessonInput) { return this.access.guidance?.(this.view, input); }

  override step(): void {
    // The campaign adapter advances production independently of rendering.
  }

  override dispatch(): ReturnType<FactoryEngine['dispatch']> {
    return err(domainError('invalid-command', 'Команда кампании требует подтверждения сервера.'));
  }

  dispatchConfirmed(command: FactoryCommand): Promise<ReturnType<FactoryEngine['dispatch']>> {
    return this.dispatchCampaign({ type: 'edit', revision: this.view.player.revision, command });
  }

  async dispatchCampaign(command: CampaignCommand): Promise<ReturnType<FactoryEngine['dispatch']>> {
    if (this.view.ended) return err(domainError('invalid-command', 'Кампания завершена.'));
    if (this.needsRefresh || this.view.catchUpTo) return err(domainError('invalid-command', 'Дождитесь подтверждения актуального состояния.'));
    if (this.sending) return err(domainError('invalid-command', 'Предыдущая команда ещё выполняется.'));
    this.generation++;
    this.sending = true;
    try {
      this.accept(await this.access.send(command, this.view));
      return ok(undefined);
    } catch (error) {
      if (error instanceof UnconfirmedCommand || error instanceof CampaignRequestError && error.code === 'refresh-required')
        this.needsRefresh = true;
      return err(domainError('invalid-command', error instanceof Error ? error.message : 'Ошибка команды.'));
    } finally {
      this.sending = false;
      void this.refresh();
    }
  }

  dispose(): void {
    this.stopped = true;
    window.clearInterval(this.timer);
    window.clearTimeout(this.batchTimer);
  }

  private accept(view: CampaignView): void {
    // A compacted training replay renumbers edits. Its local sequence stays monotonic.
    if (this.stopped || (this.access.mode === 'training'
      ? (view.sequence ?? 0) < (this.view.sequence ?? 0) : isStaleCampaignView(this.view, view))) return;
    this.needsRefresh = false;
    const updated = JSON.stringify(view.player.factory) !== JSON.stringify(this.view.player.factory)
      || JSON.stringify(view.player.policy) !== JSON.stringify(this.view.player.policy)
      || JSON.stringify(view.player.ports) !== JSON.stringify(this.view.player.ports)
      || view.sequence !== this.view.sequence;
    this.view = view;
    this.flow = undefined;
    if (this.view.catchUpTo) this.batchTimer=window.setTimeout(()=>void this.refresh(),100);
    this.onSync?.(this.syncMessage);
    if (updated) this.replaceState(view.player.factory);
  }

  private async refresh(): Promise<void> {
    if (this.stopped || this.sending || this.reading || document.hidden) return;
    this.reading = true;
    const epoch = this.generation;
    try {
      const view = await this.access.read(this.view);
      if (!this.sending && epoch===this.generation) this.accept(view);
    } catch {
      if (!this.stopped && !this.sending && epoch===this.generation && this.access.mode!=='training') {
        this.needsRefresh = true;
        this.onSync?.(this.syncMessage);
      }
    } finally {
      this.reading = false;
    }
  }
}
