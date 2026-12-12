import { equipmentThumbnail } from '../render/equipment-thumbnail';
import { signals, type Signal } from '../campaign/line-signals';
import { BUILDING_SPECS, DIRECTION_LABELS } from '../core/constants';
import type { Building, FactoryState, FactoryCommand, ItemType, RawResource, RecipeId } from '../core/types';
import { conveyorCapacity, hasIngredients, ITEM_LABELS, readConveyorRouting, recipeInputs, recipeOf } from '../core/recipes';
import { LESSON_RECIPE, LESSON_RESOURCE, CAMPAIGN_RECIPE_OPTIONS, CAMPAIGN_RESOURCE_OPTIONS, RECIPE_OPTIONS, RESOURCE_OPTIONS } from './recipe-options';
import { uiStrings } from './strings';
import { EQUIPMENT, TRANSPORT, getResearch, type EquipmentId, type ResearchId } from '../campaign/content';
import { equipmentFits, equipmentProfile, footprintFits, ratedPower } from '../campaign/plant';
import { cargoSize, isGood, warehouseLoad, type CampaignCommand, type Role, type Warehouse } from '../campaign/model';
import { equipmentPurchasePrice } from '../campaign/factory';
import type { FactoryPolicy } from '../campaign/world-model';
import { industrialAppearance } from '../render/industrial-equipment';
import { lineBrief, type Flow } from '../campaign/factory-flow';

interface IndustrialInspection {
  signal?: Signal;
  state: Readonly<FactoryState>;
  supply?: Flow | null;
  supplyLink: string;
  fleetLink?: string;
  role: Role;
  policy?: FactoryPolicy;
  research: readonly ResearchId[];
  ports: readonly string[];
  warehouse?: Warehouse;
  locked: boolean;
}

export interface InspectorCallbacks {
  onClose(): void;
  onDelete(id: string): void;
  onMove(id: string): void;
  onToggle(id: string, enabled: boolean): void;
  onRotate(id: string, clockwise: boolean): void;
  onCampaign?(command: CampaignCommand): void;
  onConfigure(command: Extract<FactoryCommand, {type: 'configure'}>): void;
}

export class Inspector {
  private readonly root: HTMLElement;
  private readonly callbacks: InspectorCallbacks;
  private readonly typeEl: HTMLElement;
  private readonly statusEl: HTMLElement;
  private readonly directionEl: HTMLElement;
  private readonly bufferEl: HTMLElement;
  private readonly progressFill: HTMLElement;
  private readonly toggleButton: HTMLButtonElement;
  private readonly deleteButton: HTMLButtonElement;
  private readonly closeButton: HTMLButtonElement;
  private training = false;
  private recipeOptions = RECIPE_OPTIONS;
  private resourceOptions = RESOURCE_OPTIONS;
  private currentId: string | null = null;
  private currentType: Building['type'] | null = null;
  private readonly configureSelect: HTMLSelectElement;
  private readonly configureRow: HTMLElement;
  private readonly workshop: HTMLElement;
  private readonly equipmentSelect: HTMLSelectElement;
  private readonly speedInput: HTMLInputElement;
  private readonly workshopInfo: HTMLElement;
  private readonly cargoPicker: HTMLSelectElement;
  private readonly routingControls: HTMLFieldSetElement;
  private routingKey = '';
  private workshopKey = '';
  private equipmentValue: EquipmentId = 'standard';
  private node?: Building;
  private inspection?: IndustrialInspection;
  private speedValue = 1;

