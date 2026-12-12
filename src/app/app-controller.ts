import { TouchAim, type AimTarget } from './touch-aim';
import * as THREE from 'three';
import { AnchorManager } from '../ar/anchor-manager';
import { EightWallAdapter } from '../ar/eightwall-adapter';
import { MarkerPoseFilter, type FilterDecision } from '../ar/marker-pose-filter';
import { MockAdapter } from '../ar/mock-adapter';
import { isTableSurface, PlacementController } from '../ar/placement-controller';
import type {
  AnchorState,
  MarkerObservation,
  MarkerStatus,
  RigidPose,
  SlamStatus,
  TrackingPort,
} from '../ar/tracking-port';
import {
  IDENTITY_POSE,
  angleErrorDegrees,
  translationErrorMeters,
} from '../ar/transforms';
import {
  BUILDING_SPECS,
  AUTOSAVE_INTERVAL_MS,
  COMMAND_SAVE_DEBOUNCE_MS,
  MARKER_TARGET_NAME,
  LEVEL_HEIGHT,
  MAX_LEVELS,
} from '../core/constants';
import { getEnergyStats, placementPrice } from '../core/economy';
import { buildingAt, cellCenterLocal, countItems, isInsideGrid, neighbor, nextDirection } from '../core/grid';
import { createInitialFactoryState } from '../core/initial-world';
import { createTowerDemo } from '../core/tower-demo';
import { createDroneDemo } from '../core/drone-demo';
import { localCalendarDay } from '../core/production';
import { firstLineStep } from '../core/tutorial';
import { cloneFactoryState } from '../core/state';
import type {
  BuildingType,
  Direction,
  DomainError,
  FactoryCommand,
  FactoryState,
  GridPoint,
} from '../core/types';
import { FactoryEngine } from '../core/simulation';
import { CampaignFactoryEngine, campaignUrl, multiplayerCampaign } from '../campaign/client';
import type { CampaignAccess } from '../campaign/access';
import { warehouseLoad, type CampaignView } from '../campaign/model';
import { signals } from '../campaign/line-signals';
import { ITEM_LABELS, recipeOf } from '../core/recipes';
import { EQUIPMENT } from '../campaign/content';
import { footprintCells, footprintFits, reservedCells } from '../campaign/plant';
import { factoryOutputInLastHour, starterAssembly } from '../campaign/factory';
import {
  createPersistedSave,
  defaultPreferences,
  defaultTutorialState,
  type PersistedSaveV1,
  type Preferences,
  type TutorialState,
} from '../persistence/migrations';
import { exportSaveFile, parseSaveImport, readFileAsText, triggerDownload } from '../persistence/import-export';
import { SaveRepository, createBrowserStorage, type LoadSaveResult } from '../persistence/save-repository';
import { FactoryRenderer } from '../render/factory-renderer';
import { Desktop3DViewer, type ViewerStats } from '../viewer/desktop-3d-viewer';
import { CanvasInputController } from './input-controller';
import { SimulationDriver, bindPageLifecycle, formatDeviceInfo, isLikelyMobile, supportsWebGL2 } from './lifecycle';
import { SessionMachine } from './session-machine';
import {
  APP_VERSION,
  COMMIT_HASH,
  FORCED_MODE,
  IS_DEBUG,
  IS_MOCK_AR,
  MOCK_ORIGIN_OFFSET,
} from '../config';
import { DiagnosticsLog, DiagnosticsPanel, type DiagnosticsSnapshot } from '../ui/diagnostics';
import { Inspector } from '../ui/inspector';
import { Notifications } from '../ui/notifications';
import { Screens } from '../ui/screens';
import { uiStrings } from '../ui/strings';
import { WorkshopGuide, readLessonTools, saveLessonTools } from '../ui/workshop-guide';
import { Toolbar, type EditTool } from '../ui/toolbar';

export interface AppControllerOptions {
  sceneCanvas: HTMLCanvasElement;
  canvasHost: HTMLElement;
  screens: Screens;
  campaign?: CampaignView;
  campaignAccess?: CampaignAccess;
}

type AppMode = 'desktop' | 'ar' | 'mock';
type FactoryDemo = 'towers' | 'drones';
type BindingMode = 'bind' | 'rebind';

interface DebugApi {
  getState(): FactoryState;
  getAnchor(): AnchorState;
  getWorldPose(): RigidPose | null;
  getDisplayPose(): RigidPose | null;
  getMode(): AppMode;
  getSession(): string;
  getMarkerStatus(): MarkerStatus;
  getMarkerPose(): RigidPose | null;
  getCellScreenPoint(x: number, z: number): { x: number; y: number } | null;
  dispatch(command: FactoryCommand): ReturnType<FactoryEngine['dispatch']>;
  save(): PersistedSaveV1;
  getSave(): PersistedSaveV1;
  getDiagnostics(): DiagnosticsSnapshot;
  setMarkerVisible(visible: boolean): void;
  setTracking(status: SlamStatus): void;
  getErrors(): readonly unknown[];
}

declare global {
  interface Window {
    __ROOM_FACTORY_DEBUG__?: DebugApi;
  }
}

export class AppController {
  private readonly campaign?: CampaignView;
  private readonly campaignAccess: CampaignAccess;
  private linePicker?: HTMLSelectElement;
  private campaignCommandStatus?: HTMLElement;
  private sceneCanvas: HTMLCanvasElement;
  private readonly canvasHost: HTMLElement;
  private readonly screens: Screens;
  private readonly notifications: Notifications;
  private readonly toolbar: Toolbar;
  private readonly inspector: Inspector;
  private readonly diagnosticsLog = new DiagnosticsLog();
  private readonly diagnosticsPanel: DiagnosticsPanel;
  private readonly simulation = new SimulationDriver();

  private engine!: FactoryEngine;
  private anchor!: AnchorManager;
  private readonly markerFilter = new MarkerPoseFilter(MARKER_TARGET_NAME);
  private readonly session: SessionMachine;
  private readonly placement = new PlacementController();
  private readonly factoryRenderer = new FactoryRenderer();
  private viewer: Desktop3DViewer | null = null;
  private adapter: TrackingPort | null = null;
  private mockAdapter: MockAdapter | null = null;
  private arInput: CanvasInputController | null = null;
  private arCanvas: HTMLCanvasElement | null = null;
  private arStarting = false;
  private readonly touchAim: TouchAim;
  private arAttempt = 0;
  private surfaceRequest = 0;
  private recoveryTimer = 0;
  private readonly pageEvents = new AbortController();
  private needsSurface = false;

  private repository: SaveRepository | null = null;
  private mode: AppMode = 'desktop';
  private mockMarkerOffsetActive = false;
  private tutorial: TutorialState = defaultTutorialState();
  private preferences: Preferences = defaultPreferences();
  private editTool: EditTool = { mode: 'inspect' };
  private guide?: WorkshopGuide;
  private keyboardCell?: GridPoint;
  private placementRotation: Direction = 0;
  private selectedId: string | null = null;
  private hoverCell: GridPoint | null = null;
  private pendingCell: GridPoint | null = null;
  private activeLevel = 0;
  private overview = false;
  private markerStatus: MarkerStatus = 'not-configured';
  private lastMarkerObservation: MarkerObservation | null = null;
  private bindingMode: BindingMode = 'bind';
  private bindingTimer = 0;
  private lastCorrectionAt = 0;
  private correctionDialogOpen = false;
  private lastLimitedAt = 0;
  private hasSave = false;
  private sessionStarted = false;
  private corruptRaw: string | null = null;
  private storageError: string | null = null;
  private storageWarned = false;
  private lastSaveSuccessISO: string | null = null;
  private lastPersistAt = 0;
  private lastSavedSimulationTime = -1;
  private lastAutosaveCheck = 0;
  private commandDirty = false;
  private anchorDirty = false;
  private tutorialDirty = false;
  private preferencesDirty = false;
  private saveTimer = 0;
  private tutorialHideTimer = 0;
  private starterAction?: HTMLButtonElement;
  private starterDismissed = false;
  private starterLink?: HTMLAnchorElement;
  private productionTimes: number[] = [];
  private arFrameDeltas: number[] = [];
  private lastFrameTime = 0;
  private errorRetryAction: (() => void | Promise<void>) | null = null;
  private lastDiagnosticsAt = 0;
  private disposed = false;
  private readonly raycaster = new THREE.Raycaster();
  private readonly dragNdc = new THREE.Vector2();
  private readonly dragPlane = new THREE.Plane();
  private readonly dragPoint = new THREE.Vector3();
  private readonly dragNormal = new THREE.Vector3(0, 1, 0);

