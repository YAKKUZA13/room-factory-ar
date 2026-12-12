import { getEnergyStats, placementPrice } from '../core/economy';
import { buildingAt, forwardCell, isInsideGrid, neighbor } from '../core/grid';
import { traceFirstLine } from '../core/tutorial';
import type { Building, BuildingType, Direction, EditTool, FactoryState, GridPoint } from '../core/types';

export const trainingQuantity = 2;
export interface LessonInput {
  tool: EditTool;
  selected: string | null;
  pending: GridPoint | null;
}

export interface WorkshopStep {
  title: string;
  text: string;
  target: string | GridPoint;
  direction?: Direction;
}

const names = { generator: 'Генератор', extractor: 'Добытчик', conveyor: 'Конвейер', processor: 'Станция', lift: 'Подъёмник' };
const idle: LessonInput = { tool: { mode: 'inspect' }, selected: null, pending: null };
const same = (a: GridPoint, b: GridPoint) => a.x === b.x && a.z === b.z;
const inside = ({ x, z }: GridPoint) => isInsideGrid(x, z);
const distance = (a: GridPoint, b: GridPoint) => Math.abs(a.x - b.x) + Math.abs(a.z - b.z);

/** No coordinates are mandatory. The target is a suggestion, never a build restriction. */
export function workshopStep(state: Readonly<FactoryState>, ports: readonly string[], plates: number,
  input: LessonInput = idle): WorkshopStep {
  const { tool, pending, selected } = input;
  const at = (p: GridPoint) => buildingAt(state.buildings, p.x, p.z);
  const free = (p: GridPoint) => inside(p) && !at(p);
  const line = traceFirstLine(state, 'plate', new Set(ports));
  const energy = getEnergyStats(state);
  const button = (target: string, title: string, text: string): WorkshopStep => ({ title, text, target });
  const point = (target: GridPoint, title: string, text: string, direction?: Direction): WorkshopStep =>
    ({ target: { x: target.x, z: target.z }, title, text, direction });
  const cancel = (text: string) => button('tool-cancel', 'Выйдите из размещения', text);
  const inspect = (module: Building, action: string, title: string, text: string): WorkshopStep => {
    if (tool.mode !== 'inspect') return cancel(`Нажмите «Готово», затем выберите «${names[module.type]}» на столе.`);
    if (selected === module.id) return button(action, title, text);
    if (selected) return button('inspector-close', title, `Закройте окно и выберите «${names[module.type]}» на столе.`);
    return point(module, title, `Выберите «${names[module.type]}» на столе. ${text}`);
  };
  const rotate = (module: Building, why: string, desired?: Direction) => {
    const left = desired === (module.rotation + 3) % 4;
    return inspect(module, left ? 'inspector-rotate-left' : 'inspector-rotate-right', 'Направление выхода',
      `${why} Поверните выход ${left ? 'влево' : 'вправо'} на 90°.`);
  };
  const place = (type: BuildingType, title: string, text: string, site?: GridPoint): WorkshopStep => {
    if (state.buildings.length >= 12 || !placementPrice(state, type)) {
      return button('tool-delete', 'Освободите место', 'Удалите лишний модуль. Перемещать нужные блоки можно бесплатно.');
    }
    if (tool.mode !== 'place' || tool.buildingType !== type) {
      return button(`tool-${type}`, title, `${text} Нажмите «${names[type]}».`);
    }
    if (site) return point(site, title, text, type === 'conveyor' ? tool.rotation : undefined);
    const center = type === 'generator' ? { x: 4, z: 2 } : { x: 4, z: 4 };
    const cells = Array.from({ length: state.width * state.height }, (_, n) =>
      ({ x: n % state.width, z: Math.floor(n / state.width) }));
    const cell = cells.filter(p => free(p) && (type !== 'extractor' ||
      (free(neighbor(p, tool.rotation)) && free(neighbor(neighbor(p, tool.rotation), tool.rotation)))))
      .sort((a, b) => distance(a, center) - distance(b, center))[0]!;
    return point(cell, title, type === 'generator' ? 'Нажмите на выделенную или любую свободную клетку. Провода не нужны.'
      : 'Выберите клетку. Оставьте две свободные клетки по стрелке для ленты и станции.', type === 'extractor' ? tool.rotation : undefined);
  };

  if (tool.mode === 'move' && !pending) {
    if (line && tool.buildingType === 'processor' && free(forwardCell(line.tail))) {
      return point(forwardCell(line.tail), 'Перемещение', 'Выберите клетку сразу за выходом конвейера.');
    }
    const moving = state.buildings.find(b => b.id === tool.id);
    const site = moving && ([0, 1, 2, 3] as const).map(d => neighbor(moving, d)).find(free);
    return point(site ?? { x: 4, z: 4 }, 'Перемещение', 'Выберите свободную клетку. Esc вернёт модуль на место.');
  }
  if (tool.mode === 'delete') return cancel('Выберите лишний модуль для удаления или нажмите «Готово», чтобы продолжить.');
  if (pending && (tool.mode === 'place' || tool.mode === 'move')) {
    const { buildingType: type, rotation } = tool;
    const dest = neighbor(pending, rotation);
    const blocked = !inside(dest) || at(dest)?.type === 'generator' ||
      (type === 'extractor' && at(dest)?.type === 'processor') ||
      (type === 'conveyor' && line && same(dest, line.tail));
    if ((type === 'extractor' || type === 'conveyor') && blocked) {
      return button('tool-rotate', 'Направление выхода', 'Выход заблокирован. Поверните стрелку на 90° или выберите другую клетку.');
    }
    if (line && !line.station && ((type === 'conveyor' && !line.belts) || (type === 'processor' && line.belts))
      && !same(forwardCell(line.tail), pending) && free(forwardCell(line.tail))) {
      return point(forwardCell(line.tail), 'Разрыв линии', 'Нажмите клетку у стрелки выхода, чтобы соединить модули.', type === 'conveyor' ? rotation : undefined);
    }
    const label = tool.mode === 'place' ? 'Установить' : 'Переместить';
    return button('tool-confirm', names[type], (type === 'extractor' || type === 'conveyor' ? 'Стрелка показывает выход. Поворот — ↷ или R. ' : '')
      + `Нажмите «${label}».`);
  }

  if (!energy.generators || energy.brownout) {
    const off = state.buildings.find(b => b.type === 'generator' && !b.enabled);
    if (off) return inspect(off, 'inspector-toggle', 'Нет питания', 'Нажмите «Включить», чтобы запитать линию.');
    return place('generator', '01 / Питание', energy.brownout ? 'Мощности не хватает. Добавьте генератор.' : 'Сначала поставьте генератор.');
  }
  if (!line) {
    const off = state.buildings.find(b => b.type === 'extractor');
    return off ? inspect(off, 'inspector-toggle', 'Добыча остановлена', 'Включите добытчик руды.')
      : place('extractor', '02 / Добыча', 'Нужна руда для пластин.');
  }
  if (line.station) {
    if (!ports.includes(line.station.id)) {
      return inspect(line.station, 'inspector-port', '05 / На склад', 'Включите «Отгрузку», чтобы запустить выпуск пластин.');
    }
    return button('lesson-count', '06 / Выпуск', `Линия работает. Для заказа нужны две пластины. На складе ${Math.min(plates, trainingQuantity)} из ${trainingQuantity}.`);
  }

  const { tail, next, belts } = line;
  const gap = forwardCell(tail);
  if (next && !next.enabled && (next.type === 'conveyor' || (belts && next.type === 'processor'))) {
    return inspect(next, 'inspector-toggle', 'Линия остановлена', 'Включите модуль на пути руды.');
  }
  if (next?.type === 'conveyor') {
    return rotate(next, same(forwardCell(next), tail) ? 'Лента направлена назад.' : 'Лента не принимает руду.', tail.rotation);
  }
  const adjacent = state.buildings.find(b => distance(tail, b) === 1 &&
    (belts ? b.type === 'processor' : b.type === 'conveyor'));
  if (!free(gap) || adjacent) {
    const desired = ([0, 1, 2, 3] as const).find(d => adjacent && same(neighbor(tail, d), adjacent));
    return rotate(tail, adjacent ? 'Стрелка проходит мимо модуля.' : 'Выход заблокирован.', desired);
  }
  if (!belts) return place('conveyor', '03 / Конвейер', 'Поставьте ленту сразу за стрелкой добытчика.', gap);
  const station = state.buildings.find(b => b.type === 'processor');
  if (station) {
    if (same(neighbor(gap, tail.rotation), station)) return place('conveyor', 'Разрыв линии', 'Заполните промежуток лентой.', gap);
    return inspect(station, 'inspector-move', 'Разрыв линии', 'Переместите станцию к выходу конвейера.');
  }
  return place('processor', '04 / Станция', 'Поставьте станцию у выхода ленты. Рецепт «Пластина» уже выбран.', gap);
}
