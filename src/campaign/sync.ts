import type { CampaignView } from './model';

export const campaignSyncHeader = 'x-campaign-sync';
export const campaignCursorHeader = 'x-campaign-cursor';

type PathSegment = string | number;
export type CampaignChange = { path: PathSegment[]; value: unknown } | { path: PathSegment[] };

export type CampaignSync =
  | { kind: 'snapshot'; cursor: string; view: CampaignView }
  | { kind: 'delta'; cursor: string; from: string; changes: CampaignChange[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function diffCampaignView(previous: CampaignView, current: CampaignView): CampaignChange[] {
  const changes: CampaignChange[] = [];

  function visit(before: unknown, after: unknown, path: PathSegment[]): void {
    if (before === after) return;
    if (Array.isArray(before) && Array.isArray(after) && before.length === after.length) {
      for (let index = 0; index < after.length; index++) visit(before[index], after[index], [...path, index]);
    } else if (isRecord(before) && isRecord(after)) {
      for (const key of Object.keys(before)) {
        if (before[key] !== undefined && (!Object.hasOwn(after, key) || after[key] === undefined)) changes.push({ path: [...path, key] });
      }
      for (const key of Object.keys(after)) {
        if (after[key] !== undefined) visit(Object.hasOwn(before, key) ? before[key] : undefined, after[key], [...path, key]);
      }
    } else {
      changes.push({ path, value: after });
    }
  }

  visit(previous, current, []);
  return changes;
}

export function applyCampaignDelta(previous: CampaignView, changes: readonly CampaignChange[]): CampaignView {
  if (!changes.length) return previous;
  const result = structuredClone(previous);

  function at(value: unknown, segment: PathSegment): unknown {
    if (Array.isArray(value) && typeof segment === 'number' && Object.hasOwn(value, segment)) return value[segment];
    if (isRecord(value) && typeof segment === 'string' && Object.hasOwn(value, segment)) return value[segment];
    throw new Error('Ветка обновления состояния не найдена.');
  }

  for (const change of changes) {
    const key = change.path.at(-1);
    const parent = change.path.slice(0, -1).reduce<unknown>(at, result);
    if (Array.isArray(parent) && typeof key === 'number' && Object.hasOwn(parent, key) && 'value' in change) {
      parent[key] = change.value;
    } else if (isRecord(parent) && typeof key === 'string') {
      if ('value' in change) Object.defineProperty(parent, key, { value: change.value, enumerable: true, configurable: true, writable: true });
      else delete parent[key];
    } else {
      throw new Error('Некорректное обновление состояния.');
    }
  }
  return result;
}
