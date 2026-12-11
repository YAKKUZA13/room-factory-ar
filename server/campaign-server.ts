import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isIP } from 'node:net';
import { dirname, resolve } from 'node:path';
import type { Plugin } from 'vite';
import { applyCampaignCommand, advanceCampaign, CampaignError, campaignView, createCampaign, joinCampaign } from '../src/campaign/engine';
import { startMaterials } from '../src/campaign/world';
import { prepareWorld } from '../src/campaign/world-model';
import { ensureContinentDeposits } from '../src/campaign/content';
import { assignExistingPlots, ensureParkDepots } from '../src/campaign/factory-sites';
import { applyGovernedCampaignCommand, GovernanceError } from '../src/campaign/governance';
import { FACTIONS, ROLES, CAMPAIGN_MINUTES, type CampaignState, type CampaignView, type Player } from '../src/campaign/model';
import { campaignCursorHeader, campaignSyncHeader, diffCampaignView, type CampaignSync } from '../src/campaign/sync';
import { checkPassword, makeAccount, newSession, normalizeLogin, validPassword, type CampaignAccount, type CampaignSession } from './campaign-accounts';
import { parseCampaignCommand, record } from './campaign-validation';
import { verifyTrainingProof } from '../src/campaign/training';
import { campaignSetupRequired, newPasswordMinimum, passwordMaximum } from '../src/campaign/auth';

interface Save {
  campaign: CampaignState;
  minuteMs: number;
  keys: Record<string, string>;
  accounts?: CampaignAccount[];
  sessions?: Record<string, CampaignSession>;
}

class HttpError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) { super(message); }
}

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const attemptWindow = 15 * 60 * 1000;

export function respond(res: ServerResponse, status: number, data: unknown, cursor?: string): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
    ...(cursor ? { [campaignCursorHeader]: cursor } : {}) });
  res.end(JSON.stringify(data));
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') {
    throw new HttpError(415, 'Ожидается JSON.');
  }
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += Buffer.byteLength(chunk);
    if (size > 8192) throw new HttpError(413, 'Команда слишком большая.');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'Не удалось прочитать команду.');
  }
}

