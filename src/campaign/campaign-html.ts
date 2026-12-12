import { ITEM_LABELS } from '../core/recipes';
import { MATERIALS } from './content';
import type { Inventory } from './model';

export const safe = (value: string | number): string =>
  String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
export const option = (id: string, label: string): string => `<option value="${safe(id)}">${safe(label)}</option>`;
export const materialList = (inventory: Inventory): string => MATERIALS
  .filter(good => (inventory[good] ?? 0) > 0).map(good => `${ITEM_LABELS[good]} × ${inventory[good]}`).join(' · ') || 'Пусто';