  constructor(root: HTMLElement, callbacks: InspectorCallbacks) {
    this.root = root;
    this.callbacks = callbacks;
    root.innerHTML = '';

    const card = document.createElement('div');
    card.className = 'inspector';

    const head = document.createElement('div');
    head.className = 'inspector__head';
    const titleWrap = document.createElement('div');
    const eyebrow = document.createElement('span');
    eyebrow.className = 'eyebrow';
    eyebrow.textContent = uiStrings.selected;
    this.typeEl = document.createElement('h3');
    titleWrap.append(eyebrow, this.typeEl);
    this.closeButton = document.createElement('button');
    this.closeButton.dataset.testid = 'inspector-close';
    this.closeButton.type = 'button';
    this.closeButton.className = 'icon-btn';
    this.closeButton.setAttribute('aria-label', uiStrings.close);
    this.closeButton.textContent = '✕';
    this.closeButton.addEventListener('click', () => this.callbacks.onClose());
    head.append(titleWrap, this.closeButton);

    const statusRow = document.createElement('div');
    statusRow.className = 'inspector__row';
    const statusLabel = document.createElement('span');
    statusLabel.textContent = uiStrings.statusLabel;
    this.statusEl = document.createElement('strong');
    statusRow.append(statusLabel, this.statusEl);

    const directionRow = document.createElement('div');
    directionRow.className = 'inspector__row';
    const directionLabel = document.createElement('span');
    directionLabel.textContent = uiStrings.direction;
    this.directionEl = document.createElement('strong');
    directionRow.append(directionLabel, this.directionEl);

    const bufferRow = document.createElement('div');
    bufferRow.className = 'inspector__row';
    const bufferLabel = document.createElement('span');
    bufferLabel.textContent = uiStrings.buffer;
    this.bufferEl = document.createElement('strong');
    bufferRow.append(bufferLabel, this.bufferEl);

    const progress = document.createElement('div');
    progress.className = 'progress';
    this.progressFill = document.createElement('span');
    this.progressFill.className = 'progress__fill';
    progress.appendChild(this.progressFill);

    const actions = document.createElement('div');
    actions.className = 'inspector__actions';
    this.toggleButton = document.createElement('button');
    this.toggleButton.type = 'button';
    this.toggleButton.className = 'btn btn--small';
    this.toggleButton.dataset.testid = 'inspector-toggle';
    this.toggleButton.addEventListener('click', () => {
      if (!this.currentId) return;
      this.callbacks.onToggle(this.currentId, this.toggleButton.dataset.nextEnabled === 'true');
    });
    this.deleteButton = document.createElement('button');
    this.deleteButton.type = 'button';
    this.deleteButton.className = 'btn btn--small btn--danger';
    this.deleteButton.dataset.testid = 'inspector-delete';
    this.deleteButton.textContent = uiStrings.delete;
    this.deleteButton.addEventListener('click', () => {
      if (this.currentId) this.callbacks.onDelete(this.currentId);
    });
    const rotateLeft = document.createElement('button');
    rotateLeft.className = 'btn btn--small'; rotateLeft.textContent = '↶ 90°';
    rotateLeft.dataset.testid = 'inspector-rotate-left'; rotateLeft.setAttribute('aria-label', 'Повернуть выбранный модуль влево');
    rotateLeft.onclick = () => { if (this.currentId) callbacks.onRotate(this.currentId, false); };
    const rotateRight = document.createElement('button');
    rotateRight.className = 'btn btn--small'; rotateRight.textContent = '90° ↷';
    rotateRight.dataset.testid = 'inspector-rotate-right'; rotateRight.setAttribute('aria-label', 'Повернуть выбранный модуль вправо');
    rotateRight.onclick = () => { if (this.currentId) callbacks.onRotate(this.currentId, true); };
    this.configureRow = document.createElement('label'); this.configureRow.className = 'inspector__configuration';
    this.configureRow.textContent = 'Производство';
    this.configureSelect = document.createElement('select'); this.configureSelect.dataset.testid = 'inspector-recipe';
    this.configureSelect.onchange = () => {
      if (!this.currentId) return;
      callbacks.onConfigure({type:'configure',id:this.currentId,
        ...(this.currentType === 'processor' ? {recipe:this.configureSelect.value as RecipeId} :
          this.currentType === 'extractor' ? {resource:this.configureSelect.value as RawResource} :
          {liftDirection:this.configureSelect.value as 'up'|'down'})});
    };
    this.configureRow.append(this.configureSelect);
    this.routingControls = document.createElement('fieldset');
    this.routingControls.className = 'conveyor-config';
    this.routingControls.innerHTML = `
      <legend>Маршрут конвейера</legend>
      <label>Режим<select name="conveyor-mode"><option value="straight">Обычная лента</option>
        <option value="split">Развилка по очереди</option><option value="priority">Приоритет бокового выхода</option>
        <option value="filter">Фильтр по грузу</option><option value="buffer">Буфер на 4 груза</option></select></label>
      <label>Боковой выход<select name="conveyor-side"><option value="right">Справа по ходу движения</option>
        <option value="left">Слева по ходу движения</option></select></label>
      <label>Направлять вбок<select name="conveyor-item"></select></label>
      <button type="button" class="btn btn--small">Применить маршрут</button>`;
    const routingMode = this.routingControls.querySelector<HTMLSelectElement>('[name="conveyor-mode"]')!;
    const routingSide = this.routingControls.querySelector<HTMLSelectElement>('[name="conveyor-side"]')!;
    const routingItem = this.routingControls.querySelector<HTMLSelectElement>('[name="conveyor-item"]')!;
    routingItem.replaceChildren(...Object.entries(ITEM_LABELS).map(([id, name]) => new Option(name, id)));
    routingMode.onchange = () => this.syncRoutingFields();
    this.routingControls.querySelector<HTMLButtonElement>('button')!.onclick = () => {
      const routing = readConveyorRouting({ mode: routingMode.value, side: routingSide.value, item: routingItem.value });
      if (this.currentId && routing) callbacks.onConfigure({ type: 'configure', id: this.currentId, conveyorRouting: routing });
    };
    const move = document.createElement('button');
    move.className = 'btn btn--small inspector__move';
    move.dataset.testid = 'inspector-move';
    move.textContent = 'Переместить';
    move.onclick = () => { if (this.currentId) callbacks.onMove(this.currentId); };
    actions.append(move, rotateLeft, rotateRight, this.toggleButton, this.deleteButton);

    this.workshop = document.createElement('section');
    this.workshop.className = 'inspector-workshop';
    this.workshop.hidden = true;
    this.workshop.innerHTML = `
      <div class="workshop-profile" data-equipment-silhouette><small>Оборудование</small><strong></strong></div>
      <div class="workshop-gauges">
        <label>Нагрев <meter min="0" max="100" low="45" high="75" optimum="0"></meter><output></output></label>
        <label>Износ <meter min="0" max="100" low="60" high="90" optimum="0"></meter><output></output></label>
      </div>
      <p class="workshop-reason" role="status"></p>
      <div class="workshop-ports">
        <button type="button" class="btn btn--small" data-inspector-port="import">Импорт</button>
        <button type="button" class="btn btn--small" data-testid="inspector-port" data-inspector-port="export">Отгрузка</button>
      </div>
      <a class="workshop-supply" hidden></a>
      <a class="workshop-supply workshop-fleet" hidden></a>
      <label class="workshop-priority" hidden><input type="checkbox" data-power-priority> Отключать при дефиците мощности</label>
      <div class="workshop-cargo" hidden>
        <label>Груз в модуле<select data-workshop-cargo></select></label>
        <button type="button" class="btn btn--small" data-extract-cargo>Извлечь</button>
      </div>
      <details class="workshop-recovery" hidden>
        <summary>Лоток демонтажа</summary><p></p>
        <button type="button" class="btn btn--small" data-claim-salvage>Перенести груз на склад</button>
      </details>
      <details class="workshop-settings">
        <summary>Установить оборудование</summary>
        <div class="gear-models" role="group" aria-label="Совместимые модели"></div>
        <label>Модификация<select data-testid="inspector-equipment"></select></label>
        <label data-speed>Режим работы<input type="range" min="0.5" max="2" step="0.1" value="1" aria-label="Скорость станка"></label>
        <div data-workshop-spec aria-live="polite"></div>
        <button type="button" class="btn btn--primary btn--small" data-equipment-apply>Применить</button>
        <button type="button" class="btn btn--small" data-equipment-cancel>Отмена</button>
        <button type="button" class="btn btn--small" data-equipment-repair>Ремонт</button>
        <p>Ремонт · 1 смазка и 1 шестерня. Снимает до 65% износа.</p>
      </details>`;
    this.equipmentSelect = this.workshop.querySelector('[data-testid="inspector-equipment"]')!;
    this.speedInput = this.workshop.querySelector('[data-speed] input')!;
    this.cargoPicker = this.workshop.querySelector('[data-workshop-cargo]')!;
    this.workshopInfo = this.workshop.querySelector('[data-workshop-spec]')!;
    this.workshop.querySelector('details.workshop-settings')!.addEventListener('toggle', () => this.renderModels());
    this.workshop.querySelector<HTMLButtonElement>('[data-equipment-cancel]')!.onclick = () => {
      this.equipmentSelect.value = this.equipmentValue;
      this.speedInput.value = String(this.speedValue);
      this.updateEquipmentQuote();
    };
    this.equipmentSelect.onchange = () => this.updateEquipmentQuote();
    this.speedInput.oninput = () => this.updateEquipmentQuote();
    this.workshop.querySelector<HTMLButtonElement>('[data-equipment-apply]')!.onclick = () => {
      if (this.currentId) callbacks.onCampaign?.({ type: 'world', command: { action: 'factory',
        building: this.currentId, equipment: this.equipmentSelect.value as EquipmentId, speed: Number(this.speedInput.value) } });
    };
    this.workshop.querySelector<HTMLButtonElement>('[data-equipment-repair]')!.onclick = () => {
      if (this.currentId) callbacks.onCampaign?.({ type: 'world', command: { action: 'repair', building: this.currentId } });
    };
    this.workshop.querySelector<HTMLButtonElement>('[data-claim-salvage]')!.onclick = () => {
      callbacks.onCampaign?.({ type: 'world', command: { action: 'claim-salvage' } });
    };
    this.workshop.querySelector<HTMLInputElement>('[data-power-priority]')!.onchange = (event) => {
      const input = event.currentTarget as HTMLInputElement;
      const interruptible = input.checked;
      input.checked = !interruptible;
      if (this.currentId) callbacks.onCampaign?.({ type: 'world', command: { action: 'power-priority', building: this.currentId, interruptible } });
    };
    this.workshop.querySelector<HTMLButtonElement>('[data-extract-cargo]')!.onclick = () => {
      const [slot, item] = this.cargoPicker.value.split(':');
      if (this.currentId && (slot === 'input' || slot === 'output') && isGood(item)) {
        callbacks.onCampaign?.({ type: 'world', command: { action: 'extract-cargo', building: this.currentId, slot, item } });
      }
    };
    for (const button of this.workshop.querySelectorAll<HTMLButtonElement>('[data-inspector-port]')) {
      button.onclick = () => {
        if (!this.currentId) return;
        const enabled = button.getAttribute('aria-pressed') !== 'true';
        if (button.dataset.inspectorPort === 'export') callbacks.onCampaign?.({ type: 'port', building: this.currentId, enabled });
        else callbacks.onCampaign?.({ type: 'world', command: { action: 'import', building: this.currentId, enabled } });
      };
    }

    card.append(head, this.configureRow, this.routingControls, statusRow, directionRow, bufferRow, progress, this.workshop, actions);
    root.appendChild(card);
    this.hide();
  }