export function openCampaign(file: string, minuteMs: number, trustLoopbackProxy = false) {
  function requestAddress(req: IncomingMessage): string {
    const peer = req.socket.remoteAddress;
    const real = req.headers['x-real-ip'];
    if (trustLoopbackProxy && peer === '127.0.0.1' && typeof real === 'string' && isIP(real)) return real;
    return peer ?? 'unknown';
  }
  let saved: Save = existsSync(file)
    ? JSON.parse(readFileSync(file, 'utf8')) as Save
    : { campaign: createCampaign(), minuteMs, keys: {} };
  if (saved.campaign.version !== 1 || saved.minuteMs !== minuteMs) {
    throw new Error('Файл кампании использует другую версию или длительность минуты.');
  }
  const bootId = randomBytes(12).toString('base64url');
  const snapshots = new Map<string, Map<string, CampaignView>>();
  const pendingActivity = new Map<string, number>();
  const attempts = new Map<string, { count: number; until: number }>();
  let runningPasswordJobs = 0;
  if (!saved.campaign.world) {
    prepareWorld(saved.campaign);
    startMaterials(saved.campaign);
    commit(saved);
  } else {
    ensureContinentDeposits(saved.campaign.world.sectors);
    saved.campaign.world.regionalLines ??= [];
    Reflect.deleteProperty(saved.campaign.world, 'scripts');
    Reflect.deleteProperty(saved.campaign.world, 'exports');
  }

  for (const player of saved.campaign.players) {
    player.lastActiveMinute ??= saved.campaign.minute;
    if (!player.policy) continue;
    for (const key of ['source', 'freight', 'priority']) Reflect.deleteProperty(player.policy, key);
  }
  assignExistingPlots(saved.campaign);
  ensureParkDepots(saved.campaign);

  function commit(draft: Save): void {
    draft.campaign.sequence = (saved.campaign.sequence ?? 0) + 1;
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file + '.tmp', JSON.stringify(draft), { mode: 0o600 });
    renameSync(file + '.tmp', file);
    saved = draft;
    pendingActivity.clear();
  }

  function makeDraft(): Save {
    const draft = structuredClone(saved);
    for (const player of draft.campaign.players) {
      const activeMinute = pendingActivity.get(player.id);
      if (activeMinute !== undefined) player.lastActiveMinute = Math.max(player.lastActiveMinute ?? 0, activeMinute);
    }
    return draft;
  }

  function currentMinute(now: number): number {
    const { campaign } = saved;
    if (campaign.startedAt === null) return 0;
    return Math.min(campaign.world?.duration ?? CAMPAIGN_MINUTES, Math.floor((now - campaign.startedAt) / minuteMs));
  }

  function rememberActivity(id: string, now: number): void {
    const { campaign } = saved;
    if (campaign.startedAt !== null && !campaign.ended && campaign.minute >= currentMinute(now)) {
      pendingActivity.set(id, campaign.minute);
    }
  }

  function tick(now: number): void {
    const campaign = saved.campaign;
    if (campaign.startedAt === null || campaign.ended || now < campaign.startedAt + (campaign.minute + 1) * minuteMs) return;
    const draft = makeDraft();
    const batchEnd = campaign.startedAt + (campaign.minute + 240) * minuteMs;
    advanceCampaign(draft.campaign, Math.min(now, batchEnd), minuteMs);
    commit(draft);
  }

  function respondView(req: IncomingMessage, res: ServerResponse, player: Player): void {
    const since = req.headers[campaignSyncHeader];
    const cursor = `${bootId}.${saved.campaign.sequence ?? 0}`;
    if (typeof since !== 'string') {
      respond(res, 200, campaignView(saved.campaign, player, minuteMs));
      return;
    }
    const history = snapshots.get(player.id) ?? new Map<string, CampaignView>();
    snapshots.set(player.id, history);
    const previous = history.get(since);
    const current = history.get(cursor) ?? campaignView(saved.campaign, player, minuteMs);
    history.set(cursor, current);
    if (history.size > 4) history.delete(history.keys().next().value!);

    if (req.method === 'POST') {
      respond(res, 200, current, cursor);
      return;
    }
    const snapshot: CampaignSync = { kind: 'snapshot', cursor, view: current };
    if (previous) {
      const delta: CampaignSync = { kind: 'delta', cursor, from: since, changes: diffCampaignView(previous, current) };
      if (previous === current || Buffer.byteLength(JSON.stringify(delta)) < Buffer.byteLength(JSON.stringify(snapshot))) {
        respond(res, 200, delta);
        return;
      }
    }
    respond(res, 200, snapshot);
  }

  function playerForSession(token: string, now: number): string | undefined {
    const session = saved.sessions?.[token];
    return session ? session.expiresAt > now ? session.id : undefined : saved.keys[token];
  }

  function issueSession(draft: Save, id: string, now: number): string {
    const sessions = draft.sessions ??= {};
    for (const [token, session] of Object.entries(sessions)) {
      if (session.expiresAt <= now) delete sessions[token];
    }
    const [key, session] = newSession(id, now);
    sessions[digest(key)] = session;
    return key;
  }

  function countAttempt(key: string, now: number, limit: number): void {
    const stored = attempts.get(key);
    if (stored && stored.until > now) {
      if (stored.count >= limit) throw new HttpError(429, 'Слишком много попыток. Попробуйте позже.');
      stored.count++;
    } else {
      if (attempts.size >= 2048) {
        for (const [attempt, entry] of attempts) if (entry.until <= now) attempts.delete(attempt);
        if (attempts.size >= 2048) throw new HttpError(429, 'Слишком много попыток. Попробуйте позже.');
      }
      attempts.set(key, { count: 1, until: now + attemptWindow });
    }
  }

  function readCredentials(input: Record<string, unknown>): { login: string; password: string } {
    const login = normalizeLogin(input.login);
    if (!login || !validPassword(input.password)) {
      throw new HttpError(400, 'Проверьте логин и пароль. Логин должен содержать от 3 до 32 букв, цифр, точек, дефисов или подчёркиваний.');
    }
    return { login, password: input.password };
  }

  function readNewCredentials(input: Record<string, unknown>) {
    if (!validPassword(input.password) || input.password.length < newPasswordMinimum) {
      throw new HttpError(400, `Пароль должен содержать от ${newPasswordMinimum} до ${passwordMaximum} символов.`);
    }
    if (input.confirmPassword !== input.password) throw new HttpError(400, 'Пароли не совпадают.');
    return readCredentials(input);
  }

  async function passwordJob<T>(job: () => Promise<T>): Promise<T> {
    if (runningPasswordJobs >= 2) throw new HttpError(429, 'Сейчас слишком много запросов входа. Попробуйте через несколько секунд.');
    runningPasswordJobs++;
    try {
      return await job();
    } finally {
      runningPasswordJobs--;
    }
  }

  function requirePlayer(state: CampaignState, id: string): Player {
    const player = state.players.find(member => member.id === id);
    if (!player) throw new HttpError(409, 'Завершите обучение и выберите фракцию.', campaignSetupRequired);
    return player;
  }

  async function handle(path: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const now = Date.now();
      if (path === '/status' && req.method === 'GET') {
        respond(res, 200, { enabled: true, trainingRequired: true });
        return;
      }
      if (path === '/register' && req.method === 'POST') {
        countAttempt(`register:${requestAddress(req)}`, now, 10);
        const { login, password } = readNewCredentials(record(await readBody(req)));
        const id = randomBytes(8).toString('hex');
        if (saved.accounts?.some(account => account.login === login)) throw new HttpError(409, 'Этот логин уже занят.');
        const account = await passwordJob(() => makeAccount(id, login, password));
        const registeredAt = Date.now();
        const draft = makeDraft();
        const accounts = draft.accounts ??= [];
        if (accounts.some(existing => existing.login === login)) throw new HttpError(409, 'Этот логин уже занят.');
        const key = issueSession(draft, id, registeredAt);
        accounts.push(account);
        commit(draft);
        respond(res, 201, { key });
        return;
      }
      if (path === '/login' && req.method === 'POST') {
        const { login, password } = readCredentials(record(await readBody(req)));
        const address = requestAddress(req);
        countAttempt(`address:${address}`, now, 80);
        countAttempt(`login:${address}:${login}`, now, 10);
        const account = saved.accounts?.find(entry => entry.login === login);
        const upgrade = await passwordJob(async () => {
          if (!await checkPassword(account, password) || !account) throw new HttpError(401, 'Неверный логин или пароль.');
          return account.kdf ? undefined : makeAccount(account.id, account.login, password);
        });
        if (!account) throw new HttpError(401, 'Неверный логин или пароль.');
        const loggedAt = Date.now();
        tick(loggedAt);
        rememberActivity(account.id, loggedAt);
        const draft = makeDraft();
        const player = draft.campaign.players.find(member => member.id === account.id);
        if (upgrade) {
          const current = draft.accounts?.find(entry => entry.id === account.id && !entry.kdf);
          if (current) Object.assign(current, upgrade);
        }
        const key = issueSession(draft, account.id, loggedAt);
        commit(draft);
        attempts.delete(`login:${address}:${login}`);
        respond(res, 200, { key, view: player ? campaignView(draft.campaign, player, minuteMs) : null });
        return;
      }
      if (!(req.method === 'GET' && (path === '/state' || path === '/identity')
        || req.method === 'POST' && (path === '/join' || path === '/command' || path === '/credentials' || path === '/logout'))) {
        throw new HttpError(404, 'Запрос не найден.');
      }
      const auth = req.headers.authorization;
      const key = auth?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
      const token = key && digest(key);
      const id = token && playerForSession(token, now);
      if (!token || !id) throw new HttpError(401, 'Войдите в кампанию.');
      if (path === '/join') {
        if (!saved.accounts?.some(account => account.id === id)) throw new HttpError(401, 'Войдите в аккаунт кампании.');
        if (saved.campaign.players.some(player => player.id === id)) throw new HttpError(409, 'Вы уже участвуете в кампании.');
        countAttempt(`join:${requestAddress(req)}`, now, 20);
        countAttempt(`join-account:${id}`, now, 10);
        const input = record(await readBody(req));
        const name = typeof input.name === 'string' ? input.name.trim() : '';
        const faction = FACTIONS.find(value => value === input.faction);
        const role = ROLES.find(value => value === input.role);
        if (!name || name.length > 32 || /[\p{Cc}]/u.test(name) || !faction || !role) {
          throw new HttpError(400, 'Выберите фракцию и специализацию и введите имя до 32 символов.');
        }
        const joinedAt = Date.now();
        if (playerForSession(token, joinedAt) !== id) throw new HttpError(401, 'Войдите в кампанию.');
        if (saved.campaign.players.some(player => player.id === id)) throw new HttpError(409, 'Вы уже участвуете в кампании.');
        if (!verifyTrainingProof(input.training, parseCampaignCommand)) {
          throw new HttpError(403, 'Сначала завершите обучение кампании.');
        }
        tick(joinedAt);
        const draft = makeDraft();
        const player = joinCampaign(draft.campaign, id, name, faction, role);
        player.lastActiveMinute = draft.campaign.minute;
        commit(draft);
        respond(res, 201, campaignView(draft.campaign, player, minuteMs));
        return;
      }
      if (path === '/identity') {
        respond(res, 200, { login: saved.accounts?.find(account => account.id === id)?.login ?? null });
        return;
      }
      if (path === '/logout') {
        const draft = makeDraft();
        // A legacy key is also the only means of recovering an unclaimed account.
        if (draft.sessions?.[token]) {
          delete draft.sessions[token];
          commit(draft);
        }
        respond(res, 200, { loggedOut: true });
        return;
      }
      if (path === '/credentials') {
        if (saved.accounts?.some(account => account.id === id)) throw new HttpError(409, 'Логин для этого завода уже настроен.');
        const { login, password } = readNewCredentials(record(await readBody(req)));
        if (saved.accounts?.some(account => account.login === login)) throw new HttpError(409, 'Этот логин уже занят.');
        countAttempt(`credentials:${id}`, now, 10);
        const account = await passwordJob(() => makeAccount(id, login, password));
        const updatedAt = Date.now();
        if (playerForSession(token, updatedAt) !== id) throw new HttpError(401, 'Войдите в кампанию.');
        const draft = makeDraft();
        const accounts = draft.accounts ??= [];
        if (accounts.some(existing => existing.id === id || existing.login === login)) throw new HttpError(409, 'Логин уже занят или настроен.');
        accounts.push(account);
        for (const [legacyToken, owner] of Object.entries(draft.keys)) if (owner === id) delete draft.keys[legacyToken];
        const newKey = issueSession(draft, id, updatedAt);
        commit(draft);
        respond(res, 200, { key: newKey, login });
        return;
      }
      if (path === '/state') {
        tick(now);
        const player = requirePlayer(saved.campaign, id);
        rememberActivity(id, now);
        respondView(req, res, player);
        return;
      }
      requirePlayer(saved.campaign, id);
      const command = parseCampaignCommand(await readBody(req));
      const commandAt = Date.now();
      if (playerForSession(token, commandAt) !== id) throw new HttpError(401, 'Войдите в кампанию.');
      tick(commandAt);
      const campaign = saved.campaign;
      if (!campaign.ended && campaign.minute < currentMinute(commandAt)) {
        throw new HttpError(503, 'Сервер досчитывает пропущенное время. Повторите команду через несколько секунд.');
      }
      rememberActivity(id, commandAt);
      const draft = makeDraft();
      const player = draft.campaign.players.find(member => member.id === id);
      if (!player) throw new HttpError(401, 'Место в кампании не найдено.');
      applyGovernedCampaignCommand(draft.campaign, player, command, commandAt, applyCampaignCommand, CampaignError);
      commit(draft);
      respondView(req, res, draft.campaign.players.find(member => member.id === id)!);
    } catch (error) {
      if (error instanceof CampaignError || error instanceof GovernanceError || error instanceof HttpError) {
        respond(res, error instanceof HttpError ? error.status : 400, { error: error.message, code: error instanceof HttpError ? error.code : undefined });
      } else {
        console.error('[campaign]', error);
        respond(res, 500, { error: 'Ошибка сервера кампании.' });
      }
    }
  }

  return { tick, handle };
}

