import { BUILDING_SPECS, BUILDING_TYPES, MAX_LEVELS } from '../core/constants';
import { RECIPES } from '../core/recipes';
import { LESSON_RECIPE, LESSON_RESOURCE, CAMPAIGN_RECIPE_OPTIONS, CAMPAIGN_RESOURCE_OPTIONS, formatRecipeInputs, RECIPE_OPTIONS, RESOURCE_OPTIONS } from './recipe-options';
import type { BuildingType, Direction, EditTool, FactoryState, RawResource, RecipeId } from '../core/types';
import { moduleIcon } from './icons';

export type { EditTool } from '../core/types';
export interface ToolbarCallbacks {
  onSelect(type: BuildingType): void;
  onDeleteMode(): void;
  onCancel(): void;
  onRotate(clockwise: boolean): void;
  onConfirm(): void;
  onLevel(level: number): void;
  onOverview(): void;
}
export class Toolbar {
  private enabled = true;
  private training = false;
  private level = 0;
  private readonly buttons = new Map<BuildingType, HTMLButtonElement>();
  private readonly options: HTMLElement;
  private readonly resource: HTMLSelectElement;
  private readonly recipe: HTMLSelectElement;
  private readonly recipePreview: HTMLOutputElement;
  private readonly liftDirection: HTMLSelectElement;
  private readonly confirm: HTMLButtonElement;
  private readonly rotation: HTMLElement;
  private readonly floors: HTMLElement;
  private readonly resizeObserver: ResizeObserver;
  constructor(private readonly root: HTMLElement, callbacks: ToolbarCallbacks) {
    root.innerHTML = `<div class="module-heading"><span>Модули</span><span>Выберите → разместите</span></div><div class="toolbar" role="toolbar" aria-label="Модули завода"></div>
      <div class="tool-options" hidden>
        <label data-option="extractor">Добывать<select data-testid="placement-resource">${RESOURCE_OPTIONS}</select></label>
        <label data-option="processor">Рецепт<select data-testid="placement-recipe" aria-describedby="placement-recipe-inputs">${RECIPE_OPTIONS}</select></label>
        <output id="placement-recipe-inputs" class="recipe-note" hidden></output>
        <label data-option="lift">Направление<select data-testid="placement-lift-direction"><option value="up">На этаж выше ↑</option><option value="down">На этаж ниже ↓</option></select></label>
      </div>
      <div class="toolbar-utils"><button class="util-btn" data-testid="tool-rotate-left" aria-label="Повернуть влево на 90 градусов">↶</button><button class="util-btn rotation-readout" data-testid="tool-rotate" aria-label="Повернуть вправо на 90 градусов"><span>Поворот</span><strong>0°</strong> ↷</button><button class="util-btn util-btn--danger" data-testid="tool-delete">Удалить</button><button class="util-btn" data-testid="tool-cancel">Отмена</button><button class="util-btn util-btn--confirm" data-testid="tool-confirm" hidden>Установить</button></div>`;
    const labels: Record<BuildingType, string> = {generator:'Генератор',extractor:'Добытчик',conveyor:'Конвейер',processor:'Станция',lift:'Подъёмник'};
    for (const type of BUILDING_TYPES) {
      const button = document.createElement('button');
      button.className = 'tool'; button.dataset.testid = `tool-${type}`;
      button.setAttribute('aria-label', BUILDING_SPECS[type].label); button.setAttribute('aria-pressed', 'false');
      button.innerHTML = `${moduleIcon(type)}<span class="tool__name">${labels[type]}</span><span class="tool__meta"></span>`;
      button.title = BUILDING_SPECS[type].description;
      button.addEventListener('click', () => { if (this.enabled) callbacks.onSelect(type); });
      root.querySelector('.toolbar')!.append(button); this.buttons.set(type, button);
    }
    const bind = (id: string, action: () => void) => {
      const button = root.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!;
      button.addEventListener('click', () => { if (this.enabled) action(); }); return button;
    };
    bind('tool-rotate-left', () => callbacks.onRotate(false)); bind('tool-rotate', () => callbacks.onRotate(true));
    bind('tool-delete', callbacks.onDeleteMode); bind('tool-cancel', callbacks.onCancel);
    this.confirm = bind('tool-confirm', callbacks.onConfirm);
    this.rotation = root.querySelector('.rotation-readout strong')!;
    this.options = root.querySelector('.tool-options')!;
    this.resource = root.querySelector('[data-testid="placement-resource"]')!;
    this.recipe = root.querySelector('[data-testid="placement-recipe"]')!;
    this.recipePreview = root.querySelector<HTMLOutputElement>('#placement-recipe-inputs')!;
    const updateRecipePreview = () => {
      const recipe = RECIPES[this.recipe.value as RecipeId];
      this.recipePreview.textContent = recipe.group ? `Нужно ${formatRecipeInputs(recipe)}` : '';
    };
    this.recipe.addEventListener('change', updateRecipePreview);
    updateRecipePreview();
    this.liftDirection = root.querySelector('[data-testid="placement-lift-direction"]')!;
    this.floors = document.createElement('nav'); this.floors.className = 'floor-control';
    this.floors.setAttribute('aria-label', 'Этаж завода');
    this.floors.innerHTML = `<span class="floor-caption">Этаж</span><button data-testid="floor-up" aria-label="Этаж выше">↑</button><output data-testid="floor-current">01</output><button data-testid="floor-down" aria-label="Этаж ниже">↓</button><button data-testid="floor-overview" aria-label="Показать все этажи" aria-pressed="false">▱</button>`;
    root.parentElement!.append(this.floors);
    this.resizeObserver = new ResizeObserver(() => {
      root.parentElement!.style.setProperty('--toolbar-height', `${root.getBoundingClientRect().height}px`);
    });
    this.resizeObserver.observe(root);
    this.floors.querySelector<HTMLButtonElement>('[data-testid="floor-up"]')!.onclick = () => { if (this.enabled) callbacks.onLevel(Math.min(MAX_LEVELS - 1, this.level + 1)); };
    this.floors.querySelector<HTMLButtonElement>('[data-testid="floor-down"]')!.onclick = () => { if (this.enabled) callbacks.onLevel(Math.max(0, this.level - 1)); };
    this.floors.querySelector<HTMLButtonElement>('[data-testid="floor-overview"]')!.onclick = () => { if (this.enabled) callbacks.onOverview(); };
  }
  setCampaignOptions(training = false): void {
    this.resource.innerHTML = training ? LESSON_RESOURCE : CAMPAIGN_RESOURCE_OPTIONS;
    this.recipe.innerHTML = training ? LESSON_RECIPE : CAMPAIGN_RECIPE_OPTIONS;
    this.training = training;
    if (training) {
      this.buttons.get('lift')!.hidden = true;
      this.floors.hidden = true;
      this.root.querySelector('.module-heading span:last-child')!.textContent = 'Учебная линия · этаж 01';
      this.root.querySelector('[data-testid="tool-cancel"]')!.textContent = 'Готово';
    }
    this.recipe.dispatchEvent(new Event('change'));
  }
  setPlacementRecipe(recipe: RecipeId): void {
    this.recipe.value = recipe;
    this.recipe.dispatchEvent(new Event('change'));
  }
  getConfiguration(type: BuildingType): {resource?: RawResource; recipe?: RecipeId; liftDirection?: 'up' | 'down'} {
    if (type === 'extractor') return {resource: this.resource.value as RawResource};
    if (type === 'processor') return {recipe: this.recipe.value as RecipeId};
    if (type === 'lift') return {liftDirection: this.liftDirection.value as 'up' | 'down'};
    return {};
  }
  dispose(): void { this.resizeObserver.disconnect(); }
  setLevel(level: number, overview: boolean): void {
    this.level = level;
    this.floors.querySelector('output')!.textContent = String(level + 1).padStart(2, '0');
    this.floors.querySelector('[data-testid="floor-overview"]')!.setAttribute('aria-pressed', String(overview));
    this.floors.querySelector<HTMLButtonElement>('[data-testid="floor-up"]')!.disabled = !this.enabled || level === MAX_LEVELS - 1;
    this.floors.querySelector<HTMLButtonElement>('[data-testid="floor-down"]')!.disabled = !this.enabled || level === 0;
  }
  setPending(pending: boolean, moving = false, allowed = true): void {
    if (this.training) this.root.querySelector('[data-testid="tool-cancel"]')!.textContent = pending ? 'Отмена' : 'Готово';
    this.confirm.hidden = !pending;
    this.confirm.textContent = moving ? 'Переместить' : 'Установить';
    this.confirm.disabled = !this.enabled || !allowed;
  }
  update(state: FactoryState, tool: EditTool, rotation: Direction): void {
    for (const [type, button] of this.buttons) {
      const starter = state.starterInventory[type] ?? 0;
      button.querySelector('.tool__meta')!.textContent = starter ? `×${starter} в наборе` : `${BUILDING_SPECS[type].cost} кр.`;
      button.setAttribute('aria-pressed', String(tool.mode === 'place' && tool.buildingType === type));
      button.classList.toggle('is-unaffordable', !starter && state.credits < BUILDING_SPECS[type].cost);
    }
    this.rotation.textContent = `${rotation * 90}°`;
    this.options.hidden = tool.mode !== 'place' || !['extractor', 'processor', 'lift'].includes(tool.buildingType);
    this.recipePreview.hidden = tool.mode !== 'place' || tool.buildingType !== 'processor';
    for (const label of this.options.querySelectorAll<HTMLElement>('label')) label.hidden = tool.mode !== 'place' || label.dataset.option !== tool.buildingType;
    this.root.querySelector('[data-testid="tool-cancel"]')!.toggleAttribute('hidden', tool.mode === 'inspect');
    this.root.querySelector('[data-testid="tool-delete"]')!.setAttribute('aria-pressed', String(tool.mode === 'delete'));
  }
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.root.classList.toggle('is-disabled', !enabled);
    for (const node of this.root.querySelectorAll<HTMLButtonElement | HTMLSelectElement>('button, select')) node.disabled = !enabled;
    this.floors.querySelector<HTMLButtonElement>('[data-testid="floor-overview"]')!.disabled = !enabled;
    this.setLevel(this.level, this.floors.querySelector('[data-testid="floor-overview"]')!.getAttribute('aria-pressed') === 'true');
  }
}