  setCampaignOptions(training = false): void {
    this.training = training;
    if (training) {
      const ports = this.workshop.querySelector('.workshop-ports')!;
      ports.querySelector('[data-inspector-port="import"]')!.remove();
      this.workshop.replaceChildren(ports);
    }
    this.recipeOptions = training ? LESSON_RECIPE : CAMPAIGN_RECIPE_OPTIONS;
    this.resourceOptions = training ? LESSON_RESOURCE : CAMPAIGN_RESOURCE_OPTIONS;
  }

  inspectIndustrial(building: Building, inspection: IndustrialInspection): void {
    if (this.training) {
      this.workshop.hidden = building.type !== 'processor';
      const port = this.workshop.querySelector<HTMLButtonElement>('[data-inspector-port="export"]')!;
      port.setAttribute('aria-pressed', String(inspection.ports.includes(building.id)));
      return;
    }
    this.workshop.hidden = false;
    this.routingControls.disabled = inspection.locked;
    this.node = building;
    this.inspection = inspection;
    const setup = inspection.policy?.machinery[building.id];
    const equipment = setup?.equipment ?? 'standard';
    const speed = setup?.speed ?? 1;
    const parts = [building.id, building.recipe, equipment, speed, inspection.research.join('/')].join(':');
    if (this.workshopKey !== parts) {
      this.workshopKey = parts;
      this.equipmentValue = equipment;
      this.speedValue = speed;
      const options = Object.entries(EQUIPMENT).filter(([id]) => id === equipment || equipmentFits(building, id as EquipmentId))
        .map(([id, gear]) => new Option(`${gear.name}${gear.research && !inspection.research.some(tech => tech === gear.research) ? ' · закрыто' : ''}`, id));
      for (const option of options) {
        const gear = EQUIPMENT[option.value as EquipmentId];
        option.disabled = option.value !== equipment && !!gear.research && !inspection.research.some(tech => tech === gear.research);
      }
      this.equipmentSelect.replaceChildren(...options);
      this.equipmentSelect.value = equipment;
      this.speedInput.value = String(speed);
      const adjust = building.type === 'processor' || building.type === 'extractor';
      this.workshop.querySelector<HTMLElement>('[data-speed]')!.hidden = !adjust;
      if (!adjust) this.speedInput.value = '1';
      this.renderModels();
    }
    this.updateEquipmentQuote();
    const header = this.workshop.querySelector<HTMLElement>('[data-equipment-silhouette]')!;
    header.dataset.equipmentSilhouette = industrialAppearance(building, equipment)?.shape ?? building.type;
    header.querySelector('strong')!.textContent = equipment === 'standard' && building.type === 'processor'
      ? recipeOf(building).output ? ITEM_LABELS[recipeOf(building).output!] : EQUIPMENT[equipment].name : EQUIPMENT[equipment].name;
    const gauges = this.workshop.querySelectorAll<HTMLMeterElement>('meter');
    const values = [setup?.heat ?? 0, setup?.wear ?? 0];
    for (const [index, gauge] of gauges.entries()) {
      gauge.value = values[index]!;
      gauge.nextElementSibling!.textContent = `${Math.round(values[index]!)}%`;
    }
    const diagnostics = this.workshop.querySelector<HTMLElement>('.workshop-reason')!;
    const shop = inspection.warehouse;
    const exported = inspection.ports.includes(building.id);
    const supply = this.workshop.querySelector<HTMLAnchorElement>('.workshop-supply')!;
    const fleet = this.workshop.querySelector<HTMLAnchorElement>('.workshop-fleet')!;
    fleet.hidden = !inspection.fleetLink || !shop?.stock.drone || building.type !== 'processor' || recipeOf(building).output !== 'drone';
    if (!fleet.hidden) {
      fleet.textContent = `На складе · дроны × ${shop!.stock.drone}. Ввести в строй как ${TRANSPORT.cargo[0]} →`;
      fleet.href = inspection.fleetLink!;
    }
    const flow = inspection.supply;
    const line = flow?.lines.find(input => input.machine.id === building.id || input.limit.downstream === building.id);
    supply.hidden = !flow || !line && !exported;
    if (flow && !supply.hidden) {
      const detail = line ? lineBrief(line) : flow.fill === 0 ? 'Склад заполнен'
        : flow.fill === undefined ? flow.reason : `До заполнения склада ≈ ${flow.fill} мин`;
      supply.textContent = detail + ' · Снабжение →';
      supply.href = inspection.supplyLink;
    }
    const importing = inspection.policy?.imports.includes(building.id) ?? false;
    const priority = this.workshop.querySelector<HTMLInputElement>('[data-power-priority]')!;
    priority.parentElement!.hidden = ratedPower(building, equipment, speed) === 0;
    priority.checked = inspection.policy?.interruptible?.includes(building.id) ?? false;
    priority.disabled = inspection.locked;
    const repair = this.workshop.querySelector<HTMLButtonElement>('[data-equipment-repair]')!;
    repair.disabled = inspection.locked || !(setup && setup.wear > 0 && (shop?.stock.lubricant ?? 0) > 0 && (shop?.stock.gears ?? 0) > 0);
    repair.title = 'Нужны смазка и шестерни на заводском складе';
    const needs = building.type === 'processor' ? recipeInputs(recipeOf(building)).filter(([item, quantity]) =>
      building.buffer.filter(buffer => buffer === item).length < quantity).map(([item]) => ITEM_LABELS[item]) : [];
    const issue = inspection.signal;
    diagnostics.textContent = !issue ? '' : issue === 'empty' ? `Ожидает · ${needs.join(', ')}`
      : issue === 'wrong' ? 'Неверный ингредиент. Извлеките груз и проверьте рецепт следующей станции.'
      : issue === 'power' && inspection.policy?.status?.shed?.includes(building.id) ? 'Автоматически отключён при дефиците мощности'
      : issue === 'full' ? 'Заводской склад заполнен'
      : signals[issue][1];
    if (issue) {
      this.statusEl.textContent = signals[issue][1];
      this.statusEl.className = 'status-pill status-pill--warn';
    }
    if (building.type !== 'generator') this.directionEl.textContent += ' · ○ вход · ▲ выход';
    diagnostics.hidden = diagnostics.textContent === '';
    for (const button of this.workshop.querySelectorAll<HTMLButtonElement>('[data-inspector-port]')) {
      const imports = button.dataset.inspectorPort === 'import';
      button.hidden = imports ? building.type !== 'processor' : !['processor', 'extractor'].includes(building.type);
      button.disabled = inspection.locked;
      button.setAttribute('aria-pressed', String(imports ? importing : exported));
    }
    this.syncRecoveredCargo(building, inspection);
  }