export function startCampaignClock(campaign: ReturnType<typeof openCampaign>, minuteMs: number): () => void {
  const interval = setInterval(() => {
    try {
      campaign.tick(Date.now());
    } catch (error) {
      console.error('[campaign]', error);
    }
  }, Math.min(minuteMs, 1000));
  interval.unref();
  return () => clearInterval(interval);
}

export function campaignServer(base: string): Plugin {
  return {
    name: 'room-factory-campaign',
    configureServer(server) { setup(server.middlewares, server.httpServer); },
    configurePreviewServer(server) { setup(server.middlewares, server.httpServer); },
  };

  function setup(
    middlewares: import('vite').Connect.Server,
    httpServer: import('node:events').EventEmitter | null,
  ): void {
    const prefix = base + 'api/campaign';
    const file = process.env.ROOM_FACTORY_CAMPAIGN_FILE?.trim();
    const minuteMs = Number(process.env.ROOM_FACTORY_MINUTE_MS ?? 60_000);
    if (!Number.isSafeInteger(minuteMs) || minuteMs < 250 || minuteMs > 60_000) {
      throw new Error('ROOM_FACTORY_MINUTE_MS допускает 250–60000 мс.');
    }
    const campaign = file ? openCampaign(resolve(file), minuteMs) : null;
    middlewares.use(prefix, (req, res) => {
      if (!campaign) {
        respond(res, 503, { error: 'Сервер кампании выключен.' });
        return;
      }
      void campaign.handle(new URL(req.url ?? '/', 'http://localhost').pathname, req, res);
    });
    if (campaign) {
      const stop = startCampaignClock(campaign, minuteMs);
      httpServer?.once('close', stop);
    }
  }
}
