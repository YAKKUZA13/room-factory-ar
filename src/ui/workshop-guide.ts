import type { LessonInput, WorkshopStep } from '../campaign/workshop-lesson';
import { trainingQuantity } from '../campaign/workshop-lesson';
import { isDirection, isInsideGrid } from '../core/grid';
import type { FactoryState, GridPoint } from '../core/types';
import type { Screens } from './screens';

const draftKey = 'room-factory-lesson-tools';
const layout = (state: Readonly<FactoryState>) =>
  state.buildings.map(b => [b.id, b.type, b.x, b.z, b.rotation, b.enabled]).join('|');

// Only transient controls live here. The replay always supplies the actual factory.
export function saveLessonTools(state: Readonly<FactoryState>, input: LessonInput): void {
  try {
    sessionStorage.setItem(draftKey, JSON.stringify({ ...input, layout: layout(state) }));
  } catch { /* Tool selection is optional. */ }
}

export function readLessonTools(state: Readonly<FactoryState>): LessonInput | undefined {
  try {
    const data = JSON.parse(sessionStorage.getItem(draftKey) ?? 'null');
    sessionStorage.removeItem(draftKey);
    if (!data || data.layout !== layout(state)) return;
    const { tool, pending, selected } = data;
    if (tool.mode === 'inspect' && state.buildings.some(b => b.id === selected)) {
      return { tool: { mode: 'inspect' }, selected, pending: null };
    }
    if (!['place', 'move'].includes(tool.mode) || !isDirection(tool.rotation)
      || !['extractor', 'conveyor', 'processor', 'generator'].includes(tool.buildingType)) return;
    if (tool.mode === 'move' && !state.buildings.some(b => b.id === tool.id && b.type === tool.buildingType)) return;
    return { selected: null, tool, pending: pending && isInsideGrid(pending.x, pending.z) ? { x: pending.x, z: pending.z } : null };
  } catch { return; }
}

export class WorkshopGuide {
  private readonly show = document.createElement('button');
  private readonly collapse = document.createElement('button');
  private readonly counter = document.createElement('output');
  private current?: HTMLElement;
  private folded = false;
  private step?: WorkshopStep;
  private readonly home: HTMLElement;

  constructor(private readonly screens: Screens, private readonly focusCell: (cell: GridPoint) => void) {
    const card = screens.tutorial;
    this.home = card.parentElement!;
    const head = card.querySelector('.tutorial__head')!;
    screens.tutorialText.setAttribute('role', 'status');
    this.counter.dataset.testid = 'lesson-count';
    this.counter.tabIndex = -1;
    this.counter.title = 'Пластины для учебного заказа';
    this.show.textContent = 'Показать где';
    this.show.onclick = () => this.locate();
    this.collapse.onclick = () => {
      this.folded = !this.folded;
      this.toggle();
    };
    head.append(this.counter, this.collapse);
    card.append(this.show);
    this.toggle();
  }

  private toggle(): void {
    this.collapse.setAttribute('aria-expanded', String(!this.folded));
    this.collapse.textContent = this.folded ? 'Развернуть' : 'Свернуть';
    this.screens.tutorialText.hidden = this.show.hidden = this.folded;
  }

  update(step: WorkshopStep & { plates: number }, selected: boolean): void {
    this.step = step;
    const { tutorial, tutorialText } = this.screens;
    const inspector = document.querySelector<HTMLElement>('#inspector-root .inspector')!;
    const container = selected ? inspector : this.home;
    if (tutorial.parentElement !== container) {
      if (selected) inspector.querySelector('.inspector__head')!.after(tutorial);
      else this.home.prepend(tutorial);
      inspector.parentElement!.scrollTop = 0;
    }
    if (tutorial.hidden || tutorialText.textContent !== step.text || tutorial.getAttribute('aria-label') !== step.title) {
      this.screens.setWorkshopObjective(step.title, step.text);
    }
    const count = `${step.plates} / ${trainingQuantity}`;
    if (this.counter.value !== count) this.counter.value = count;
    this.counter.setAttribute('aria-label', `Пластины на складе ${count}`);
    const target = typeof step.target === 'string' ? step.target : 'scene';
    tutorial.dataset.target = target;
    const node = target === 'scene' ? document.querySelector<HTMLElement>('#scene-canvas')
      : document.querySelector<HTMLElement>(`[data-testid="${target}"]`);
    if (node !== this.current) {
      this.current?.classList.remove('lesson-target');
      this.current = node ?? undefined;
      if (target !== 'scene') node?.classList.add('lesson-target');
    }
  }

  get cell(): GridPoint | undefined {
    return typeof this.step?.target === 'object' ? this.step.target : undefined;
  }

  private locate(): void {
    if (this.cell) this.focusCell(this.cell);
    this.current?.focus({ preventScroll: true });
    this.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
}