  private syncRecoveredCargo(building: Building, inspection: IndustrialInspection): void {
    const previous = this.cargoPicker.value;
    const options = (['input', 'output'] as const).flatMap(slot => {
      const items = slot === 'input' ? building.buffer : building.output ?? [];
      return [...new Set(items)].map(item => ({
        value: `${slot}:${item}`,
        label: `${slot === 'input' ? 'Буфер' : 'Выход'} · ${ITEM_LABELS[item]} · ${items.filter(value => value === item).length}`,
      }));
    });
    const cargoKey = options.map(option => `${option.value} ${option.label}`).join('|');
    if (this.cargoPicker.dataset.options !== cargoKey) {
      this.cargoPicker.replaceChildren(...options.map(option => new Option(option.label, option.value)));
      if (options.some(option => option.value === previous)) this.cargoPicker.value = previous;
      this.cargoPicker.dataset.options = cargoKey;
    }
    this.workshop.querySelector<HTMLElement>('.workshop-cargo')!.hidden = options.length === 0;
    this.workshop.querySelector<HTMLButtonElement>('[data-extract-cargo]')!.disabled = inspection.locked;

    const recovery = this.workshop.querySelector<HTMLDetailsElement>('.workshop-recovery')!;
    const cargo = inspection.policy?.salvage?.cargo ?? {};
    const equipment = Object.entries(inspection.policy?.salvage?.equipment ?? {}).filter(([, units]) => units.length > 0);
    const pending = cargoSize(cargo);
    recovery.hidden = pending === 0 && equipment.length === 0;
    recovery.querySelector('p')!.textContent = [
      ...(Object.entries(cargo) as [ItemType, number][]).map(([item, quantity]) => `${ITEM_LABELS[item]} ×${quantity}`),
      ...equipment.map(([id, units]) => `${EQUIPMENT[id as EquipmentId].name} ×${units.length}`),
    ].join(' · ');
    const claim = recovery.querySelector<HTMLButtonElement>('[data-claim-salvage]')!;
    claim.hidden = pending === 0;
    claim.disabled = inspection.locked || !inspection.warehouse || warehouseLoad(inspection.warehouse) >= inspection.warehouse.capacity;
  }