  constructor(options: AppControllerOptions) {
    this.campaign = options.campaign;
    this.campaignAccess = options.campaignAccess ?? multiplayerCampaign;
    this.sceneCanvas = options.sceneCanvas;
    this.canvasHost = options.canvasHost;
    this.screens = options.screens;
    this.session = new SessionMachine((transition, accepted) => {
      this.diagnosticsLog.push(
        accepted ? 'info' : 'warn',
        'session',
        `${transition.from} -> ${transition.to}: ${transition.reason}`,
      );
    });

    const notificationsRoot = document.getElementById('notifications');
    if (!notificationsRoot) throw new Error('Missing #notifications');
    this.notifications = new Notifications(notificationsRoot);

    const toolbarRoot = document.getElementById('toolbar-root');
    const inspectorRoot = document.getElementById('inspector-root');
    if (!toolbarRoot || !inspectorRoot) throw new Error('Missing game UI roots');
    this.toolbar = new Toolbar(toolbarRoot, {
      onSelect: (type) => this.selectTool(type),
      onDeleteMode: () => this.selectDeleteMode(),
      onCancel: () => this.cancelTool(),
      onRotate: (clockwise) => this.rotateAction(clockwise),
      onConfirm: () => this.confirmPlacement(),
      onLevel: (level) => this.changeLevel(level),
      onOverview: () => this.toggleOverview(),
    });
    this.inspector = new Inspector(inspectorRoot, {
      onClose: () => this.selectBuilding(null),
      onDelete: (id) => void this.requestRemove(id),
      onMove: (id) => this.startMove(id),
      onToggle: (id, enabled) => this.dispatchCommand({ type: 'toggle', id, enabled }),
      onRotate: (id, clockwise) => this.dispatchCommand({ type: 'rotate', id, clockwise }),
      onConfigure: (command) => this.dispatchCommand(command),
      onCampaign: command => {
        if (!(this.engine instanceof CampaignFactoryEngine) || !this.canEdit()) return;
        this.trackCampaignCommand(this.engine, this.engine.dispatchCampaign(command));
      },
    });
    this.diagnosticsPanel = new DiagnosticsPanel(
      this.screens.diagnosticsDialog,
      this.screens.diagnosticsContent,
      this.screens.diagnosticsExport,
      this.screens.diagnosticsClose,
      this.diagnosticsLog,
    );

    this.loadInitialState();
    this.engine.subscribe((state) => this.onEngineState(state));
    this.touchAim = new TouchAim(this.canvasHost, (x,y) => this.aimTarget(x,y), (x,y) => this.handleCanvasTap(x,y));
    this.wireUi();
    this.configureCampaignUi();
    this.wireLifecycle();

    this.screens.aboutVersion.textContent = `${APP_VERSION} (${COMMIT_HASH})`;
    this.factoryRenderer.setReducedMotion(
      window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    );
    this.updateStartScreen();
    this.onEngineState(this.engine.state);
    if (this.tutorial.complete) this.screens.hideTutorial();
    this.syncChrome();
    this.exposeDebugApi();

    if (this.corruptRaw !== null) {
      this.showRecovery();
    } else if (FORCED_MODE === 'ar') {
      void this.startArFlow();
    } else if (FORCED_MODE === '3d') {
      window.setTimeout(() => { if (!this.disposed) this.startDesktop(); }, 30);
    }
    if (this.storageError && !this.storageWarned) {
      this.storageWarned = true;
      window.setTimeout(() => this.notifications.storageUnavailable(), 300);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    if (this.guide && this.sessionStarted) saveLessonTools(this.engine.state, this.lessonInput());
    this.disposed = true;
    window.clearTimeout(this.saveTimer);
    this.touchAim.dispose();
    this.pageEvents.abort();
    this.persistNow(false);
    if (this.engine instanceof CampaignFactoryEngine) this.engine.dispose();
    this.viewer?.dispose();
    this.endAr();
    document.removeEventListener('keydown', this.handleKeydown);
    this.factoryRenderer.dispose();
    this.toolbar.dispose();
    this.unbindPageLifecycle?.();
  }

  // ---------------------------------------------------------------- boot ----

  private loadInitialState(): void {
    const storage = createBrowserStorage();
    this.repository = new SaveRepository(storage, this.campaign && `room-factory-campaign-${this.campaign.player.id}`);
    const loaded: LoadSaveResult = this.repository.load();
    let factory: FactoryState;
    let anchor: AnchorState = { kind: 'unbound' };

    if (loaded.status === 'ok') {
      factory = loaded.save.factory;
      anchor = loaded.save.anchor;
      this.tutorial = loaded.save.tutorial;
      this.preferences = loaded.save.preferences;
      this.hasSave = true;
      this.lastSaveSuccessISO = loaded.save.savedAtISO;
    } else {
      factory = createInitialFactoryState();
      this.tutorial = defaultTutorialState();
      this.preferences = defaultPreferences();
      if (loaded.status === 'corrupt') {
        this.corruptRaw = loaded.raw;
      } else if (loaded.status === 'unavailable') {
        this.storageError = loaded.error.message;
      }
    }

    if (this.campaign) {
      this.engine = new CampaignFactoryEngine(this.campaign, this.campaignAccess);
      this.tutorial = { step: 5, complete: true };
      this.hasSave = true;
      this.corruptRaw = null;
    } else {
      this.engine = new FactoryEngine(factory);
    }
    this.anchor = this.createAnchorManager(anchor);
    this.applyPreferences();
  }

  private configureCampaignUi(): void {
    const link = document.querySelector<HTMLAnchorElement>('#campaign-link');
    const solo = document.querySelector<HTMLAnchorElement>('#solo-campaign-link');
    const training = document.querySelector<HTMLAnchorElement>('#training-campaign-link');
    if (solo) {
      solo.href = campaignUrl('map', 'solo');
      solo.hidden = !!this.campaign;
    }
    if (training) {
      training.href = campaignUrl('map', 'training');
      training.hidden = !!this.campaign;
    }
    if (link) {
      link.href = campaignUrl('map', this.campaignAccess.mode);
      link.textContent = this.campaign ? 'Штаб кампании' : 'Кампания «Промышленный рубеж»';
    }
    if (!this.campaign) return;
    document.getElementById('app')?.classList.add('campaign-workshop');
    document.title = 'Завод · Промышленный рубеж';
    this.screens.productionButton.hidden = true;
    for (const id of ['btn-new-game', 'menu-demo', 'menu-drone-demo', 'menu-production',
      'menu-export', 'menu-import', 'menu-reset', 'help-demo']) {
      const control = document.getElementById(id);
      if (control) control.hidden = true;
    }
    const menuLink = document.createElement('a');
    menuLink.className = 'menu-item';
    menuLink.href = campaignUrl('map', this.campaignAccess.mode);
    menuLink.textContent = 'Штаб кампании';
    this.screens.menuPause.before(menuLink);
    const mapLink = document.createElement('a');
    mapLink.className = 'icon-btn workshop-map-link';
    mapLink.href = campaignUrl('map', this.campaignAccess.mode);
    mapLink.textContent = 'Карта';
    this.screens.menuButton.before(mapLink);
    this.campaignCommandStatus = document.createElement('div');
    this.campaignCommandStatus.className = 'toast toast--info';
    this.campaignCommandStatus.setAttribute('role', 'status');
    this.campaignCommandStatus.textContent = this.campaignAccess.mode === 'multiplayer' ? 'Ожидает подтверждения сервера' : 'Сохраняю действие';
    this.campaignCommandStatus.hidden = true;
    document.getElementById('notifications')!.append(this.campaignCommandStatus);
    const isLesson = this.campaignAccess.mode === 'training';
    if (this.campaignAccess.mode === 'multiplayer') document.getElementById('ar-storage-note')!.textContent =
      'Завод и постройки подтверждает сервер. Привязка к столу хранится в этом браузере.';
    if (!isLesson && this.engine instanceof CampaignFactoryEngine) {
      const sync = document.createElement('div');
      sync.className = 'toast toast--info';
      sync.setAttribute('role','status');
      this.engine.onSync = text => { sync.hidden=!text; sync.textContent=text; };
      this.engine.onSync(this.engine.syncMessage);
      this.campaignCommandStatus.after(sync);
    }
    this.toolbar.setCampaignOptions(isLesson);
    this.inspector.setCampaignOptions(isLesson);
    if (!isLesson) document.querySelector('[data-testid="placement-recipe"]')!.addEventListener('change', () => this.updateLesson());
    if (!isLesson) {
      const picker = this.linePicker = document.createElement('select');
      picker.className = 'line-picker';
      picker.setAttribute('aria-label', 'Сигналы и выбор модуля на любом этаже');
      picker.onchange = () => {
        const node = this.engine.state.buildings.find(b => b.id === picker.value);
        picker.selectedIndex = 0;
        if (!node || !this.canEdit()) return;
        this.changeLevel(node.level ?? 0);
        this.selectBuilding(node.id);
      };
      this.screens.gameUi.append(picker);
      this.screens.tutorial.classList.add('starter-guide');
      const action = this.starterAction = document.createElement('button');
      action.className = 'btn btn--small';
      action.onclick = () => this.openStarter();
      const link = this.starterLink = document.createElement('a');
      link.className = 'btn btn--small btn--primary';
      const dismiss = document.createElement('button');
      dismiss.className = 'starter-dismiss';
      dismiss.setAttribute('aria-label', 'Скрыть подсказку до следующего открытия завода');
      dismiss.textContent = '✕';
      dismiss.onclick = () => {
        this.starterDismissed = true;
        this.factoryRenderer.setStarterHint(undefined);
        this.screens.hideTutorial();
      };
      this.screens.tutorial.querySelector('.tutorial__head')!.append(dismiss);
      this.screens.tutorial.append(action, link);
    }
    if (isLesson) {
      document.getElementById('app')!.classList.add('training-workshop');
      this.screens.pauseButton.hidden = this.screens.menuPause.hidden = true;
      mapLink.dataset.testid = 'lesson-map';
      this.factoryRenderer.enableLessonArrows();
      this.guide = new WorkshopGuide(this.screens, cell => {
        const { x, z } = cellCenterLocal(cell.x, cell.z);
        const scale = this.engine.state.cellSizeMeters;
        this.viewer?.frameLesson(x * scale, z * scale, true);
        this.keyboardCell = cell;
        this.factoryRenderer.setLessonCell(cell, this.editTool.mode === 'place' &&
          ['extractor', 'conveyor'].includes(this.editTool.buildingType) ? this.placementRotation : undefined);
      });
    }
  }

  private createAnchorManager(state: AnchorState): AnchorManager {
    return new AnchorManager(state, {
      markerName: MARKER_TARGET_NAME,
      slamStatus: this.adapter?.getStatus() ?? 'unavailable',
      onAnchorChange: () => {
        this.anchorDirty = true;
        this.persistNow(false);
      },
    });
  }

  private replaceAnchor(state: AnchorState): void {
    this.anchor = this.createAnchorManager(state);
    this.anchor.setSlamStatus(this.adapter?.getStatus() ?? 'unavailable');
    this.anchorDirty = true;
    this.updateStartScreen();
  }

  private applyPreferences(): void {
    this.screens.settingsGrid.checked = this.preferences.showGrid;
    this.screens.settingsMuted.checked = this.preferences.muted;
    this.screens.settingsPerformance.value = this.preferences.performanceMode;
    this.factoryRenderer.setGridVisible(this.preferences.showGrid);
    this.viewer?.setPerformanceMode(this.preferences.performanceMode);
    if (this.adapter instanceof EightWallAdapter) this.adapter.setLowGraphics(this.preferences.performanceMode === 'low');
  }

  private wireLifecycle(): void {
    this.unbindPageLifecycle = bindPageLifecycle({
      onPersist: () => this.persistNow(false),
      onHidden: () => {
        this.simulation.reset();
        this.viewer?.stop();
        if (this.mode === 'ar' || this.arStarting) {
          this.clearHover();
          this.selectBuilding(null);
          for (const dialog of document.querySelectorAll<HTMLDialogElement>('dialog[open]')) dialog.close();
          this.endAr();
          this.session.force('PERMISSION_REQUIRED', 'suspended');
          this.screens.showGame(false);
          this.screens.showScreen('permission');
          this.screens.setPermissionStatus('Камера выключена. Запустите её снова и проверьте положение завода.');
        } else this.adapter?.pause?.();
      },
      onVisible: () => {
        this.simulation.reset();
        if (this.session.current === 'DESKTOP_3D' || this.mode === 'mock') this.viewer?.start();
        this.adapter?.resume?.();
      },
    });
  }

  private unbindPageLifecycle: (() => void) | null = null;

  // ------------------------------------------------------------- UI wiring --

  private wireUi(): void {
    document.getElementById('btn-help-game')!.addEventListener('click', () => this.screens.openDialog(this.screens.helpDialog));
    document.getElementById('help-demo')!.addEventListener('click', () => {
      this.screens.closeDialog(this.screens.helpDialog);
      void this.openFactoryDemo('towers');
    });
    document.getElementById('btn-reset-view')!.addEventListener('click', () => {
      if (this.mode === 'desktop') return this.viewer?.resetView(this.activeLevel * LEVEL_HEIGHT * this.engine.state.cellSizeMeters);
      this.clearHover();
      this.selectBuilding(null);
      if (this.boundKind()) this.beginRelocalization();
      else void this.beginFreePlacement(false);
    });
    document.getElementById('scan-surface')!.addEventListener('click', () => void this.aimSurface());
    document.getElementById('btn-demo')!.addEventListener('click', () => void this.openFactoryDemo('towers'));
    document.getElementById('menu-demo')!.addEventListener('click', () => void this.openFactoryDemo('towers'));
    document.getElementById('btn-drone-demo')!.addEventListener('click', () => void this.openFactoryDemo('drones'));
    document.getElementById('menu-drone-demo')!.addEventListener('click', () => void this.openFactoryDemo('drones'));
    this.screens.productionButton.addEventListener('click', () => this.openProduction());
    this.screens.menuProduction.addEventListener('click', () => this.openProduction());
    this.screens.productionClose.addEventListener('click', () => this.screens.closeDialog(this.screens.productionDialog));
    this.screens.start3d.addEventListener('click', () => this.startDesktop());
    this.screens.continue3d.addEventListener('click', () => this.startDesktop());
    this.screens.startAr.addEventListener('click', () => void this.startArFlow());
    this.screens.continueAr.addEventListener('click', () => void this.startArFlow());
    this.screens.newGame.addEventListener('click', () => void this.newGame());
    this.screens.how.addEventListener('click', () => this.screens.openDialog(this.screens.helpDialog));
    this.screens.settingsStart.addEventListener('click', () => this.openSettings());
    this.screens.about.addEventListener('click', () => this.screens.openDialog(this.screens.aboutDialog));

    this.screens.permissionAllow.addEventListener('click', () => void this.beginArSession());
    this.screens.permission3d.addEventListener('click', () => this.startDesktop());
    this.screens.permissionBack.addEventListener('click', () => this.campaign || this.sessionStarted ? this.startDesktop() : this.showStartScreen());

    this.screens.heightDown.addEventListener('click', () => this.adjustPlacementHeight(-0.05));
    this.screens.heightUp.addEventListener('click', () => this.adjustPlacementHeight(0.05));
    this.screens.rotateLeft.addEventListener('click', () => this.rotatePlacement(-15));
    this.screens.rotateRight.addEventListener('click', () => this.rotatePlacement(15));
    this.screens.scanScale.addEventListener('input', () => {
      const value = Number(this.screens.scanScale.value);
      this.placement.setScale(value);
      this.screens.setScaleValue(value);
      this.updatePlacementPreview();
    });
    this.screens.place.addEventListener('click', () => void this.confirmFreePlacement());
    this.screens.scan3d.addEventListener('click', () => void this.go3d());

    this.screens.openPrint.addEventListener('click', () => {
      window.open(this.screens.aboutPrintLink.href, '_blank', 'noopener');
    });
    this.screens.bindingCancel.addEventListener('click', () => this.cancelBinding());

    this.screens.reloc3d.addEventListener('click', () => void this.go3d());
    this.screens.relocTemporary.addEventListener('click', () => void this.beginTemporaryPlacement());
    this.screens.relocHelp.addEventListener('click', () => this.screens.openDialog(this.screens.helpDialog));

    this.screens.recoveryExport.addEventListener('click', () => this.exportCorruptRaw());
    this.screens.recoveryRestart.addEventListener('click', () => this.recoverFreshStart());

    this.screens.errorRetry.addEventListener('click', () => {
      const action = this.errorRetryAction;
      if (action) void action();
    });
    this.screens.error3d.addEventListener('click', () => this.startDesktop());

    this.screens.pauseButton.addEventListener('click', () => this.togglePause());
    this.screens.menuButton.addEventListener('click', () => this.openMenu());
    this.screens.bindNow.addEventListener('click', () => this.startBinding(this.boundKind() ? 'rebind' : 'bind'));

    this.screens.menuClose.addEventListener('click', () => this.screens.closeDialog(this.screens.menuDialog));
    this.screens.menuPause.addEventListener('click', () => {
      this.togglePause();
      this.screens.closeDialog(this.screens.menuDialog);
    });
    this.screens.menuSave.addEventListener('click', () => {
      this.persistNow(true);
      this.screens.closeDialog(this.screens.menuDialog);
    });
    this.screens.menuBind.addEventListener('click', () => {
      this.screens.closeDialog(this.screens.menuDialog);
      this.startBinding(this.boundKind() ? 'rebind' : 'bind');
    });
    this.screens.menuGrid.addEventListener('click', () => {
      this.preferences.showGrid = !this.preferences.showGrid;
      this.preferencesDirty = true;
      this.applyPreferences();
      this.scheduleSave();
      this.openMenu();
    });
    this.screens.menuMode3d.addEventListener('click', () => {
      this.screens.closeDialog(this.screens.menuDialog);
      void this.go3d();
    });
    this.screens.menuModeAr.addEventListener('click', () => {
      this.screens.closeDialog(this.screens.menuDialog);
      void this.startArFlow();
    });
    this.screens.menuExport.addEventListener('click', () => {
      this.screens.closeDialog(this.screens.menuDialog);
      void this.exportCurrentSave();
    });
    this.screens.menuImport.addEventListener('click', () => {
      this.screens.importFile.value = '';
      this.screens.importFile.click();
    });
    this.screens.importFile.addEventListener('change', () => {
      const file = this.screens.importFile.files?.[0];
      if (file) void this.importFile(file);
    });
    this.screens.menuDiagnostics.addEventListener('click', () => {
      this.screens.closeDialog(this.screens.menuDialog);
      this.openDiagnostics();
    });
    this.screens.menuSettings.addEventListener('click', () => {
      this.screens.closeDialog(this.screens.menuDialog);
      this.openSettings();
    });
    this.screens.menuHelp.addEventListener('click', () => {
      this.screens.closeDialog(this.screens.menuDialog);
      this.screens.openDialog(this.screens.helpDialog);
    });
    this.screens.menuReset.addEventListener('click', () => {
      this.screens.closeDialog(this.screens.menuDialog);
      void this.resetFactory();
    });
    this.screens.menuAbout.addEventListener('click', () => {
      this.screens.closeDialog(this.screens.menuDialog);
      this.screens.openDialog(this.screens.aboutDialog);
    });

    this.screens.settingsClose.addEventListener('click', () => this.screens.closeDialog(this.screens.settingsDialog));
    this.screens.settingsGrid.addEventListener('change', () => {
      this.preferences.showGrid = this.screens.settingsGrid.checked;
      this.preferencesDirty = true;
      this.applyPreferences();
      this.scheduleSave();
    });
    this.screens.settingsMuted.addEventListener('change', () => {
      this.preferences.muted = this.screens.settingsMuted.checked;
      this.preferencesDirty = true;
      this.scheduleSave();
    });
    this.screens.settingsPerformance.addEventListener('change', () => {
      this.preferences.performanceMode = this.screens.settingsPerformance.value as Preferences['performanceMode'];
      this.preferencesDirty = true;
      this.applyPreferences();
      this.scheduleSave();
    });
    this.screens.settingsScale.addEventListener('input', () => {
      if (this.campaign || this.engine.state.buildings.length > 0) return;
      const scale = Number(this.screens.settingsScale.value);
      if (!Number.isFinite(scale)) return;
      this.engine.replaceState({
        ...cloneFactoryState(this.engine.state),
        cellSizeMeters: scale / 10,
      });
      this.factoryRenderer.setCellSize(this.engine.state.cellSizeMeters);
      this.commandDirty = true;
      this.syncScaleSetting();
      this.scheduleSave();
    });
    this.screens.helpClose.addEventListener('click', () => this.screens.closeDialog(this.screens.helpDialog));
    this.screens.aboutClose.addEventListener('click', () => this.screens.closeDialog(this.screens.aboutDialog));

    document.addEventListener('room-factory:export-request', () => {
      void this.exportCurrentSave();
    });
    document.addEventListener('keydown', this.handleKeydown);

    const options = { signal: this.pageEvents.signal };
    window.addEventListener('resize', () => this.arInput?.cancel(), options);
    window.addEventListener('error', () => this.diagnosticsLog.error('window', 'Unhandled browser error'), options);
    window.addEventListener('unhandledrejection', () => this.diagnosticsLog.error('promise', 'Unhandled asynchronous error'), options);
  }

  private handleKeydown = (event: KeyboardEvent): void => {
    if (!this.sessionStarted || this.screens.gameUi.hidden || document.querySelector('dialog[open]')) return;
    const target = event.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')
    ) {
      return;
    }
    const canvasFocused = target === this.getActiveCanvas();
    if (canvasFocused && !this.guide && this.canEdit() && (this.editTool.mode === 'place' || this.editTool.mode === 'move')) {
      const direction = ['ArrowDown','ArrowRight','ArrowUp','ArrowLeft'].indexOf(event.key);
      if (direction >= 0) {
        event.preventDefault();
        const cell = neighbor(this.pendingCell ?? this.hoverCell ?? { x:4, z:4 }, direction as Direction);
        if (!isInsideGrid(cell.x, cell.z)) return;
        if (this.placementAllowed(cell)) this.previewCell(cell);
        else {
          this.clearPending();
          this.hoverCell = cell;
          this.factoryRenderer.setBuildingGhost(this.editTool.buildingType, cell, this.placementRotation, false);
          this.factoryRenderer.setHoverCell(cell, false);
          this.screens.setPlacementHint('Клетка недоступна. Выберите соседнюю стрелками.');
        }
        return;
      }
    }
    if (this.guide && canvasFocused && this.handleLessonKey(event.key)) {
      event.preventDefault();
      return;
    }
    if (event.key === 'Escape') {
      if (this.guide && this.selectedId) this.selectBuilding(null);
      if (this.editTool.mode !== 'inspect') {
        this.cancelTool();
        event.preventDefault();
      }
      return;
    }
    if (event.key === 'Enter' && target?.tagName !== 'BUTTON' && target?.tagName !== 'A') {
      this.confirmPlacement();
      event.preventDefault();
      return;
    }
    if (event.key.toLowerCase() === 'r') {
      this.rotateAction();
      event.preventDefault();
      return;
    }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      if (this.selectedId) {
        void this.requestRemove(this.selectedId);
        event.preventDefault();
      }
    }
  };

  // ------------------------------------------------------------ mode flow --

  private startDesktop(): void {
    if (this.corruptRaw !== null) {
      this.showRecovery();
      return;
    }
    this.endAr();
    this.clearHover();
    this.rememberMode('3d');
    this.sessionStarted = true;
    this.session.force('DESKTOP_3D', 'desktop mode');
    this.screens.showScreen(null);
    this.screens.showGame(true);
    this.screens.setArActions(false, false);
    this.screens.setTrackingBadge(null);
    this.screens.setModeBadge(null);
    this.screens.setDesktopHintVisible(true);
    this.screens.setPlacementHint(null);
    this.ensureViewer();
    if (this.guide) {
      this.viewer?.frameLesson();
      const draft = readLessonTools(this.engine.state);
      if (draft) {
        this.editTool = draft.tool;
        this.selectedId = draft.selected;
        if ('rotation' in draft.tool) this.placementRotation = draft.tool.rotation;
        if (draft.pending && this.placementAllowed(draft.pending)) this.pendingCell = this.hoverCell = draft.pending;
      }
    }
    this.viewer?.setControlsEnabled(true);
    this.viewer?.start();
    this.factoryRenderer.setCellSize(this.engine.state.cellSizeMeters);
    this.factoryRenderer.setWorldPose(IDENTITY_POSE);
    this.factoryRenderer.setPlacementPreview(null, true);
    this.factoryRenderer.setMarkerDebugPose(null);
    if (this.tutorial.complete) this.screens.hideTutorial();
    if (!this.tutorial.complete && this.tutorial.step === 0) {
      this.tutorial.step = 1;
      this.tutorialDirty = true;
    }
    this.syncChrome();
    this.onEngineState(this.engine.state);
    if (this.campaign && !this.guide && !this.overview) this.toggleOverview();
    this.scheduleSave();
    this.simulation.reset();
    this.diagnosticsLog.info('mode', 'desktop 3D started');
  }

  private ensureViewer(): void {
    if (this.viewer) return;
    this.viewer = new Desktop3DViewer(this.sceneCanvas, this.factoryRenderer, {
      onFrame: (delta, elapsed) => this.onRenderFrame(delta, elapsed),
      onTap: (x, y) => this.handleCanvasTap(x, y),
      onDoubleTap: (x, y) => this.handleDoubleTap(x, y),
      onBuildingGrab: (x, y) => {
        if (this.mode !== 'desktop' || this.screens.gameUi.hidden || !this.canEdit() || this.overview || this.editTool.mode === 'delete' || this.editTool.mode === 'move') return false;
        const camera = this.viewer!.getCamera();
        const viewport = this.sceneCanvas.getBoundingClientRect();
        const cell = this.editTool.mode === 'place' ? this.factoryRenderer.pickCell(x, y, camera, viewport) : null;
        const id = this.pickBuildingForEdit(x, y, camera, viewport, cell);
        if (!id) return false;
        this.startMove(id);
        return true;
      },
      onBuildingDrop: (x, y) => {
        this.handleCanvasTap(x, y);
        if (this.pendingCell) this.confirmPlacement();
        else this.cancelTool();
      },
      onBuildingCancel: () => this.cancelTool(),
      onHover: (x, y) => this.handleHover(x, y),
      onHoverEnd: () => { if (!this.pendingCell) this.clearHover(); },
    });
    this.viewer.setPerformanceMode(this.preferences.performanceMode);
    if (this.campaign) this.viewer.setIndustrialTheme();
  }

  private rememberMode(mode: 'ar' | '3d'): void {
    if (!this.campaign) return;
    const url = new URL(location.href);
    url.searchParams.set('mode', mode);
    history.replaceState(history.state, '', url);
  }

  private async startArFlow(): Promise<void> {
    if (this.corruptRaw !== null) {
      this.showRecovery();
      return;
    }
    if (this.mode === 'ar' || this.mode === 'mock' || this.arStarting || this.disposed) return;
    this.cancelTool();
    this.selectBuilding(null);
    this.rememberMode('ar');
    this.viewer?.stop();
    if (IS_MOCK_AR) {
      await this.startMockAr();
      return;
    }
    if (!isLikelyMobile()) {
      this.session.force('UNSUPPORTED', 'desktop device');
      this.showError(uiStrings.unsupportedTitle, uiStrings.unsupportedText, () =>
        void this.startArFlow(),
      );
      return;
    }
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || !supportsWebGL2()) {
      this.session.force('UNSUPPORTED', 'missing camera or webgl2');
      this.showError(uiStrings.unsupportedTitle, uiStrings.unsupportedText, () =>
        void this.startArFlow(),
      );
      return;
    }
    this.screens.showGame(false);
    this.screens.showScreen('permission');
    this.screens.setDesktopHintVisible(false);
    this.screens.setPermissionStatus('');
    this.viewer?.stop();
    this.session.transition('PERMISSION_REQUIRED', 'camera permission screen');
  }

  private async beginArSession(): Promise<void> {
    if (this.mode === 'ar' || this.arStarting || this.disposed || document.hidden) return;
    this.arStarting = true;
    const attempt = ++this.arAttempt;
    this.sessionStarted = true;
    this.destroyArCanvas();
    this.screens.setPermissionStatus(uiStrings.launchingCamera, true);
    this.session.transition('INITIALIZING', 'camera start');
    this.viewer?.stop();
    this.sceneCanvas.hidden = true;
    const canvas = document.createElement('canvas');
    canvas.id = 'ar-canvas';
    canvas.className = 'scene-canvas';
    canvas.setAttribute('aria-label', 'AR камера');
    this.canvasHost.appendChild(canvas);
    this.arCanvas = canvas;

    const adapter = new EightWallAdapter({
      markerName: MARKER_TARGET_NAME,
      onLog: (level, message) => this.diagnosticsLog.push(level, 'xr8', message),
      onError: () => { if (attempt === this.arAttempt) this.handleArRuntimeError(); },
    });
    adapter.setLowGraphics(this.preferences.performanceMode === 'low');
    this.adapter = adapter;
    this.subscribeAdapter(adapter);

    try {
      await adapter.start(canvas);
      if (attempt !== this.arAttempt) {
        await adapter.stop().catch(() => undefined);
        return;
      }
      const scene = adapter.getScene();
      if (!scene) throw new Error('XR scene is not ready');
      // Keep 3D alive until startup succeeds. Never reuse a canvas after forceContextLoss.
      if (this.viewer) {
        this.viewer.dispose();
        this.viewer = null;
        const fresh = this.sceneCanvas.cloneNode(false) as HTMLCanvasElement;
        this.sceneCanvas.replaceWith(fresh);
        this.sceneCanvas = fresh;
      }
      this.mode = 'ar';
      canvas.tabIndex = 0;
      canvas.addEventListener('webglcontextlost', () => {
        if (attempt === this.arAttempt) this.handleArRuntimeError();
      });
      this.factoryRenderer.attach(scene);
      this.factoryRenderer.setCellSize(this.engine.state.cellSizeMeters);
      this.factoryRenderer.setWorldPose(null);
      this.screens.showScreen(null);
      this.screens.showGame(false);
      this.screens.setDesktopHintVisible(false);
      this.screens.setModeBadge(null);
      this.arInput = new CanvasInputController(canvas, {
        onTap: (x, y) => this.handleCanvasTap(x, y),
        onDragMove: (x, y) => this.dragPlacement(x, y),
      });
      this.setupAnchorSession();
      this.diagnosticsLog.info('ar', 'AR session ready');
    } catch (error) {
      if (attempt !== this.arAttempt) {
        await adapter.stop().catch(() => undefined);
        return;
      }
      const normalized = error instanceof Error ? error : new Error(String(error));
      this.diagnosticsLog.error('ar', 'AR start failed');
      this.endAr();
      const denied = /камер|permission|denied|notallowed/i.test(normalized.name + normalized.message);
      this.session.force(denied ? 'CAMERA_DENIED' : 'ENGINE_ERROR', 'ar start failed');
      this.showError(
        denied ? uiStrings.cameraDeniedTitle : uiStrings.runtimeFailedTitle,
        denied ? uiStrings.permissionDenied : uiStrings.errorGeneric,
        () => void this.startArFlow(),
      );
    } finally {
      if (attempt === this.arAttempt) this.arStarting = false;
    }
  }

  private async startMockAr(): Promise<void> {
    this.arAttempt += 1;
    this.arStarting = false;
    this.destroyArCanvas();
    this.sceneCanvas.hidden = false;
    this.mode = 'mock';
    this.sessionStarted = true;
    this.mockMarkerOffsetActive = false;
    this.ensureViewer();
    this.screens.showGame(false);
    this.screens.showScreen(null);
    this.screens.setDesktopHintVisible(false);
    this.screens.setModeBadge(uiStrings.mockBadge);
    this.viewer?.setControlsEnabled(true);
    this.viewer?.start();
    this.factoryRenderer.setCellSize(this.engine.state.cellSizeMeters);
    this.factoryRenderer.setWorldPose(null);
    this.session.force('INITIALIZING', 'mock AR');
    const adapter = new MockAdapter({
      markerName: MARKER_TARGET_NAME,
      worldOffset: MOCK_ORIGIN_OFFSET,
    });
    this.adapter = adapter;
    this.mockAdapter = adapter;
    this.subscribeAdapter(adapter);
    try {
      await adapter.start(this.sceneCanvas);
      if (this.adapter !== adapter || this.disposed) return;
      this.screens.showGame(false);
      this.setupAnchorSession();
      this.diagnosticsLog.info('mock', 'Mock AR session started');
    } catch (error) {
      this.diagnosticsLog.error('mock', 'Mock start failed');
      this.showError(uiStrings.errorTitle, uiStrings.errorGeneric, () => this.startDesktop());
    }
  }

  private subscribeAdapter(adapter: TrackingPort): void {
    adapter.onTrackingChange((status) => { if (this.adapter === adapter) this.handleTrackingChange(status); });
    adapter.onMarkerObservation((observation) => this.handleMarkerObservation(observation));
    adapter.onMarkerLost((name) => this.handleMarkerLost(name));
    adapter.onFrame((time) => {
      if (this.mode === 'ar') this.handleArFrame(time);
    });
  }

  private setupAnchorSession(): void {
    this.needsSurface = false;
    this.markerFilter.reset();
    this.markerStatus = this.anchor.getAnchor().kind === 'marker' ? 'scanning' : 'not-configured';
    if (this.anchor.getAnchor().kind === 'marker') {
      this.session.transition('NEEDS_RELOCALIZATION', 'saved marker anchor');
      this.beginRelocalization();
    } else {
      this.session.transition('SCANNING', 'unbound factory');
      this.beginFreePlacement(false);
    }
  }

  private endAr(): void {
    this.arAttempt++;
    this.surfaceRequest++;
    this.arStarting = false;
    window.clearTimeout(this.bindingTimer);
    window.clearTimeout(this.recoveryTimer);
    const adapter = this.adapter;
    if (this.mode === 'ar') this.factoryRenderer.detach();
    this.touchAim.cancel();
    this.adapter = this.mockAdapter = null;
    this.mode = 'desktop';
    this.mockMarkerOffsetActive = false;
    this.lastMarkerObservation = null;
    this.lastFrameTime = 0;
    this.arFrameDeltas.length = 0;
    this.destroyArCanvas();
    void adapter?.stop();
    this.screens.setModeBadge(null);
    this.screens.setTrackingBadge(null);
  }

  private async go3d(): Promise<void> {
    this.persistNow(false);
    this.startDesktop();
  }

  private showStartScreen(): void {
    this.endAr();
    this.viewer?.stop();
    this.simulation.reset();
    this.screens.showScreen('start');
    this.screens.showGame(false);
    this.screens.setDesktopHintVisible(false);
    this.screens.setModeBadge(null);
    this.screens.setTrackingBadge(null);
    this.session.force('STARTING', 'home');
    this.updateStartScreen();
  }

  private showError(title: string, message: string, retry: () => void | Promise<void>): void {
    this.errorRetryAction = retry;
    this.screens.setError(title, message);
    this.screens.showGame(false);
    this.screens.showScreen('error');
  }

  private handleArRuntimeError(): void {
    if (this.mode !== 'ar') return;
    this.persistNow(false);
    this.endAr();
    this.session.force('ENGINE_ERROR', 'XR runtime error');
    this.showError(uiStrings.runtimeFailedTitle, uiStrings.errorGeneric, () => this.startArFlow());
  }

  // ------------------------------------------------------------ placement --

  private async beginFreePlacement(temporary: boolean): Promise<void> {
    this.screens.setTrackingBadge(null);
    const current = this.session.current;
    if (current === 'FREE_PLACEMENT') {
      // already previewing
    } else if (
      current === 'SCANNING' ||
      current === 'NEEDS_RELOCALIZATION' ||
      current === 'RELOCALIZING' ||
      current === 'TRACKING_LIMITED'
    ) {
      this.session.transition('FREE_PLACEMENT', 'free placement');
    } else {
      this.session.force('FREE_PLACEMENT', 'free placement');
    }
    this.needsSurface = false;
    this.anchor.beginFreePlacement();
    this.mockMarkerOffsetActive = false;
    this.clearHover();
    this.factoryRenderer.setWorldPose(null);
    this.factoryRenderer.setPlacementPreview(null, true);
    this.placement.reset();
    this.placement.setScale(
      this.engine.state.buildings.length === 0
        ? Math.min(1, Math.max(0.5, this.engine.state.cellSizeMeters / 0.1))
        : 1,
    );
    this.screens.showGame(false);
    this.screens.showScreen('scanning');
    this.screens.setDesktopHintVisible(false);
    this.screens.setScanHint(uiStrings.scanningHint);
    this.screens.setScanScaleEnabled(!this.campaign && this.engine.state.buildings.length === 0);
    this.screens.setScaleValue(this.placement.getScale());
    this.screens.scanScale.value = String(this.placement.getScale());
    this.toolbar.setEnabled(false);
    this.screens.setArActions(false, false);
    this.arInput?.setDragEnabled(true);
    this.viewer?.setControlsEnabled(false);

    this.diagnosticsLog.info('placement', temporary ? 'temporary placement started' : 'free placement started');
    await this.aimSurface();
  }

  private async aimSurface(): Promise<void> {
    const camera = this.getActiveCamera();
    const canvas = this.getActiveCanvas();
    const adapter = this.adapter;
    if (!camera || !canvas || !adapter || this.session.current !== 'FREE_PLACEMENT') return;
    const request = ++this.surfaceRequest;
    this.screens.place.disabled = true;
    if (adapter.getStatus() !== 'normal') {
      this.screens.setScanHint('Медленно проведите камерой над столом. Ждём устойчивого трекинга.');
      return;
    }
    const rect = canvas.getBoundingClientRect();
    this.screens.setScanHint('Ищем опору под прицелом…');
    const hit = await adapter.tryHitTest(rect.left + rect.width / 2, rect.top + rect.height / 2).catch(() => null);
    if (request !== this.surfaceRequest || adapter !== this.adapter || this.session.current !== 'FREE_PLACEMENT'
      || adapter.getStatus() !== 'normal') return;
    if (hit && isTableSurface(hit)) {
      this.placement.setFromHitTest(hit, camera);
      this.screens.setScanHint('Проверьте контур на столе. Для другой точки наведите прицел и нажмите «Навести заново».');
    } else {
      this.placement.setFromCamera(camera);
      this.screens.setScanHint('Опора не найдена. Наведите прицел на стол заново или выставьте контур вручную.');
    }
    this.updatePlacementPreview();
    this.screens.place.disabled = false;
  }

  private adjustPlacementHeight(delta: number): void {
    this.placement.adjustHeight(delta);
    this.updatePlacementPreview();
  }

  private rotatePlacement(delta: number): void {
    this.placement.rotateByDegrees(delta);
    this.updatePlacementPreview();
  }

  private updatePlacementPreview(): void {
    const pose = this.placement.getPose();
    if (!pose) return;
    this.factoryRenderer.setPlacementPreview(pose, true);
    const meters = !this.campaign && !this.engine.state.buildings.length ? this.placement.getCellSize() : this.engine.state.cellSizeMeters;
    const size = Math.round(meters * 1000);
    document.getElementById('scan-size')!.textContent = 'Поле 10 × 10 · ' + size + ' × ' + size + ' см';
    if (!this.campaign && this.engine.state.buildings.length === 0) {
      this.factoryRenderer.setCellSize(this.placement.getCellSize());
    }
  }

  private async confirmFreePlacement(): Promise<void> {
    if (this.session.current !== 'FREE_PLACEMENT' || this.screens.place.disabled || this.adapter?.getStatus() !== 'normal') {
      this.notifications.warning(uiStrings.arEditLocked);
      return;
    }
    const pose = this.placement.getPose();
    if (!pose) {
      this.notifications.warning(uiStrings.freePlacementLocked);
      return;
    }
    if (!this.campaign && this.engine.state.buildings.length === 0) {
      const cellSize = this.placement.getCellSize();
      if (Math.abs(cellSize - this.engine.state.cellSizeMeters) > 1e-6) {
        this.engine.replaceState({
          ...cloneFactoryState(this.engine.state),
          cellSizeMeters: cellSize,
        });
      }
    }
    const temporary = this.anchor.getAnchor().kind === 'marker';
    if (temporary) {
      this.anchor.placeTemporarily(pose);
    } else {
      this.anchor.confirmFreePlacement(pose);
    }
    this.factoryRenderer.setPlacementPreview(null, true);
    this.mockMarkerOffsetActive = false;
    this.applyWorldPose(pose, false);
    this.session.transition('FREE_UNBOUND', 'factory placed');
    if (!this.tutorial.complete && this.tutorial.step === 0) {
      this.tutorial.step = 1;
      this.tutorialDirty = true;
    }
    this.screens.showScreen(null);
    this.screens.showGame(true);
    this.screens.setScanHint(uiStrings.scanningHint);
    this.viewer?.setControlsEnabled(true);
    this.arInput?.setDragEnabled(false);
    this.syncChrome();
    this.syncHud(this.engine.state);
    if (this.campaign) this.updateTutorial(this.engine.state);
    else if (this.tutorial.complete) this.screens.hideTutorial();
    else this.screens.setTutorial(this.tutorial.step, false);
    if (temporary) this.notifications.success(uiStrings.temporarySaved);
    this.persistNow(false);
    this.diagnosticsLog.info('placement', 'factory confirmed');
  }

  private async beginTemporaryPlacement(): Promise<void> {
    this.screens.setRelocStatus(uiStrings.relocationTemporary);
    await this.beginFreePlacement(true);
  }

  private dragPlacement(clientX: number, clientY: number): void {
    const pose = this.placement.getPose();
    const camera = this.getActiveCamera();
    const canvas = this.getActiveCanvas();
    if (!pose || !camera || !canvas || this.screens.place.disabled || this.adapter?.getStatus() !== 'normal') return;
    const rect = canvas.getBoundingClientRect();
    this.dragNdc.set(
      ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1,
      -((clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.dragNdc, camera);
    this.dragPlane.setFromNormalAndCoplanarPoint(
      this.dragNormal,
      new THREE.Vector3(pose.position[0], pose.position[1], pose.position[2]),
    );
    const hit = this.raycaster.ray.intersectPlane(this.dragPlane, this.dragPoint);
    if (!hit) return;
    this.placement.setPosition(hit.x, pose.position[1], hit.z);
    this.updatePlacementPreview();
  }

  // -------------------------------------------------------------- binding --

  private startBinding(mode: BindingMode): void {
    if (this.mode === 'desktop') {
      this.notifications.info(uiStrings.bindAvailableInAr);
      return;
    }
    if (
      this.session.current !== 'FREE_UNBOUND' &&
      this.session.current !== 'BOUND_TRACKING'
    ) {
      this.notifications.warning(uiStrings.freePlacementLocked);
      return;
    }
    this.clearHover();
    this.bindingMode = mode;
    this.session.transition('BINDING', mode === 'rebind' ? 'rebind marker' : 'bind marker');
    this.markerFilter.reset();
    this.markerStatus = 'scanning';
    this.lastMarkerObservation = null;
    this.screens.setBindingStatus(uiStrings.bindingSearching, 'pulse');
    this.screens.showGame(false);
    this.screens.showScreen('binding');
    this.screens.setArActions(false, this.anchor.isTemporary());
    window.clearTimeout(this.bindingTimer);
    this.bindingTimer = window.setTimeout(() => {
      if (this.session.current === 'BINDING') {
        this.screens.setBindingStatus(uiStrings.bindingFailed, 'error');
      }
    }, 30_000);
    this.diagnosticsLog.info('binding', `started (${mode})`);
  }

  private cancelBinding(): void {
    window.clearTimeout(this.bindingTimer);
    const restoreBound = this.anchor.getAnchor().kind === 'marker';
    this.session.transition(restoreBound ? 'BOUND_TRACKING' : 'FREE_UNBOUND', 'binding cancelled');
    this.screens.showScreen(null);
    this.screens.showGame(true);
    this.screens.setArActions(true, this.anchor.isTemporary());
    this.markerStatus = this.markerFilter.getStatus();
    const status = this.adapter?.getStatus();
    if (status && status !== 'normal') this.handleTrackingChange(status);
    else this.syncChrome();
  }

  private updateBindingDecision(decision: FilterDecision): void {
    if (this.session.current !== 'BINDING') return;
    if (!decision.accepted) {
      this.screens.setBindingStatus(uiStrings.bindingSearching, 'pulse');
      return;
    }
    if (decision.stable) {
      const observation = this.lastMarkerObservation;
      if (!observation) return;
      const result =
        this.bindingMode === 'rebind'
          ? this.anchor.rebindToMarker(observation)
          : this.anchor.bindToMarker(observation);
      if (result.ok) {
        window.clearTimeout(this.bindingTimer);
        this.markerStatus = 'stable';
        this.screens.setBindingStatus(uiStrings.bindingDone, 'ok');
        this.session.transition('BOUND_TRACKING', 'marker bound');
        this.mockMarkerOffsetActive = false;
        this.lastCorrectionAt = performance.now();
        this.notifications.success(uiStrings.bindingSaved);
        this.diagnosticsLog.info('binding', 'marker binding saved');
        this.bindingTimer = window.setTimeout(() => {
          if (this.session.current === 'BOUND_TRACKING') {
            this.screens.showScreen(null);
            this.screens.showGame(true);
            this.screens.setArActions(true, this.anchor.isTemporary());
            this.syncChrome();
            this.syncHud(this.engine.state);
          }
        }, 750);
      } else {
        this.screens.setBindingStatus(result.error.message, 'error');
      }
      return;
    }
    this.screens.setBindingStatus(uiStrings.bindingStabilizing, 'pulse');
  }

  private async tryRestore(observation: MarkerObservation): Promise<void> {
    if (this.adapter?.getStatus() !== 'normal') {
      this.screens.setRelocStatus(uiStrings.trackingLimitedWait, 'pulse');
      return;
    }
    const result = this.anchor.restoreFromMarker(observation);
    if (!result.ok) {
      this.screens.setRelocStatus(result.error.message, 'error');
      return;
    }
    this.markerStatus = 'stable';
    this.session.transition('BOUND_TRACKING', 'marker restored');
    this.mockMarkerOffsetActive = true;
    this.applyWorldPose(result.value, true);
    this.screens.showScreen(null);
    this.screens.showGame(true);
    this.screens.setArActions(true, false);
    this.screens.setRelocStatus(uiStrings.relocationSuccess, 'ok');
    this.notifications.success(uiStrings.relocationSuccess);
    this.lastCorrectionAt = performance.now();
    this.syncChrome();
    this.syncHud(this.engine.state);
    this.diagnosticsLog.info('anchor', 'relocalized via stable marker');
  }

  private beginRelocalization(): void {
    if (this.session.current === 'NEEDS_RELOCALIZATION') {
      this.session.transition('RELOCALIZING', 'scan marker');
    } else if (this.session.current !== 'RELOCALIZING') {
      this.session.force('RELOCALIZING', 'scan marker');
    }
    this.screens.setTrackingBadge(null);
    this.anchor.requestRelocalization();
    this.markerFilter.reset();
    this.markerStatus = 'scanning';
    this.lastMarkerObservation = null;
    this.factoryRenderer.setWorldPose(null);
    this.factoryRenderer.setPlacementPreview(null, true);
    this.factoryRenderer.setMarkerDebugPose(null);
    this.screens.showGame(false);
    this.screens.showScreen('relocalization');
    this.screens.setRelocStatus(uiStrings.relocationSearching, 'pulse');
    this.screens.setDesktopHintVisible(false);
    this.arInput?.setDragEnabled(false);
    this.diagnosticsLog.info('anchor', 'relocalization started');
  }

  // -------------------------------------------------------------- markers --

  private handleMarkerObservation(observation: MarkerObservation): void {
    if (this.adapter?.getStatus() !== 'normal' || document.hidden) return;
    this.lastMarkerObservation = observation;
    if (IS_DEBUG) this.factoryRenderer.setMarkerDebugPose(observation.poseWorld);
    const current = this.session.current;
    if (
      current !== 'BINDING' &&
      current !== 'RELOCALIZING' &&
      current !== 'NEEDS_RELOCALIZATION' &&
      current !== 'BOUND_TRACKING'
    ) {
      return;
    }
    const decision = this.markerFilter.add(observation, performance.now());
    this.markerStatus = this.markerFilter.getStatus();
    if (current === 'BINDING') {
      this.updateBindingDecision(decision);
      return;
    }
    if (current === 'RELOCALIZING' || current === 'NEEDS_RELOCALIZATION') {
      if (decision.stable) {
        void this.tryRestore(observation);
      } else if (decision.accepted && decision.samples > 2) {
        this.screens.setRelocStatus('Стабилизируем измерения…', 'pulse');
      }
      return;
    }
    if (current === 'BOUND_TRACKING' && decision.stable) {
      if (this.adapter?.getStatus() === 'normal' && this.screens.trackingBadge.textContent === uiStrings.markerLost) this.screens.setTrackingBadge(null);
      void this.applyMarkerCorrection(observation);
    }
  }

  private handleMarkerLost(name: string): void {
    if (name !== MARKER_TARGET_NAME) return;
    this.markerStatus = 'lost';
    this.markerFilter.markLost();
    if (IS_DEBUG) this.factoryRenderer.setMarkerDebugPose(null);
    this.diagnosticsLog.info('marker', 'image target lost');
    if (this.session.current === 'BINDING') {
      this.screens.setBindingStatus(uiStrings.bindingSearching, 'pulse');
    } else if (this.session.current === 'RELOCALIZING') {
      this.screens.setRelocStatus(uiStrings.relocationSearching, 'pulse');
    } else if (this.session.current === 'BOUND_TRACKING') {
      this.screens.setTrackingBadge(uiStrings.markerLost, 'info');
      window.setTimeout(() => {
        if (this.session.current === 'BOUND_TRACKING' && this.markerFilter.getStatus() !== 'stable') {
          this.screens.setTrackingBadge(null);
        }
      }, 4000);
    }
  }

  private async applyMarkerCorrection(observation: MarkerObservation): Promise<void> {
    if (this.correctionDialogOpen) return;
    if (performance.now() - this.lastCorrectionAt < 900) return;
    this.lastCorrectionAt = performance.now();
    const correction = this.anchor.applyMarkerCorrection(observation);
    if (correction.requiresConfirmation) {
      this.correctionDialogOpen = true;
      this.screens.setTrackingBadge(uiStrings.correctionBadge, 'warning');
      this.syncChrome();
      const result = await this.screens.confirm({
        title: uiStrings.largeCorrectionTitle,
        message: uiStrings.largeCorrectionBody,
        confirmLabel: uiStrings.restoreBinding,
      });
      this.correctionDialogOpen = false;
      if (this.session.current !== 'BOUND_TRACKING' || this.adapter?.getStatus() !== 'normal') return;
      if (result.confirmed) {
        this.anchor.applyMarkerCorrection(observation, true);
        this.screens.setTrackingBadge(null);
      } else {
        this.screens.setTrackingBadge(uiStrings.relocationTemporaryBadge, 'warning');
      }
      this.syncChrome();
      return;
    }
    if (correction.applied) {
      this.diagnosticsLog.info('anchor', 'small marker correction applied', {
        meters: correction.translationMeters,
        degrees: correction.angleDegrees,
      });
    }
  }

  // ------------------------------------------------------------- tracking --

  private handleTrackingChange(status: SlamStatus): void {
    this.anchor.setSlamStatus(status);
    if (this.mode === 'desktop') return;
    this.diagnosticsLog.info('tracking', `SLAM ${status}`);
    window.clearTimeout(this.recoveryTimer);
    const stage = this.session.current;
    if (status !== 'normal') {
      this.surfaceRequest++;
      if (this.correctionDialogOpen) this.screens.confirmCancel.click();
      this.markerFilter.reset();
      this.lastMarkerObservation = null;
      this.factoryRenderer.setMarkerDebugPose(null);
      this.clearHover();
      this.arInput?.cancel();
      if (stage === 'FREE_PLACEMENT') {
        this.screens.place.disabled = true;
        this.screens.setScanHint(uiStrings.trackingLimitedWait);
      } else if (stage === 'BINDING') {
        if (status === 'lost' || status === 'unavailable') {
          window.clearTimeout(this.bindingTimer);
          if (this.boundKind()) this.beginRelocalization();
          else void this.beginFreePlacement(false);
        } else this.screens.setBindingStatus(uiStrings.trackingLimitedWait, 'pulse');
      } else if (stage === 'RELOCALIZING') this.screens.setRelocStatus(uiStrings.trackingLimitedWait, 'pulse');
      else if (stage === 'BOUND_TRACKING' || stage === 'FREE_UNBOUND' || stage === 'TRACKING_LIMITED') {
        if (stage !== 'TRACKING_LIMITED') {
          this.lastLimitedAt = Date.now();
          this.session.transition('TRACKING_LIMITED', 'tracking interrupted');
        }
        if (status === 'lost' || status === 'unavailable') {
          if (this.boundKind()) this.beginRelocalization();
          else this.needsSurface = true;
        }
      }
    } else {
      this.screens.setTrackingBadge(null);
      if (stage === 'FREE_PLACEMENT') void this.aimSurface();
      if (stage === 'RELOCALIZING') this.screens.setRelocStatus(uiStrings.relocationSearching, 'pulse');
      if (stage === 'BINDING') this.screens.setBindingStatus(uiStrings.bindingSearching, 'pulse');
      if (stage === 'TRACKING_LIMITED') {
        const prolonged = Date.now() - this.lastLimitedAt > 3000;
        if (this.boundKind() && prolonged) this.beginRelocalization();
        else if (this.needsSurface || prolonged || !this.anchor.getWorldFactoryPose()) void this.beginFreePlacement(false);
        else {
          this.session.transition(this.boundKind() && !this.anchor.isTemporary() ? 'BOUND_TRACKING' : 'FREE_UNBOUND', 'tracking recovered');
          this.screens.showScreen(null);
          this.screens.showGame(true);
          this.screens.setTrackingBadge(uiStrings.trackingRecovered, 'info');
          this.recoveryTimer = window.setTimeout(() => this.screens.setTrackingBadge(null), 1900);
        }
      }
    }
    this.syncChrome();
  }

  // ---------------------------------------------------------- sim / frame --

  private handleArFrame(timeMs: number): void {
    if (this.mode !== 'ar') return;
    const delta = this.lastFrameTime > 0 ? (timeMs - this.lastFrameTime) / 1000 : 0;
    this.lastFrameTime = timeMs;
    // Keep stalls in the measured interval. Only the local simulation step is capped.
    if (delta > 0) this.arFrameDeltas.push(delta);
    if (this.arFrameDeltas.length > 90) this.arFrameDeltas.shift();
    this.onRenderFrame(Math.min(.25, Math.max(0, delta)), timeMs / 1000);
  }

  private onRenderFrame(deltaSeconds: number, elapsedSeconds: number): void {
    if (document.hidden) {
      this.simulation.reset();
      return;
    }
    this.simulation.tick(deltaSeconds, this.engine);
    this.processSimulationEvents();
    if (this.screens.productionDialog.open) this.syncProduction();
    if (this.mode !== 'desktop') {
      this.anchor.update(deltaSeconds);
      const displayPose = this.anchor.getDisplayFactoryPose();
      if (displayPose) this.applyWorldPose(displayPose);
    }
    this.factoryRenderer.updateVisuals(0, elapsedSeconds);
    this.maybeAutosave();
    this.maybeUpdateDiagnostics();
  }

  private processSimulationEvents(): void {
    const events = this.engine.consumeEvents();
    if (events.length === 0) return;
    for (const event of events) {
      if (event.type === 'part-sold') {
        this.productionTimes.push(event.at);
        this.factoryRenderer.flashSale(event.buildingId);
        if (event.totalPartsSold === 1) {
          this.diagnosticsLog.info('economy', 'first part sold');
        }
      }
    }
  }

  private onEngineState(state: Readonly<FactoryState>): void {
    const campaign = this.engine instanceof CampaignFactoryEngine ? this.engine : null;
    const policy = campaign?.policy;
    const store = campaign?.warehouse;
    this.factoryRenderer.setIndustrialEquipment(this.campaign ? policy?.machinery ?? {} : null, policy?.status?.shed,
      campaign?.ports, !!store && warehouseLoad(store) >= store.capacity, !!campaign && (!campaign.started || campaign.ended), !!this.guide);
    if (policy) this.factoryRenderer.setReservations(reservedCells(state, policy));
    else if (this.campaign) this.factoryRenderer.setReservations([]);
    this.factoryRenderer.updateFactory(state, policy?.status?.brownout);
    if (this.linePicker) {
      const faults = this.factoryRenderer.lineStatus;
      const options = state.buildings.map(b => {
        const signal = faults.get(b.id);
        const item = b.type === 'processor' ? recipeOf(b).output : b.resource;
        const name = item ? ITEM_LABELS[item] : BUILDING_SPECS[b.type].label;
        const prefix = signal ? signals[signal].slice(0,2).join(' ') + ' · ' : '';
        return { id:b.id, text:`${prefix}${name} · эт. ${(b.level ?? 0)+1} · ${b.x+1},${b.z+1}`, signal };
      }).sort((a,b) => Number(!!b.signal)-Number(!!a.signal));
      const key = JSON.stringify(options);
      this.linePicker.hidden = !options.length;
      if (this.linePicker.dataset.key !== key) {
        this.linePicker.dataset.key = key;
        this.linePicker.replaceChildren(new Option(faults.size ? `Сигналы · ${faults.size}` : 'Выбрать узел',''),
          ...options.map(o => new Option(o.text,o.id)));
      }
    }
    this.syncHud(state);
    this.syncInspector(state);
    this.updateTutorial(state);
    this.screens.setPaused(state.isPaused);
    this.toolbar.update(state, this.editTool, this.toolbarRotation());
    if (this.hoverCell && (this.editTool.mode === 'place' || this.editTool.mode === 'move')) {
      const allowed = this.placementAllowed(this.hoverCell);
      this.factoryRenderer.setHoverCell(this.hoverCell, allowed);
      this.factoryRenderer.setBuildingGhost(this.editTool.buildingType, this.hoverCell, this.placementRotation, allowed, this.editTool.mode === 'move' ? this.editTool.id : undefined);
      this.toolbar.setPending(Boolean(this.pendingCell), this.editTool.mode === 'move', allowed);
    }
  }

  private syncHud(state: Readonly<FactoryState>): void {
    const campaign = this.engine instanceof CampaignFactoryEngine ? this.engine : null;
    const energy = campaign?.policy?.status ?? getEnergyStats(state);
    const limit = state.simulationTimeSeconds;
    this.productionTimes = this.productionTimes.filter((time) => time >= limit - 60);
    const windowSeconds = Math.max(1, Math.min(60, state.simulationTimeSeconds));
    const partsPerMinute =
      state.totalPartsSold > 0 ? Math.round((this.productionTimes.length * 60) / windowSeconds) : 0;
    this.screens.setHud({
      credits: state.credits,
      supply: Number(energy.supply.toFixed(1)),
      demand: Number(energy.demand.toFixed(1)),
      partsPerMinute,
      totalParts: campaign ? factoryOutputInLastHour(campaign.policy, campaign.minute) : state.totalPartsSold,
      brownout: energy.brownout,
      paused: state.isPaused,
    });
    if (campaign) {
      const box = document.getElementById('hud-parts')?.closest('.stat');
      const label = box?.querySelector('.stat__label');
      const rateLabel = this.guide ? 'Выпуск' : 'Выпуск / ч';
      if (label && label.textContent !== rateLabel) label.textContent = rateLabel;
      box?.setAttribute('title', 'Фактические поставки на заводской склад за последние 60 игровых минут');
    }
  }

  private syncInspector(state: Readonly<FactoryState>): void {
    if (!this.selectedId) {
      this.inspector.hide();
      return;
    }
    const building = state.buildings.find((item) => item.id === this.selectedId);
    if (!building) {
      this.selectedId = null;
      this.inspector.hide();
      this.factoryRenderer.setSelectedBuilding(null);
      return;
    }
    const campaign = this.engine instanceof CampaignFactoryEngine ? this.engine : null;
    const gridLoss = campaign?.policy?.status?.brownout ?? getEnergyStats(state).brownout;
    this.inspector.show(building, gridLoss || campaign?.policy?.status?.shed?.includes(building.id) === true);
    if (campaign) this.inspector.inspectIndustrial(building, { state, signal:this.factoryRenderer.lineStatus.get(building.id), role: campaign.role, policy: campaign.policy, research: campaign.research,
      ports: campaign.ports, warehouse: campaign.warehouse, supply: this.guide ? undefined : campaign.supply,
      fleetLink: this.guide || campaign.ended ? undefined : campaignUrl('map', this.campaignAccess.mode) + '#fleet/commission',
      supplyLink: campaignUrl('map', this.campaignAccess.mode) + '#production/supply', locked: campaign.ended });
    if (campaign && !this.guide) {
      const objective = campaign.starter;
      document.querySelector('[data-inspector-port="export"]')?.classList.toggle('starter-port',
        !this.starterDismissed && objective?.station === building.id && !objective.exporting);
    }
    this.factoryRenderer.setSelectedBuilding(building.id);
  }

  private lessonInput() {
    return { selected: this.selectedId, tool: this.editTool, pending: this.pendingCell };
  }

  private updateLesson(): void {
    if (!this.sessionStarted || !(this.engine instanceof CampaignFactoryEngine)) return;
    if (!this.guide) {
      this.showStarter(this.engine);
      return;
    }
    const step = this.engine.guidance(this.lessonInput());
    if (!step) return;
    this.keyboardCell = undefined;
    this.guide.update(step, !!this.selectedId);
    this.factoryRenderer.setLessonCell(this.guide.cell, step.direction);
  }

  private handleLessonKey(key: string): boolean {
    const cell = this.keyboardCell ?? this.guide?.cell;
    const index = ['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft'].indexOf(key);
    if (index >= 0) {
      const cursor = neighbor(cell ?? this.pendingCell ?? { x: 4, z: 4 }, index as Direction);
      if (isInsideGrid(cursor.x, cursor.z)) {
        this.keyboardCell = cursor;
        this.factoryRenderer.setLessonCell(cursor, this.editTool.mode === 'place' ? this.placementRotation : undefined);
      }
      return true;
    }
    if (!cell || key !== 'Enter' || !this.canEdit()) return false;
    const tool = this.editTool;
    const block = buildingAt(this.engine.state.buildings, cell.x, cell.z);
    if (tool.mode === 'inspect') this.selectBuilding(block?.id ?? null);
    else if (tool.mode === 'delete' && block) void this.requestRemove(block.id);
    else if (this.placementAllowed(cell)) this.previewCell(cell);
    else this.notifications.warning(uiStrings.cellOccupied);
    return true;
  }

  private openStarter(): void {
    if (!(this.engine instanceof CampaignFactoryEngine) || !this.canEdit() || this.engine.pending) return;
    const starter = this.engine.starter;
    if (!starter?.cell || this.engine.ended) return;
    const { x, z, level } = starter.cell;
    this.cancelTool();
    this.changeLevel(level);
    const center = cellCenterLocal(x, z);
    const scale = this.engine.state.cellSizeMeters;
    if (this.mode === 'desktop') this.viewer?.focusStation(center.x * scale, level * LEVEL_HEIGHT * scale, center.z * scale);
    if (starter.station) {
      this.selectBuilding(starter.station);
      const port = document.querySelector<HTMLButtonElement>('[data-inspector-port="export"]')!;
      port.focus({ preventScroll: true });
      port.scrollIntoView({ block: 'nearest', behavior: 'instant' });
      return;
    }
    this.placementRotation = starterAssembly(this.engine.role).rotation;
    this.toolbar.setPlacementRecipe(this.engine.role);
    this.selectTool('processor');
    if (this.placementAllowed({ x, z })) {
      this.previewCell({ x, z });
      document.querySelector<HTMLButtonElement>('[data-testid="tool-confirm"]')?.focus({ preventScroll: true });
    } else {
      this.notifications.warning('Проверьте свободное место и стоимость станции. Можно выбрать другую клетку с подачей компонентов.');
    }
  }

  private showStarter(engine: CampaignFactoryEngine): void {
    const starter = engine.ended || this.starterDismissed ? undefined : engine.starter;
    this.factoryRenderer.setStarterHint(starter?.cell);
    const action = this.starterAction;
    const link = this.starterLink;
    if (!starter || !this.sessionStarted || !action || !link) {
      this.screens.hideTutorial();
      return;
    }
    const waiting = starter.exporting && !engine.started;
    const opened = starter.station === this.selectedId;
    const preview = !starter.station && this.pendingCell && this.editTool.mode === 'place'
      && this.editTool.buildingType === 'processor' && this.toolbar.getConfiguration('processor').recipe === engine.role;
    const detail = waiting ? 'Отгрузка включена. Производство начнётся после запуска сезона в штабе.'
      : preview ? 'Проверьте рецепт и нажмите «Установить». Можно выбрать другую клетку с подачей компонентов.'
      : opened && !starter.exporting ? 'Нажмите «Отгрузка», чтобы продукция поступала на заводской склад.' : starter.detail;
    this.screens.setWorkshopObjective(starter.title, detail);
    action.hidden = !starter.cell || !!waiting || !!preview || opened;
    action.textContent = starter.station ? starter.exporting ? 'Проверить станцию' : 'К отгрузке'
      : `Этаж ${(starter.cell?.level ?? 0) + 1} · Примерить станцию`;
    action.disabled = !this.canEdit();
    link.hidden = !starter.complete && !waiting;
    link.textContent = waiting ? 'В штаб' : 'Найти работу';
    link.href = campaignUrl('map', this.campaignAccess.mode) + (waiting ? '' : '#exchange/municipal');
  }

  private updateTutorial(state: Readonly<FactoryState>): void {
    if (this.engine instanceof CampaignFactoryEngine) {
      if (this.guide) {
        this.updateLesson();
        return;
      }
      this.showStarter(this.engine);
      return;
    }
    if (this.tutorial.complete) {
      return;
    }
    const next = firstLineStep(state, this.sessionStarted && (this.mode === 'desktop' || this.session.canEdit()));
    if (state.totalPartsSold >= 1) {
      this.tutorial = { step: 5, complete: true };
      this.tutorialDirty = true;
      this.screens.setTutorial(5, true);
      window.clearTimeout(this.tutorialHideTimer);
      this.tutorialHideTimer = window.setTimeout(() => this.screens.hideTutorial(), 6000);
      this.scheduleSave();
      return;
    }
    if (next !== this.tutorial.step) {
      this.tutorial.step = next;
      this.tutorialDirty = true;
      this.scheduleSave();
    }
    this.screens.setTutorial(this.tutorial.step, false);
  }

  private maybeAutosave(): void {
    const now = Date.now();
    if (now - this.lastAutosaveCheck < 1000) return;
    this.lastAutosaveCheck = now;
    if (now - this.lastPersistAt < AUTOSAVE_INTERVAL_MS) return;
    if (
      this.engine.state.simulationTimeSeconds !== this.lastSavedSimulationTime ||
      this.commandDirty ||
      this.anchorDirty ||
      this.tutorialDirty ||
      this.preferencesDirty
    ) {
      this.persistNow(false);
    }
  }

  private maybeUpdateDiagnostics(): void {
    if (!this.screens.diagnosticsDialog.open) return;
    const now = performance.now();
    if (now - this.lastDiagnosticsAt < 600) return;
    this.lastDiagnosticsAt = now;
    this.diagnosticsPanel.update(this.buildDiagnostics());
  }

  // ------------------------------------------------------------ edit tools --

  private selectTool(type: BuildingType): void {
    if (this.overview) this.changeLevel(this.activeLevel);
    if (!this.canEdit()) {
      this.notifications.warning(uiStrings.arEditLocked);
      return;
    }
    this.editTool = { mode: 'place', buildingType: type, rotation: this.placementRotation };
    this.selectBuilding(null);
    this.clearHover();
    this.screens.setPlacementHint(this.placementHint());
    this.toolbar.update(this.engine.state, this.editTool, this.toolbarRotation());
    if (!this.guide) this.getActiveCanvas()?.focus({preventScroll:true});
    this.updateLesson();
    this.diagnosticsLog.info('edit', `tool place ${type}`);
  }

  private selectDeleteMode(): void {
    if (!this.canEdit()) {
      this.notifications.warning(uiStrings.arEditLocked);
      return;
    }
    this.editTool = { mode: 'delete' };
    this.selectBuilding(null);
    this.screens.setPlacementHint(uiStrings.deleteHint);
    this.clearHover();
    this.toolbar.update(this.engine.state, this.editTool, this.toolbarRotation());
    this.updateLesson();
  }

  private cancelTool(): void {
    const movedId = this.editTool.mode === 'move' ? this.editTool.id : null;
    this.editTool = { mode: 'inspect' };
    this.screens.setPlacementHint(null);
    this.clearHover();
    this.toolbar.update(this.engine.state, this.editTool, this.toolbarRotation());
    this.updateLesson();
    if (movedId) this.selectBuilding(movedId);
  }

  private clearHover(): void {
    this.touchAim.cancel();
    this.pendingCell = null;
    this.toolbar.setPending(false);
    this.hoverCell = null;
    this.factoryRenderer.setHoverCell(null);
    this.factoryRenderer.setBuildingGhost(null, null, this.placementRotation, false);
  }

  private rotateAction(clockwise = true): void {
    if (!this.canEdit()) return;
    if (this.editTool.mode === 'place' || this.editTool.mode === 'move') {
      this.placementRotation = nextDirection(this.placementRotation, clockwise);
      this.editTool = { ...this.editTool, rotation: this.placementRotation };
      this.toolbar.update(this.engine.state, this.editTool, this.toolbarRotation());
      this.updateLesson();
      if (this.hoverCell) {
        this.factoryRenderer.setBuildingGhost(
          this.editTool.buildingType,
          this.hoverCell,
          this.placementRotation,
          this.placementAllowed(this.hoverCell),
          this.editTool.mode === 'move' ? this.editTool.id : undefined,
        );
      }
      return;
    }
    if (this.selectedId) {
      this.dispatchCommand({ type: 'rotate', id: this.selectedId, clockwise });
    }
  }

  private selectBuilding(id: string | null): void {
    this.selectedId = id;
    if (!id) {
      this.inspector.hide();
      this.factoryRenderer.setSelectedBuilding(null);
      this.updateLesson();
      return;
    }
    const building = this.engine.state.buildings.find((item) => item.id === id);
    if (!building) {
      this.selectedId = null;
      this.inspector.hide();
      this.factoryRenderer.setSelectedBuilding(null);
      this.updateLesson();
      return;
    }
    this.clearHover();
    this.editTool = { mode: 'inspect' };
    this.screens.setPlacementHint(null);
    this.syncInspector(this.engine.state);
    this.toolbar.update(this.engine.state, this.editTool, this.toolbarRotation());
    this.updateLesson();
  }

  private aimTarget(x:number, y:number): AimTarget | null {
    if (this.screens.gameUi.hidden || this.overview || !this.canEdit()
      || (this.editTool.mode !== 'place' && this.editTool.mode !== 'move')) return null;
    const camera = this.getActiveCamera(), canvas = this.getActiveCanvas();
    if (!camera || !canvas) return null;
    const viewport = canvas.getBoundingClientRect();
    const cell = this.factoryRenderer.pickCell(x,y,camera,viewport);
    if (!cell) return null;
    return {
      cell, level:this.activeLevel, type:this.editTool.buildingType, allowed:this.placementAllowed(cell),
      project:(cx,cz)=>this.factoryRenderer.getCellScreenPoint(cx,cz,camera,viewport),
      building:(cx,cz)=>buildingAt(this.engine.state.buildings,cx,cz,this.activeLevel)?.type,
    };
  }

  private handleCanvasTap(clientX: number, clientY: number): void {
    if (this.screens.gameUi.hidden) return;
    if (this.mode !== 'desktop' && !this.canEdit()) {
      this.notifications.warning(uiStrings.arEditLocked);
      return;
    }
    if (this.mode === 'desktop' && !this.canEdit()) return;
    const camera = this.getActiveCamera();
    const canvas = this.getActiveCanvas();
    if (!camera || !canvas) return;
    const viewport = canvas.getBoundingClientRect();
    if (this.overview) {
      if (this.campaign) {
        const id = this.factoryRenderer.pickBuilding(clientX, clientY, camera, viewport);
        const building = this.engine.state.buildings.find(item => item.id === id);
        if (building) {
          this.changeLevel(building.level ?? 0);
          this.selectBuilding(building.id);
          return;
        }
      }
      this.notifications.warning('Выберите этаж стрелками слева, чтобы редактировать завод.');
      return;
    }

    if (this.editTool.mode === 'delete') {
      const id = this.factoryRenderer.pickBuilding(clientX, clientY, camera, viewport);
      if (id) void this.requestRemove(id);
      return;
    }
    if (this.editTool.mode === 'place' || this.editTool.mode === 'move') {
      const cell = this.factoryRenderer.pickCell(clientX, clientY, camera, viewport);
      if (this.editTool.mode === 'place') {
        const selected = this.pickBuildingForEdit(clientX, clientY, camera, viewport, cell);
        if (selected) { this.selectBuilding(selected); return; }
      }
      if (!cell) {
        this.clearHover();
        this.updateLesson();
        return;
      }
      if (!this.placementAllowed(cell)) {
        this.hoverCell = cell;
        this.factoryRenderer.setHoverCell(cell, false);
        this.factoryRenderer.setBuildingGhost(this.editTool.buildingType, cell, this.placementRotation, false, this.editTool.mode === 'move' ? this.editTool.id : undefined);
        this.clearPending();
        this.updateLesson();
        this.notifications.warning(this.editTool.mode === 'place' && placementPrice(this.engine.state, this.editTool.buildingType) === null ? uiStrings.notEnoughCredits : uiStrings.cellOccupied);
        return;
      }
      this.previewCell(cell);
      return;
    }
    const id = this.factoryRenderer.pickBuilding(clientX, clientY, camera, viewport);
    this.selectBuilding(id);
  }

  private previewCell(cell: GridPoint): void {
    if (this.editTool.mode !== 'place' && this.editTool.mode !== 'move') return;
    this.pendingCell = cell;
    this.hoverCell = cell;
    this.factoryRenderer.setHoverCell(cell, true);
    this.factoryRenderer.setBuildingGhost(this.editTool.buildingType, cell, this.placementRotation, true, this.editTool.mode === 'move' ? this.editTool.id : undefined);
    this.toolbar.setPending(true, this.editTool.mode === 'move');
    this.screens.setPlacementHint(`Этаж ${this.activeLevel+1} · ${cell.x+1}, ${cell.z+1} · ${this.placementHint(true)}`);
    this.updateLesson();
  }

  private handleHover(clientX: number, clientY: number): void {
    if (this.pendingCell || this.overview) return;
    if (this.mode !== 'desktop') return;
    const camera = this.getActiveCamera();
    if (!camera) return;
    const viewport = this.sceneCanvas.getBoundingClientRect();
    if (this.editTool.mode === 'place' || this.editTool.mode === 'move') {
      const cell = this.factoryRenderer.pickCell(clientX, clientY, camera, viewport);
      if (!cell) {
        this.clearHover();
        return;
      }
      const allowed = this.placementAllowed(cell);
      this.hoverCell = cell;
      this.factoryRenderer.setHoverCell(cell, allowed);
      this.factoryRenderer.setBuildingGhost(
        this.editTool.buildingType,
        cell,
        this.editTool.rotation,
        allowed,
        this.editTool.mode === 'move' ? this.editTool.id : undefined,
      );
      return;
    }
    if (this.editTool.mode === 'delete') {
      this.hoverCell = null;
      this.factoryRenderer.setBuildingGhost(null, null, this.placementRotation, false);
      const id = this.factoryRenderer.pickBuilding(clientX, clientY, camera, viewport);
      const building = id ? this.engine.state.buildings.find((b) => b.id === id) : null;
      if (building) this.factoryRenderer.setHoverCell({ x: building.x, z: building.z }, false);
      else this.factoryRenderer.setHoverCell(null);
      return;
    }
    this.clearHover();
  }

  private canEdit(): boolean {
    if (this.mode === 'desktop') return true;
    if (document.hidden || this.adapter?.getStatus() !== 'normal') return false;
    return this.session.canEdit() && !this.correctionDialogOpen;
  }

  private confirmPlacement(): void {
    if (!this.canEdit() || this.overview || !this.pendingCell || (this.editTool.mode !== 'place' && this.editTool.mode !== 'move')) return;
    const cell = this.pendingCell;
    const tool = this.editTool;
    if (tool.mode === 'move') {
      this.dispatchCommand({ type: 'move', id: tool.id, ...cell, level: this.activeLevel, rotation: this.placementRotation }, () => {
        if (this.editTool === tool && this.pendingCell === cell) this.cancelTool();
        this.notifications.success('Постройка перемещена');
      });
      return;
    }
    this.dispatchCommand({ type: 'place', buildingType: tool.buildingType, x: cell.x, z: cell.z,
      rotation: this.placementRotation, level: this.activeLevel, ...this.toolbar.getConfiguration(tool.buildingType) }, () => {
      if (this.editTool !== tool || this.pendingCell !== cell) return;
      this.clearHover();
      this.viewer?.finishLessonFocus();
      this.screens.setPlacementHint(this.placementHint());
    });
  }

  private startMove(id: string): void {
    if (!this.canEdit()) return;
    const building = this.engine.state.buildings.find(b => b.id === id);
    if (!building) return;
    this.selectBuilding(null);
    this.clearHover();
    this.placementRotation = building.rotation;
    this.editTool = { mode: 'move', id, buildingType: building.type, rotation: building.rotation };
    this.toolbar.update(this.engine.state, this.editTool, this.placementRotation);
    this.screens.setPlacementHint(uiStrings.moveHint);
    this.updateLesson();
  }

  private clearPending(): void {
    this.pendingCell = null;
    this.toolbar.setPending(false);
  }

  private pickBuildingForEdit(x: number, y: number, camera: THREE.Camera, viewport: DOMRect, cell: GridPoint | null): string | null {
    // When placing, use the same floor and occupied cells as the preview. A ray
    // can miss an open frame or hit a neighbouring machine above a free cell.
    if (!cell) return this.factoryRenderer.pickBuilding(x, y, camera, viewport);
    const buildings = this.engine.state.buildings;
    const owner = buildingAt(buildings, cell.x, cell.z, this.activeLevel);
    if (owner) return owner.id;
    const policy = this.engine instanceof CampaignFactoryEngine ? this.engine.policy : undefined;
    if (!policy) return null;
    for (const building of buildings) {
      if ((building.level ?? 0) !== this.activeLevel) continue;
      const size = EQUIPMENT[policy.machinery[building.id]?.equipment ?? 'standard'].footprint;
      if (size > 1 && footprintCells(building, size).some(p => p.x === cell.x && p.z === cell.z)) return building.id;
    }
    return null;
  }

  private placementAllowed(cell: GridPoint): boolean {
    const tool = this.editTool;
    if (tool.mode !== 'place' && tool.mode !== 'move') return false;
    const occupied = this.engine.state.buildings.some(b => b.x === cell.x && b.z === cell.z && (b.level ?? 0) === this.activeLevel && (tool.mode !== 'move' || b.id !== tool.id));
    if (occupied || (tool.mode === 'place' && placementPrice(this.engine.state, tool.buildingType) === null)) return false;
    const policy = this.engine instanceof CampaignFactoryEngine ? this.engine.policy : undefined;
    if (!policy) return true;
    if (tool.mode === 'place') return !reservedCells(this.engine.state, policy).some(
      reserved => reserved.level === this.activeLevel && reserved.x === cell.x && reserved.z === cell.z,
    );
    const candidate = cloneFactoryState(this.engine.state);
    const building = candidate.buildings.find(item => item.id === tool.id);
    if (!building) return false;
    Object.assign(building, { x: cell.x, z: cell.z, rotation: tool.rotation, level: this.activeLevel });
    return footprintFits(candidate, policy);
  }

  private placementHint(pending = false): string {
    if (this.editTool.mode === 'move') return uiStrings.moveHint;
    if (this.mode === 'desktop' && !isLikelyMobile()) return uiStrings.desktopToolHint;
    return pending ? 'Поверните модель и нажмите «Установить»' : uiStrings.toolHint;
  }

  private handleDoubleTap(clientX: number, clientY: number): void {
    if (this.mode !== 'desktop' || !this.pendingCell || document.querySelector('dialog[open]')) return;
    const camera = this.getActiveCamera();
    if (!camera) return;
    const cell = this.factoryRenderer.pickCell(clientX, clientY, camera, this.sceneCanvas.getBoundingClientRect());
    if (cell?.x === this.pendingCell.x && cell.z === this.pendingCell.z) this.confirmPlacement();
  }

  private openProduction(): void {
    this.screens.closeDialog(this.screens.menuDialog);
    this.syncProduction();
    this.screens.openDialog(this.screens.productionDialog);
  }

  private syncProduction(): void {
    this.screens.setProduction(this.engine.state, localCalendarDay(new Date()));
  }

  private async openFactoryDemo(demo: FactoryDemo): Promise<void> {
    this.screens.closeDialog(this.screens.menuDialog);
    const state = this.engine.state;
    if (state.buildings.length || state.totalPartsSold || state.production.dronesBuilt) {
      const title = demo === 'drones' ? uiStrings.droneDemo : 'Две башни';
      const result = await this.screens.confirm({
        title: 'Открыть пример?',
        message: `Пример «${title}» заменит текущий завод. Экспортируйте свой завод через меню, чтобы сохранить его отдельно.`,
        confirmLabel: 'Открыть пример',
      });
      if (!result.confirmed) return;
    }
    this.tutorial = { step: 5, complete: true };
    this.tutorialDirty = true;
    window.clearTimeout(this.tutorialHideTimer);
    this.screens.hideTutorial();
    this.productionTimes = [];
    const factory = demo === 'drones' ? createDroneDemo(state.cellSizeMeters) : createTowerDemo(state.cellSizeMeters);
    this.engine.replaceState(factory);
    const inAr = this.mode !== 'desktop' && this.sessionStarted && !this.screens.gameUi.hidden && this.canEdit();
    if (!inAr) {
      if (this.mode === 'ar') await this.go3d();
      else this.startDesktop();
    }
    this.changeLevel(0);
    this.toggleOverview();
    this.commandDirty = true;
    this.scheduleSave();
  }

  private changeLevel(level: number): void {
    if (!this.canEdit()) return;
    const moving = this.editTool.mode === 'move' ? this.editTool : null;
    this.activeLevel = Math.max(0, Math.min(MAX_LEVELS - 1, level));
    this.overview = false;
    if (moving) this.clearHover();
    else this.cancelTool();
    this.selectBuilding(null);
    this.factoryRenderer.setActiveLevel(this.activeLevel);
    this.viewer?.focusLevel(this.activeLevel * LEVEL_HEIGHT * this.engine.state.cellSizeMeters);
    this.toolbar.setLevel(this.activeLevel, false);
    if (moving) {
      this.editTool = moving;
      this.toolbar.update(this.engine.state, this.editTool, this.placementRotation);
      this.screens.setPlacementHint(uiStrings.moveHint);
    }
  }

  private toggleOverview(): void {
    if (!this.canEdit() || this.guide) return;
    if (this.overview) { this.changeLevel(this.activeLevel); return; }
    this.cancelTool(); this.selectBuilding(null); this.overview = true;
    this.factoryRenderer.setActiveLevel(this.activeLevel, true);
    const highest = Math.max(0, ...this.engine.state.buildings.map(b => b.level ?? 0));
    this.viewer?.focusLevel(highest * LEVEL_HEIGHT * this.engine.state.cellSizeMeters / 2);
    this.toolbar.setLevel(this.activeLevel, true);
    this.screens.setPlacementHint('Общий вид · выберите этаж для редактирования');
  }

  private toolbarRotation(): Direction {
    return this.engine.state.buildings.find(b => b.id === this.selectedId)?.rotation ?? this.placementRotation;
  }

  private dispatchCommand(command: FactoryCommand, onConfirmed?: () => void): void {
    if (['place', 'move', 'rotate', 'remove', 'toggle', 'configure'].includes(command.type) && !this.canEdit()) {
      this.notifications.warning(uiStrings.arEditLocked);
      return;
    }
    if (this.engine instanceof CampaignFactoryEngine) {
      this.trackCampaignCommand(this.engine, this.engine.dispatchConfirmed(command), onConfirmed);
      return;
    }
    this.handleCommandResult(this.engine.dispatch(command), onConfirmed);
  }

  private trackCampaignCommand(engine: CampaignFactoryEngine, request: Promise<ReturnType<FactoryEngine['dispatch']>>, onConfirmed?: () => void): void {
    const status = this.campaignCommandStatus;
    if (status) status.hidden = !engine.pending;
    void request.then(result => {
      if (this.disposed) return;
      if (status) status.hidden = !engine.pending;
      this.handleCommandResult(result, onConfirmed);
    });
  }

  private handleCommandResult(result: ReturnType<FactoryEngine['dispatch']>, onConfirmed?: () => void): void {
    if (!result.ok) {
      this.notifications.error(this.localizedError(result.error));
      return;
    }
    this.commandDirty = true;
    this.scheduleSave();
    this.syncChrome();
    onConfirmed?.();
    this.updateLesson();
  }

  private async requestRemove(id: string): Promise<void> {
    const building = this.engine.state.buildings.find((item) => item.id === id);
    if (!building) return;
    const needsConfirm =
      building.type === 'generator' || building.type === 'processor' || building.buffer.length > 0;
    if (needsConfirm) {
      const result = await this.screens.confirm({
        title: uiStrings.deleteTitle,
        message:
          building.purchaseSource === 'starter'
            ? uiStrings.deleteStarterBody
            : uiStrings.deleteBody,
        confirmLabel: uiStrings.deleteConfirm,
        danger: true,
      });
      if (!result.confirmed) return;
    }
    this.dispatchCommand({ type: 'remove', id }, () => {
      if (this.selectedId === id) this.selectBuilding(null);
      this.notifications.info(uiStrings.removed);
    });
  }

  private togglePause(): void {
    const next = !this.engine.state.isPaused;
    this.dispatchCommand({ type: 'pause', paused: next }, () => {
      this.screens.setPaused(next);
      this.diagnosticsLog.info('simulation', next ? 'paused' : 'resumed');
    });
  }

  // --------------------------------------------------------------- saving --

  private buildSave(): PersistedSaveV1 {
    return createPersistedSave(
      this.engine.state,
      this.anchor.getAnchor(),
      this.tutorial,
      this.preferences,
    );
  }

  private persistNow(manual: boolean): PersistedSaveV1 | null {
    if (!this.sessionStarted && !manual) return null;
    if (this.corruptRaw !== null && !this.hasSave) {
      if (manual) this.notifications.error(uiStrings.saveCorrupt);
      return null;
    }
    const repository = this.repository;
    if (!repository) return null;
    const save = this.buildSave();
    const result = repository.save(save);
    if (result.ok) {
      this.hasSave = true;
      this.lastSaveSuccessISO = save.savedAtISO;
      this.lastSavedSimulationTime = save.factory.simulationTimeSeconds;
      this.lastPersistAt = Date.now();
      this.commandDirty = false;
      this.anchorDirty = false;
      this.tutorialDirty = false;
      this.preferencesDirty = false;
      this.storageError = null;
      this.updateStartScreen();
      if (manual) this.notifications.success(uiStrings.saveOk);
      return save;
    }
    this.storageError = result.error.message;
    this.lastPersistAt = Date.now();
    this.diagnosticsLog.error('save', 'save failed');
    if (manual) {
      this.notifications.error(uiStrings.saveError, {
        label: uiStrings.exportJson,
        onClick: () => {
          void this.exportCurrentSave();
        },
      });
    } else if (!this.storageWarned) {
      this.storageWarned = true;
      this.notifications.storageUnavailable();
    }
    return save;
  }

  private scheduleSave(): void {
    window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => this.persistNow(false), COMMAND_SAVE_DEBOUNCE_MS);
  }

  private async exportCurrentSave(): Promise<void> {
    try {
      const result = await exportSaveFile(this.buildSave());
      this.notifications.success(
        result === 'shared' ? 'Файл передан через меню «Поделиться».' : 'JSON сохранения скачан.',
      );
    } catch (error) {
      this.notifications.error(`${uiStrings.saveError}: ${String(error)}`);
    }
  }

  private async importFile(file: File): Promise<void> {
    const textResult = await readFileAsText(file);
    if (!textResult.ok) {
      this.notifications.error(textResult.error.message);
      return;
    }
    const parsed = parseSaveImport(textResult.value);
    if (!parsed.ok) {
      this.notifications.error(`${uiStrings.importError}: ${parsed.error.message}`);
      return;
    }
    const confirm = await this.screens.confirm({
      title: uiStrings.importTitle,
      message: uiStrings.importWarning,
      confirmLabel: uiStrings.importJson,
      danger: true,
    });
    if (!confirm.confirmed) return;
    this.applyImportedSave(parsed.value);
    this.screens.closeDialog(this.screens.menuDialog);
    this.notifications.success(uiStrings.importOk);
  }

  private applyImportedSave(save: PersistedSaveV1): void {
    this.productionTimes = [];
    this.engine.replaceState(save.factory);
    this.replaceAnchor(save.anchor);
    this.tutorial = save.tutorial;
    this.preferences = { ...save.preferences };
    this.applyPreferences();
    this.selectedId = null;
    this.editTool = { mode: 'inspect' };
    this.factoryRenderer.setSelectedBuilding(null);
    this.factoryRenderer.setPlacementPreview(null, true);
    this.factoryRenderer.setCellSize(save.factory.cellSizeMeters);
    this.tutorialDirty = true;
    this.preferencesDirty = true;
    this.updateStartScreen();
    if (this.mode === 'desktop') {
      this.factoryRenderer.setWorldPose(IDENTITY_POSE);
      this.screens.showScreen(null);
      this.screens.showGame(true);
    } else {
      this.markerFilter.reset();
      this.lastMarkerObservation = null;
      if (save.anchor.kind === 'marker') {
        this.session.force('NEEDS_RELOCALIZATION', 'imported marker anchor');
        this.beginRelocalization();
      } else {
        this.session.force('SCANNING', 'imported unbound factory');
        void this.beginFreePlacement(false);
      }
    }
    this.persistNow(false);
    this.syncChrome();
    this.onEngineState(this.engine.state);
  }

  // --------------------------------------------------------------- menus ----

  private openMenu(): void {
    const inAr = this.mode !== 'desktop';
    this.screens.setMenuState({
      paused: this.engine.state.isPaused,
      gridVisible: this.preferences.showGrid,
      markerBound: this.anchor.getAnchor().kind === 'marker',
      inAr,
    });
    this.screens.menuBind.hidden = !inAr;
    this.screens.menuBind.disabled = !this.canEdit();
    this.screens.menuMode3d.hidden = !inAr;
    this.screens.menuModeAr.hidden = inAr;
    this.screens.openDialog(this.screens.menuDialog);
  }

  private openSettings(): void {
    this.screens.settingsGrid.checked = this.preferences.showGrid;
    this.screens.settingsMuted.checked = this.preferences.muted;
    this.screens.settingsPerformance.value = this.preferences.performanceMode;
    this.syncScaleSetting();
    this.screens.openDialog(this.screens.settingsDialog);
  }

  private syncScaleSetting(): void {
    const scale = this.engine.state.cellSizeMeters / 0.1;
    const locked = !!this.campaign || this.engine.state.buildings.length > 0;
    this.screens.settingsScale.value = String(scale);
    this.screens.settingsScaleValue.textContent = `${scale.toFixed(2)}×`;
    this.screens.settingsScale.disabled = locked;
    this.screens.settingsScaleHint.textContent = this.campaign ? 'Размер поля кампании фиксирован.' : locked
      ? uiStrings.scaleLocked
      : uiStrings.scaleFree;
  }

  private openDiagnostics(): void {
    this.lastDiagnosticsAt = 0;
    this.diagnosticsPanel.open(this.buildDiagnostics());
  }

  private async newGame(): Promise<void> {
    const result = await this.screens.confirm({
      title: uiStrings.newGameTitle,
      message: uiStrings.newGameBody,
      confirmLabel: uiStrings.newGame,
      danger: true,
    });
    if (!result.confirmed) return;
    this.productionTimes = [];
    this.engine.replaceState(createInitialFactoryState());
    this.replaceAnchor({ kind: 'unbound' });
    this.tutorial = defaultTutorialState();
    this.tutorial.step = 1;
    this.tutorialDirty = true;
    this.selectedId = null;
    this.editTool = { mode: 'inspect' };
    this.factoryRenderer.setSelectedBuilding(null);
    this.factoryRenderer.setPlacementPreview(null, true);
    this.persistNow(false);
    this.startDesktop();
  }

  private async resetFactory(): Promise<void> {
    const result = await this.screens.confirm({
      title: uiStrings.resetTitle,
      message: uiStrings.resetBody,
      confirmLabel: uiStrings.resetFactory,
      danger: true,
      extraLabel: uiStrings.resetAnchor,
    });
    if (!result.confirmed) return;
    this.productionTimes = [];
    this.engine.dispatch({ type: 'reset-factory' });
    if (result.extra) {
      const currentPose = this.anchor.getWorldFactoryPose();
      this.replaceAnchor({ kind: 'unbound' });
      if (this.mode !== 'desktop' && currentPose) {
        this.anchor.confirmFreePlacement(currentPose);
        this.session.force('FREE_UNBOUND', 'anchor reset');
      }
    }
    this.tutorial = defaultTutorialState();
    if (
      this.mode === 'desktop' ||
      this.session.current === 'FREE_UNBOUND' ||
      this.session.current === 'BOUND_TRACKING'
    ) {
      this.tutorial.step = 1;
    }
    this.tutorialDirty = true;
    this.selectedId = null;
    this.editTool = { mode: 'inspect' };
    this.factoryRenderer.setSelectedBuilding(null);
    this.factoryRenderer.setPlacementPreview(null, true);
    if (this.mode === 'desktop') {
      this.factoryRenderer.setWorldPose(IDENTITY_POSE);
    } else if (result.extra) {
      this.applyWorldPose(this.anchor.getDisplayFactoryPose());
    }
    this.persistNow(false);
    this.syncChrome();
    this.onEngineState(this.engine.state);
    this.notifications.success(uiStrings.resetOk);
    this.diagnosticsLog.info('factory', 'reset');
  }

  // --------------------------------------------------------------- recovery -

  private showRecovery(): void {
    this.screens.showGame(false);
    this.screens.showScreen('recovery');
    this.screens.setDesktopHintVisible(false);
    this.session.force('ENGINE_ERROR', 'corrupt save');
    this.diagnosticsLog.error('save', 'corrupt save detected');
  }

  private exportCorruptRaw(): void {
    const raw = this.corruptRaw ?? this.repository?.readRaw() ?? '';
    triggerDownload(
      `room-factory-corrupt-${new Date().toISOString().slice(0, 19).replaceAll(':', '-')}.json`,
      raw,
    );
  }

  private recoverFreshStart(): void {
    this.repository?.clear();
    const fresh = createInitialFactoryState();
    this.engine.replaceState(fresh);
    this.replaceAnchor({ kind: 'unbound' });
    this.tutorial = defaultTutorialState();
    this.tutorial.step = 1;
    this.tutorialDirty = true;
    this.preferences = defaultPreferences();
    this.corruptRaw = null;
    this.storageError = null;
    this.hasSave = true;
    this.applyPreferences();
    this.persistNow(false);
    this.showStartScreen();
    this.notifications.success(uiStrings.startOver);
  }

  // --------------------------------------------------------------- helpers --

  private getActiveCamera(): THREE.Camera | null {
    if (this.mode === 'ar') return this.adapter?.getCamera() ?? null;
    return this.viewer?.getCamera() ?? null;
  }

  private applyWorldPose(pose: RigidPose | null, markerRelative = this.mockMarkerOffsetActive): void {
    if (!pose) {
      this.factoryRenderer.setWorldPose(null);
      return;
    }
    if (this.mode === 'mock' && markerRelative) {
      const [ox, oy, oz] = MOCK_ORIGIN_OFFSET;
      this.factoryRenderer.setWorldPose({
        position: [pose.position[0] - ox, pose.position[1] - oy, pose.position[2] - oz],
        quaternion: pose.quaternion,
      });
      return;
    }
    this.factoryRenderer.setWorldPose(pose);
  }

  private getActiveCanvas(): HTMLCanvasElement | null {
    if (this.mode === 'ar') return this.arCanvas;
    return this.sceneCanvas;
  }

  private boundKind(): boolean {
    return this.anchor.getAnchor().kind === 'marker';
  }

  private syncChrome(): void {
    const editAllowed = this.canEdit();
    this.toolbar.setEnabled(editAllowed);
    document.getElementById('inspector-root')!.inert = !editAllowed;
    if (this.linePicker) this.linePicker.disabled = !editAllowed;
    if (this.starterAction) this.starterAction.disabled = !editAllowed;
    const placed =
      this.mode === 'desktop' ||
      this.session.current === 'FREE_UNBOUND' ||
      this.session.current === 'BOUND_TRACKING' ||
      this.session.current === 'TRACKING_LIMITED';
    this.screens.setArActions(this.mode !== 'desktop' && placed, this.anchor.isTemporary());
    this.screens.bindNow.disabled = !editAllowed;
    this.screens.bindNow.textContent = this.boundKind()
      ? uiStrings.rebindMarker
      : uiStrings.bindMarker;
    this.screens.setModeBadge(this.mode === 'mock' ? uiStrings.mockBadge : null);
    this.screens.setDesktopHintVisible(this.mode === 'desktop');
    const reset = document.getElementById('btn-reset-view')!;
    reset.title = this.mode === 'desktop' ? 'Вернуть камеру к заводу' : 'Вернуть завод на стол';
    reset.setAttribute('aria-label', reset.title);
    this.screens.setPlacementHint(
      this.editTool.mode === 'place'
        ? this.placementHint(Boolean(this.pendingCell))
        : this.editTool.mode === 'move' ? uiStrings.moveHint
        : this.editTool.mode === 'delete'
          ? uiStrings.deleteHint
          : null,
    );
    if (!editAllowed && this.mode !== 'desktop' && this.session.current === 'TRACKING_LIMITED') {
      this.screens.setTrackingBadge(uiStrings.trackingLimitedHint, 'warning');
    }
  }

  private updateStartScreen(): void {
    const bound = this.anchor?.getAnchor().kind === 'marker';
    const state = this.engine?.state;
    this.screens.setStartState({
      hasSave: this.hasSave,
      summary: state
        ? uiStrings.saveSummary(state.buildings.length, state.credits, bound)
        : '',
      markerBound: bound,
    });
  }

  private localizedError(error: DomainError): string {
    switch (error.code) {
      case 'occupied':
        return uiStrings.cellOccupied;
      case 'insufficient-credits':
        return uiStrings.notEnoughCredits;
      case 'out-of-bounds':
        return 'Клетка вне сетки.';
      case 'building-not-found':
        return 'Здание не найдено.';
      case 'slam-not-tracking':
        return uiStrings.arEditLocked;
      case 'storage-unavailable':
        return uiStrings.storageUnavailable;
      default:
        return error.message;
    }
  }

  private destroyArCanvas(): void {
    this.arInput?.dispose();
    this.arInput = null;
    if (this.arCanvas) {
      this.arCanvas.remove();
      this.arCanvas = null;
    }
    this.sceneCanvas.hidden = false;
  }

  // ------------------------------------------------------------ diagnostics -

  private buildDiagnostics(): DiagnosticsSnapshot {
    const state = this.engine.state;
    const energy = getEnergyStats(state);
    const adapter = this.adapter;
    const isEightWall = adapter instanceof EightWallAdapter;
    const viewerStats: ViewerStats | null = this.viewer?.getStats() ?? null;
    const renderStats =
      isEightWall && this.mode === 'ar'
        ? (adapter as EightWallAdapter).getRenderStats()
        : { drawCalls: viewerStats?.drawCalls ?? 0, triangles: viewerStats?.triangles ?? 0 };
    const fps =
      this.mode === 'ar'
        ? this.getArFps()
        : viewerStats?.fps ?? 0;
    const anchorState = this.anchor.getAnchor();
    const markerToFactory =
      anchorState.kind === 'marker' ? anchorState.markerToFactory : null;
    let poseTranslationErrorMeters: number | null = null;
    let poseAngleErrorDegrees: number | null = null;
    if (this.lastMarkerObservation && anchorState.kind === 'marker') {
      const expected = this.anchor.computeMarkerTarget(this.lastMarkerObservation);
      const current = this.anchor.getWorldFactoryPose();
      if (expected.ok && current) {
        poseTranslationErrorMeters = translationErrorMeters(current, expected.value);
        poseAngleErrorDegrees = angleErrorDegrees(current, expected.value);
      }
    }
    const modeLabel =
      this.mode === 'ar' ? 'AR' : this.mode === 'mock' ? 'mock' : 'desktop 3D';
    return {
      mode: modeLabel,
      sdkState:
        this.mode === 'mock'
          ? 'mock'
          : this.mode === 'ar'
            ? 'ready'
            : 'unloaded',
      sdkVersion: isEightWall ? (adapter as EightWallAdapter).getSdkVersion() : '',
      camera:
        this.mode === 'mock'
          ? 'mock'
          : isEightWall
            ? (adapter as EightWallAdapter).getCameraStatus()
            : 'unavailable',
      slam: adapter?.getStatus() ?? 'unavailable',
      markerName: MARKER_TARGET_NAME,
      markerStatus: this.markerStatus,
      anchor: this.anchor.getAnchor(),
      markerToFactory,
      worldPose: this.anchor.getDisplayFactoryPose(),
      poseTranslationErrorMeters,
      poseAngleErrorDegrees,
      fps,
      frameTimeP95: viewerStats?.frameTimeP95 ?? this.getArFrameP95(),
      drawCalls: renderStats.drawCalls,
      geometries: viewerStats?.geometries, textures: viewerStats?.textures,
      triangles: renderStats.triangles,
      visibleMeshes: this.factoryRenderer.getStats().meshes,
      buildings: state.buildings.length,
      activeItems: countItems(state),
      productionPerMinute: Math.round(
        (this.productionTimes.length * 60) / Math.max(1, Math.min(60, state.simulationTimeSeconds)),
      ),
      saveLastSuccessISO: this.lastSaveSuccessISO,
      saveSchemaVersion: state.schemaVersion,
      storageError: this.storageError ? 'Хранилище недоступно' : null,
      appVersion: APP_VERSION,
      commit: COMMIT_HASH,
      device: formatDeviceInfo(),
      factory: { credits: state.credits, totalPartsSold: state.totalPartsSold },
      extra: {
        energySupply: energy.supply,
        energyDemand: energy.demand,
        brownout: energy.brownout,
        session: this.session.current,
        bindings: this.areaCounts(state),
      },
    };
  }

  private areaCounts(state: Readonly<FactoryState>): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const building of state.buildings) {
      counts[building.type] = (counts[building.type] ?? 0) + 1;
    }
    return counts;
  }

  private getArFps(): number {
    if (this.arFrameDeltas.length === 0) return 0;
    const sum = this.arFrameDeltas.reduce((total, delta) => total + delta, 0);
    return sum > 0 ? this.arFrameDeltas.length / sum : 0;
  }

  private getArFrameP95(): number {
    if (this.arFrameDeltas.length === 0) return 0;
    const sorted = [...this.arFrameDeltas].map((d) => d * 1000).sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0;
  }

  // -------------------------------------------------------------- debug API -

  private exposeDebugApi(): void {
    if (!IS_DEBUG && !IS_MOCK_AR) return;
    const api: DebugApi = {
      getState: () => cloneFactoryState(this.engine.state),
      getAnchor: () => this.anchor.getAnchor(),
      getWorldPose: () => this.anchor.getWorldFactoryPose(),
      getDisplayPose: () => this.anchor.getDisplayFactoryPose(),
      getMode: () => this.mode,
      getSession: () => this.session.current,
      getMarkerStatus: () => this.markerStatus,
      getMarkerPose: () =>
        this.lastMarkerObservation?.poseWorld ?? this.mockAdapter?.getMarkerPose() ?? null,
      getCellScreenPoint: (x, z) => {
        const camera = this.getActiveCamera();
        const canvas = this.getActiveCanvas();
        if (!camera || !canvas) return null;
        return this.factoryRenderer.getCellScreenPoint(x, z, camera, canvas.getBoundingClientRect());
      },
      dispatch: (command) => this.engine.dispatch(command),
      save: () => this.buildSave(),
      getSave: () => this.buildSave(),
      getDiagnostics: () => this.buildDiagnostics(),
      setMarkerVisible: (visible) => this.mockAdapter?.setMarkerVisible(visible),
      setTracking: (status) => {
        this.mockAdapter?.setTrackingStatus(status);
      },
      getErrors: () => this.diagnosticsLog.all().filter((entry) => entry.level === 'error'),
    };
    window.__ROOM_FACTORY_DEBUG__ = api;
  }
}