  private renderModels(): void {
    const row = this.workshop.querySelector<HTMLElement>('.gear-models')!;
    if (!this.node || !this.workshop.querySelector('details.workshop-settings')?.hasAttribute('open')) return;
    if (row.dataset.key === this.workshopKey) return;
    row.dataset.key = this.workshopKey;
    row.replaceChildren(...[...this.equipmentSelect.options].map(option => {
      const id = option.value as EquipmentId;
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.gear = id;
      button.title = option.text;
      button.setAttribute('aria-label',option.text);
      button.append(equipmentThumbnail(this.node!,id), id === 'standard' ? 'Стандарт' : EQUIPMENT[id].name);
      button.setAttribute('aria-pressed',String(id === this.equipmentSelect.value));
      if (option.disabled) button.append(' · закрыто');
      button.onclick = () => {
        this.equipmentSelect.value = id;
        this.updateEquipmentQuote();
      };
      return button;
    }));
    this.revealModel();
  }

  private revealModel(): void {
    const row = this.workshop.querySelector<HTMLElement>('.gear-models')!;
    const selected = row.querySelector<HTMLElement>('[aria-pressed=true]');
    if (!selected || !row.clientWidth) return;
    const rect = selected.getBoundingClientRect();
    const frame = row.getBoundingClientRect();
    if (rect.left < frame.left - 1 || rect.right > frame.right + 1)
      row.scrollLeft += rect.left - frame.left - (frame.width-rect.width)/2;
  }

  private updateEquipmentQuote(): void {
    const id = this.equipmentSelect.value as EquipmentId;
    const inspection = this.inspection;
    const node = this.node;
    if (!id || !inspection || !node) return;
    const gear = EQUIPMENT[id];
    const speed = Number(this.speedInput.value);
    const current = this.equipmentValue;
    const setup = inspection.policy?.machinery[node.id];
    const wear = setup?.wear ?? 0;
    const spare = id === current ? undefined : inspection.policy?.salvage?.equipment[id]?.[0];
    const cost = id === current || spare !== undefined ? 0 : equipmentPurchasePrice(inspection.role,id);
    const cooling = inspection.policy?.status?.cooling ?? 0;
    const currentHeat = setup?.heat ?? 0;
    const before = equipmentProfile(node.type,current,this.speedValue,currentHeat,cooling);
    const after = equipmentProfile(node.type,id,speed,currentHeat,Math.max(0,cooling - before.cooling + gear.cooling));
    const fits = footprintFits(inspection.state,inspection.policy ?? { machinery:{}, imports:[], charge:0 },node.id,id);
    const missing = gear.research && !inspection.research.some(tech => tech === gear.research);
    const reason = missing ? 'Откройте технологию «' + getResearch(gear.research as ResearchId).name + '»'
      : !fits ? 'Не помещается. Освободите соседние клетки.'
        : cost > inspection.state.credits ? 'Не хватает кредитов.' : '';
    const format = (n:number) => Number(n.toFixed(3)).toLocaleString('ru');
    const stat = (name:string, next:number, previous:number) => {
      const delta = Number((next-previous).toFixed(3));
      return `<span>${name}</span><b>${format(next)}</b><span>${delta ? (delta > 0 ? '+' : '') + format(delta) : '—'}</span>`;
    };
    const generator = node.type === 'generator';
    const rows = [
      stat('Площадь, кл.',after.area,before.area),
      stat(generator ? 'Выработка' : 'Потребление',after.power,before.power),
      generator ? stat('Накопитель',after.capacity,before.capacity) : stat('Скорость, ×',after.speed,before.speed),
      stat('Охлаждение',after.cooling,before.cooling),
      ...(generator ? [] : [stat('Нагрев / мин',after.heat,before.heat),stat('Износ / мин',after.wear,before.wear),
        stat('Износ, %',Math.max(wear,spare ?? 0),wear)]),
      stat('К оплате, кр.',cost,0),
    ];
    const preview = `<div class="gear-comparison"><span>Параметр</span><span>Итог</span><span>Разница</span>${rows.join('')}</div>
      <small>${spare !== undefined ? 'Из лотка демонтажа. ' : ''}${generator ? 'Вклад в сеть при включении.' : 'За минуту полной нагрузки при текущем нагреве. Износ 100% требует ремонта.'}</small>
      ${reason ? `<strong>${reason}</strong>` : ''}`;
    if (this.workshopInfo.dataset.preview !== preview) {
      this.workshopInfo.innerHTML = preview;
      this.workshopInfo.dataset.preview = preview;
    }
    const selected = this.workshop.querySelector<HTMLButtonElement>('[data-gear][aria-pressed=true]');
    if (selected?.dataset.gear !== id) {
      for (const button of this.workshop.querySelectorAll<HTMLButtonElement>('[data-gear]')) {
        button.setAttribute('aria-pressed', String(button.dataset.gear === id));
      }
      this.revealModel();
    }
    const apply = this.workshop.querySelector<HTMLButtonElement>('[data-equipment-apply]')!;
    apply.disabled = inspection.locked || !!reason || (current === id && speed === this.speedValue);
    apply.textContent = cost ? `Установить · ${cost} кр.` : 'Применить';
  }

  private syncRoutingFields(): void {
    const mode = this.routingControls.querySelector<HTMLSelectElement>('[name="conveyor-mode"]')!.value;
    this.routingControls.querySelector('[name="conveyor-side"]')!.parentElement!.hidden = mode === 'straight' || mode === 'buffer';
    this.routingControls.querySelector('[name="conveyor-item"]')!.parentElement!.hidden = mode !== 'filter';
  }

  show(building: Building | null, brownout: boolean): void {
    if (!building) {
      this.hide();
      return;
    }
    this.currentId = building.id;
    if (this.currentType !== building.type) {
      this.configureSelect.innerHTML = building.type === 'processor'
        ? this.recipeOptions
        : building.type === 'extractor' ? this.resourceOptions
          : '<option value="up">На этаж выше ↑</option><option value="down">На этаж ниже ↓</option>';
      this.currentType = building.type;
    }
    this.configureRow.hidden = !['processor','extractor','lift'].includes(building.type);
    this.configureSelect.value = building.type === 'processor' ? building.recipe ?? 'parts' : building.type === 'extractor' ? building.resource ?? 'ore' : building.liftDirection ?? 'up';
    this.routingControls.hidden = this.training || building.type !== 'conveyor';
    if (building.type === 'conveyor') {
      const routing = building.conveyorRouting;
      const routingKey = `${building.id}:${JSON.stringify(routing)}`;
      if (this.routingKey !== routingKey) {
        this.routingKey = routingKey;
        this.routingControls.querySelector<HTMLSelectElement>('[name="conveyor-mode"]')!.value = routing?.mode ?? 'straight';
        this.routingControls.querySelector<HTMLSelectElement>('[name="conveyor-side"]')!.value = routing && 'side' in routing ? routing.side : 'right';
        this.routingControls.querySelector<HTMLSelectElement>('[name="conveyor-item"]')!.value = routing?.mode === 'filter' ? routing.item : 'ore';
        this.syncRoutingFields();
      }
    }
    this.root.hidden = false;
    const spec = BUILDING_SPECS[building.type];
    this.typeEl.textContent = `${spec.label} / ${String((building.level ?? 0) + 1).padStart(2, '0')}`;

    const recipe = building.type === 'processor' ? recipeOf(building) : undefined;
    const working =
      building.enabled &&
      !brownout &&
      (recipe ? hasIngredients(building) && !building.output?.length : building.type === 'generator' ||
        (building.type === 'extractor' ? !building.buffer.length : building.buffer.length > 0));
    this.statusEl.textContent = !building.enabled
      ? uiStrings.buildingStatus.disabled
      : brownout
        ? uiStrings.buildingStatus.brownout
        : working
          ? uiStrings.buildingStatus.working
          : uiStrings.buildingStatus.idle;
    this.statusEl.className = `status-pill status-pill--${!building.enabled ? 'off' : brownout ? 'warn' : working ? 'ok' : 'idle'}`;

    if (building.type === 'conveyor') {
      this.directionEl.textContent = `${DIRECTION_LABELS[building.rotation]} · вход сзади`;
    } else if (building.type === 'processor') {
      this.directionEl.textContent = 'принимает с любой стороны';
    } else if (building.type === 'extractor') {
      this.directionEl.textContent = `${DIRECTION_LABELS[building.rotation]} · выход`;
    } else {
      this.directionEl.textContent = 'общая энергосеть';
    }

    if (building.type === 'lift') this.directionEl.textContent = `${building.rotation * 90}° · выход; ${building.liftDirection === 'down' ? 'вниз' : 'вверх'} при отсутствии выхода`;
    else if (building.type !== 'generator') this.directionEl.textContent = `${building.rotation * 90}° · выход${building.type === 'conveyor' ? ', вход автоматически' : building.type === 'processor' ? ', вход с любой стороны' : ''}`;
    const output = building.output?.length ? ' → ' + building.output.map((item) => ITEM_LABELS[item]).join(', ') : '';
    if (recipe) {
      const inputs = recipeInputs(recipe).map(([item, total]) =>
        `${ITEM_LABELS[item]} ${building.buffer.filter((stored) => stored === item).length}/${total}`,
      );
      this.bufferEl.textContent = inputs.join(' · ') + output;
    } else {
      const capacity = building.type === 'conveyor' ? conveyorCapacity(building.conveyorRouting) : spec.bufferCapacity;
      this.bufferEl.textContent = capacity
        ? `${building.buffer.map(item => ITEM_LABELS[item]).join(', ') || 'Пусто'} · ${building.buffer.length}/${capacity}`
        : '—';
    }
    const seconds = recipe?.seconds ?? spec.cycleSeconds;
    const progress = seconds > 0 ? building.progress / seconds : 0;
    this.progressFill.style.width = `${Math.min(100, Math.max(0, progress * 100)).toFixed(1)}%`;

    this.toggleButton.textContent = building.enabled ? uiStrings.toggleOff : uiStrings.toggleOn;
    this.toggleButton.dataset.nextEnabled = building.enabled ? 'false' : 'true';
    this.toggleButton.disabled = false;
  }

  hide(): void {
    this.currentId = null;
    this.workshopKey = '';
    this.workshop.querySelector('details.workshop-settings')?.removeAttribute('open');
    this.root.hidden = true;
  }

  getSelectedId(): string | null {
    return this.currentId;
  }
}
