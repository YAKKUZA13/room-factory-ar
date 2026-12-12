import * as THREE from 'three';
import type { MachineSetup } from '../campaign/world-model';
import { LEVEL_HEIGHT, PALETTE, MAX_BUILDINGS } from '../core/constants';
import { getEnergyStats } from '../core/economy';
import { buildOccupancy, cellCenterLocal } from '../core/grid';
import { conveyorShape } from '../core/conveyor-topology';
import { lineSignals, type Signal } from '../campaign/line-signals';
import { machineRate } from '../campaign/plant';
import { LineOverlay } from './line-overlay';
import type { FactoryState, GridPoint, BuildingType, Direction } from '../core/types';
import type { RigidPose } from '../ar/tracking-port';
import { applyPoseToObject } from '../ar/transforms';
import { BuildingVisual, createVisualMaterials, disposeVisualMaterials, type VisualMaterials } from './building-factory';
import { FactoryGrid } from './factory-grid';
import { localPointOnPlane, makeRay, projectToScreen } from './picking';

export interface FactoryRendererContract {
  attach(scene: THREE.Scene): void;
  updateFactory(state: Readonly<FactoryState>, brownout?: boolean): void;
  updateVisuals(alpha: number, elapsedSeconds: number): void;
  setWorldPose(pose: RigidPose | null): void;
  setPlacementPreview(pose: RigidPose | null, allowed: boolean): void;
  pickCell(clientX: number, clientY: number, camera: THREE.Camera, viewport: DOMRect): GridPoint | null;
  pickBuilding(
    clientX: number,
    clientY: number,
    camera: THREE.Camera,
    viewport: DOMRect,
  ): string | null;
  dispose(): void;
}

const HOVER_COLOR = 0x238b9b;
const INVALID_COLOR = 0xd75f46;

export class FactoryRenderer implements FactoryRendererContract {
  readonly root = new THREE.Group();
  private readonly content = new THREE.Group();
  private readonly buildingsRoot = new THREE.Group();
  private readonly previewRoot = new THREE.Group();
  private readonly previewContent = new THREE.Group();
  private readonly previewMaterial: THREE.MeshBasicMaterial;
  private readonly previewOutline: THREE.LineSegments;
  private readonly hoverMesh: THREE.Mesh;
  private readonly reservations = new THREE.Group();
  private readonly reservationGeometry = new THREE.PlaneGeometry(0.9, 0.9);
  private readonly reservationMaterial = new THREE.MeshBasicMaterial({ color: 0xb77b38, opacity: 0.3, transparent: true, depthWrite: false });
  private readonly congestion = new THREE.InstancedMesh(new THREE.RingGeometry(0.31, 0.41, 24).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0xe59a43, opacity: 0.72, transparent: true, depthWrite: false }), MAX_BUILDINGS);
  private reservedKey = '';
  private readonly decks = new THREE.Group();
  private readonly deckTile = new THREE.InstancedMesh(new THREE.BoxGeometry(.96,.055,.96),
    new THREE.MeshStandardMaterial({ color:0x5c7073, roughness:.74, metalness:.26 }), MAX_BUILDINGS);
  private readonly deckSupports = new THREE.InstancedMesh(new THREE.BoxGeometry(.044,1,.044),
    new THREE.MeshStandardMaterial({ color:0x3e5153, roughness:.7, metalness:.3 }), MAX_BUILDINGS * 2);
  private deckKey = '';
  private readonly hoverMaterial: THREE.MeshBasicMaterial;
  private ghostVisual: BuildingVisual | null = null;
  private readonly ghostMaterials = createVisualMaterials();
  private readonly ghostColors = new Map<THREE.Material, THREE.Color>();
  private readonly selectionLine: THREE.Line;
  private readonly starterHint: THREE.LineLoop<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  private readonly lessonCell = new THREE.Mesh(new THREE.RingGeometry(0.52, 0.68, 4, 1, Math.PI / 4).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0x008870, depthTest: false, depthWrite: false, transparent: true }));
  private readonly lessonArrow = new THREE.ArrowHelper();
  private starterLevel: number | undefined;
  private readonly markerDebug = new THREE.Group();
  private readonly markerDebugMaterials: THREE.Material[] = [];
  private readonly markerDebugGeometries: THREE.BufferGeometry[] = [];
  private readonly materials: VisualMaterials;
  private readonly grid: FactoryGrid;
  private readonly visuals = new Map<string, BuildingVisual>();
  private readonly ownedLights: THREE.Light[] = [];
  private scene: THREE.Scene | null = null;
  private latestState: Readonly<FactoryState> | null = null;
  private industrial: Readonly<Record<string, MachineSetup>> | null = null;
  private readonly overlay = new LineOverlay();
  private signals = new Map<string,Signal>();
  private ports: readonly string[] = [];
  private storeFull = false;
  private halted = false;
  private lesson = false;
  private shed = new Set<string>();
  private brownout = false;
  private cellSize = 0.1;
  private selectedId: string | null = null;
  private reducedMotion = false;
  private activeLevel = 0;
  private overview = false;
  private readonly ghostArrow = new THREE.ArrowHelper(new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0.08, 0), 1.2, 0x202932, 0.3, 0.2);

  constructor() {
    this.root.name = 'factory-root';
    this.content.name = 'factory-content';
    this.buildingsRoot.name = 'factory-buildings';

    this.materials = createVisualMaterials();
    this.grid = new FactoryGrid();
    this.content.add(this.grid.group);
    for (const mesh of [this.deckTile, this.deckSupports]) {
      mesh.material.transparent = true;
      mesh.material.opacity = .35;
      mesh.material.depthWrite = false;
    }
    this.decks.add(this.deckTile, this.deckSupports);
    this.deckTile.count = this.deckSupports.count = 0;
    this.congestion.count = 0;
    this.decks.visible = false;
    this.content.add(this.buildingsRoot, this.reservations, this.decks, this.congestion, this.overlay.group);

    // Hover cell highlight.
    const hoverGeometry = new THREE.PlaneGeometry(0.94, 0.94);
    this.hoverMaterial = new THREE.MeshBasicMaterial({
      color: HOVER_COLOR,
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.hoverMesh = new THREE.Mesh(hoverGeometry, this.hoverMaterial);
    this.hoverMesh.rotation.x = -Math.PI / 2;
    this.hoverMesh.position.y = 0.02;
    this.hoverMesh.visible = false;
    this.content.add(this.hoverMesh);

    this.content.add(this.ghostArrow);
    this.ghostArrow.visible = false;

    // Selected building outline.
    const selectionPoints = [
      new THREE.Vector3(-0.47, 0.025, -0.47),
      new THREE.Vector3(0.47, 0.025, -0.47),
      new THREE.Vector3(0.47, 0.025, 0.47),
      new THREE.Vector3(-0.47, 0.025, 0.47),
      new THREE.Vector3(-0.47, 0.025, -0.47),
    ];
    const selectionGeometry = new THREE.BufferGeometry().setFromPoints(selectionPoints);
    const selectionMaterial = new THREE.LineBasicMaterial({
      color: PALETTE.light,
      transparent: true,
      opacity: 0.9,
    });
    this.selectionLine = new THREE.Line(selectionGeometry, selectionMaterial);
    this.selectionLine.visible = false;
    this.content.add(this.selectionLine);
    this.starterHint = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(-0.43, 0, -0.43), new THREE.Vector3(0.43, 0, -0.43),
      new THREE.Vector3(0.43, 0, 0.43), new THREE.Vector3(-0.43, 0, 0.43),
    ]), new THREE.LineBasicMaterial({ color: 0x228d87, transparent: true, opacity: 0.95 }));
    this.starterHint.name = 'starter-objective';
    this.starterHint.visible = false;
    this.content.add(this.starterHint, this.lessonCell, this.lessonArrow);
    this.lessonCell.visible = this.lessonArrow.visible = false;
    this.lessonCell.renderOrder = 20;
    this.lessonArrow.setColor(0x005447);
    this.lessonArrow.setLength(1.05, 0.48, 0.38);
    for (const part of [this.lessonArrow.line, this.lessonArrow.cone]) {
      Object.assign(part.material, { depthTest: false, depthWrite: false, transparent: true });
      part.renderOrder = 21;
    }

    // DEBUG-only marker axes + wire cube, shown in AR diagnostics mode.
    const axes = new THREE.AxesHelper(0.14);
    const cubeGeometry = new THREE.BoxGeometry(0.08, 0.08, 0.08);
    const cubeMaterial = new THREE.MeshBasicMaterial({
      color: 0x33b6c9,
      wireframe: true,
      transparent: true,
      opacity: 0.95,
    });
    const cube = new THREE.Mesh(cubeGeometry, cubeMaterial);
    cube.position.y = 0.04;
    this.markerDebug.add(axes, cube);
    this.markerDebug.visible = false;
    this.markerDebug.name = 'marker-debug';
    this.markerDebugGeometries.push(cubeGeometry);
    this.markerDebugMaterials.push(cubeMaterial);
    axes.traverse((object) => {
      if (object instanceof THREE.LineSegments) {
        this.markerDebugGeometries.push(object.geometry);
        if (object.material instanceof THREE.Material) {
          this.markerDebugMaterials.push(object.material);
        }
      }
    });

    this.root.add(this.content);
    this.root.visible = false;

    // Ghost placement podium.
    this.previewMaterial = new THREE.MeshBasicMaterial({
      color: HOVER_COLOR,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const ghostPlate = new THREE.Mesh(new THREE.BoxGeometry(10, 0.04, 10), this.previewMaterial);
    ghostPlate.position.y = 0.02;
    this.previewContent.add(ghostPlate);

    const outlineGeometry = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(-5, 0.05, -5),
      new THREE.Vector3(5, 0.05, -5),
      new THREE.Vector3(5, 0.05, 5),
      new THREE.Vector3(-5, 0.05, 5),
      new THREE.Vector3(-5, 0.05, -5),
    ]);
    this.previewOutline = new THREE.LineSegments(
      outlineGeometry,
      new THREE.LineBasicMaterial({ color: HOVER_COLOR, transparent: true, opacity: 0.95 }),
    );
    this.previewContent.add(this.previewOutline);
    for (let i = 0; i <= 10; i += 1) {
      const line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(-5 + i, 0.05, -5),
          new THREE.Vector3(-5 + i, 0.05, 5),
        ]),
        new THREE.LineBasicMaterial({ color: HOVER_COLOR, transparent: true, opacity: 0.2 }),
      );
      this.previewContent.add(line);
      const cross = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(-5, 0.05, -5 + i),
          new THREE.Vector3(5, 0.05, -5 + i),
        ]),
        new THREE.LineBasicMaterial({ color: HOVER_COLOR, transparent: true, opacity: 0.2 }),
      );
      this.previewContent.add(cross);
    }
    this.previewContent.scale.setScalar(this.cellSize);
    this.previewRoot.add(this.previewContent);
    this.previewRoot.visible = false;
  }

  detach(): void {
    if (this.scene) {
      this.scene.remove(this.root);
      this.scene.remove(this.previewRoot);
      this.scene.remove(this.markerDebug);
      for (const light of this.ownedLights) {
        this.scene.remove(light);
        if (light instanceof THREE.DirectionalLight) this.scene.remove(light.target);
      }
    }
    this.ownedLights.length = 0;
    this.scene = null;
  }

  attach(scene: THREE.Scene): void {
    if (this.scene === scene) return;
    this.detach();
    this.scene = scene;
    scene.add(this.root);
    scene.add(this.previewRoot);
    scene.add(this.markerDebug);
    this.ensureLights(scene);
  }

  setCellSize(cellSizeMeters: number): void {
    this.cellSize = cellSizeMeters;
    this.content.scale.setScalar(cellSizeMeters);
    this.previewContent.scale.setScalar(cellSizeMeters);
  }

  setIndustrialEquipment(machinery: Readonly<Record<string, MachineSetup>> | null, shed?: readonly string[],
    ports: readonly string[] = [], storeFull = false, halted = false, lesson = false): void {
    this.ports = ports;
    this.storeFull = storeFull;
    this.halted = halted;
    this.lesson = lesson;
    this.industrial = machinery;
    this.shed = new Set(shed);
    this.decks.visible = !!machinery && this.overview;
  }

  updateFactory(state: Readonly<FactoryState>, brownout?: boolean): void {
    this.latestState = state;
    if (state.cellSizeMeters !== this.cellSize) this.setCellSize(state.cellSizeMeters);
    this.brownout = brownout ?? getEnergyStats(state).brownout;
    if (this.industrial) this.updateDecks(state);
    this.signals = this.industrial && !this.lesson
      ? lineSignals(state, this.industrial, this.shed, this.brownout, this.ports, this.storeFull, this.halted) : new Map();
    this.updateCongestion(state);
    this.updateOverlay();

    const seen = new Set<string>();
    const occupancy = buildOccupancy(state.buildings);
    for (const building of state.buildings) {
      seen.add(building.id);
      let visual = this.visuals.get(building.id);
      if (!visual) {
        visual = new BuildingVisual(building.type, this.materials);
        visual.group.userData.buildingId = building.id;
        visual.group.position.set(...this.cellPosition(building.x, building.z));
        visual.group.rotation.y = (building.rotation * Math.PI) / 2;
        this.visuals.set(building.id, visual);
        this.buildingsRoot.add(visual.group);
      } else {
        const local = cellCenterLocal(building.x, building.z);
        if (
          Math.abs(visual.group.position.x - local.x) > 1e-6 ||
          Math.abs(visual.group.position.z - local.z) > 1e-6
        ) {
          visual.group.position.set(local.x, 0, local.z);
        }
        const rotation = (building.rotation * Math.PI) / 2;
        if (Math.abs(visual.group.rotation.y - rotation) > 1e-6) {
          visual.group.rotation.y = rotation;
        }
      }
      visual.setIndustrialAppearance(building, this.industrial ? this.industrial[building.id]?.equipment ?? 'standard' : null);
      visual.group.position.y = (building.level ?? 0) * LEVEL_HEIGHT;
      visual.setMuted(this.overview && (building.level ?? 0) > this.activeLevel);
      if (building.type === 'conveyor') {
        visual.setConveyorShape(conveyorShape(building, occupancy));
        visual.setConveyorRouting(building.conveyorRouting);
      }
      visual.group.visible = this.overview || (building.level ?? 0) === this.activeLevel;
    }

    for (const [id, visual] of this.visuals) {
      if (!seen.has(id)) {
        this.buildingsRoot.remove(visual.group);
        visual.dispose();
        this.visuals.delete(id);
      }
    }

    if (this.selectedId && !seen.has(this.selectedId)) {
      this.setSelectedBuilding(null);
    }
  }

  get lineStatus(): ReadonlyMap<string,Signal> { return this.signals; }

  private updateOverlay(): void {
    this.overlay.group.visible = !!this.industrial && !this.lesson;
    if (this.overlay.group.visible && this.latestState)
      this.overlay.update(this.latestState.buildings,this.signals,this.selectedId,this.activeLevel,this.overview);
  }

  private updateCongestion(state: Readonly<FactoryState>): void {
    const markers = this.congestion;
    markers.count = 0;
    if (!this.industrial) return;
    const matrix = new THREE.Matrix4();
    for (const building of state.buildings) {
      if (building.type !== 'conveyor' || !this.overview && (building.level ?? 0) !== this.activeLevel) continue;
      const fault = this.signals.get(building.id);
      if (fault !== 'jam' && fault !== 'wrong') continue;
      const { x, z } = cellCenterLocal(building.x, building.z);
      matrix.makeTranslation(x, (building.level ?? 0) * LEVEL_HEIGHT + 0.235, z);
      markers.setMatrixAt(markers.count++, matrix);
    }
    markers.instanceMatrix.needsUpdate = true;
    markers.computeBoundingSphere();
  }

  private updateDecks(state: Readonly<FactoryState>): void {
    const upper = state.buildings.filter(building => (building.level ?? 0) > 0);
    const key = upper.map(building => `${building.x}/${building.z}/${building.level}`).join(';');
    if (this.deckKey === key) return;
    this.deckKey = key;
    const transform = new THREE.Object3D();
    this.deckTile.count = upper.length;
    this.deckSupports.count = upper.length * 2;
    for (const [index, building] of upper.entries()) {
      const cell = cellCenterLocal(building.x, building.z);
      const y = building.level! * LEVEL_HEIGHT;
      transform.scale.set(1,1,1);
      transform.position.set(cell.x, y - .032, cell.z);
      transform.updateMatrix();
      this.deckTile.setMatrixAt(index, transform.matrix);
      const supportHeight = building.type === 'lift' ? LEVEL_HEIGHT : y;
      transform.scale.set(1,supportHeight,1);
      for (const [offset, sign] of [-1,1].entries()) {
        transform.position.set(cell.x + sign * .432, y - supportHeight / 2, cell.z - .432);
        transform.updateMatrix();
        this.deckSupports.setMatrixAt(index * 2 + offset, transform.matrix);
      }
    }
    for (const mesh of [this.deckTile, this.deckSupports]) {
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
    }
  }

  setReservations(cells: readonly (GridPoint & { level: number })[]): void {
    const key = cells.map(cell => `${cell.level},${cell.x},${cell.z}`).join('/');
    if (key === this.reservedKey) return;
    this.reservedKey = key;
    this.reservations.clear();
    for (const cell of cells) {
      const { x, z } = cellCenterLocal(cell.x, cell.z);
      const tile = new THREE.Mesh(this.reservationGeometry, this.reservationMaterial);
      tile.rotation.x = -Math.PI / 2;
      tile.position.set(x, cell.level * LEVEL_HEIGHT + 0.018, z);
      tile.userData.level = cell.level;
      tile.visible = this.overview || cell.level === this.activeLevel;
      this.reservations.add(tile);
    }
  }

  setActiveLevel(level: number, overview = false): void {
    this.activeLevel = level;
    this.overview = overview;
    this.starterHint.visible = this.starterLevel !== undefined && (overview || this.starterLevel === level);
    this.decks.visible = !!this.industrial && overview;
    for (const tile of this.reservations.children) tile.visible = overview || tile.userData.level === level;
    this.grid.group.position.y = level * LEVEL_HEIGHT;
    this.grid.group.updateMatrixWorld(true);
    this.setHoverCell(null);
    this.setBuildingGhost(null, null, 0, false);
    if (this.latestState) this.updateFactory(this.latestState, this.brownout);
  }

  enableLessonArrows(): void {
    this.ghostArrow.setLength(1.05, 0.48, 0.38);
    for (const part of [this.ghostArrow.line, this.ghostArrow.cone]) {
      Object.assign(part.material, { depthTest: false, depthWrite: false, transparent: true });
      part.renderOrder = 20;
    }
  }

  setLessonCell(cell?: GridPoint, direction?: Direction): void {
    this.lessonCell.visible = !!cell;
    this.lessonArrow.visible = !!cell && direction !== undefined;
    if (!cell) return;
    const { x, z } = cellCenterLocal(cell.x, cell.z);
    this.lessonCell.position.set(x, 0.04, z);
    if (direction !== undefined) {
      this.lessonArrow.position.copy(this.lessonCell.position);
      this.lessonArrow.setDirection(new THREE.Vector3(Math.sin(direction * Math.PI / 2), 0, Math.cos(direction * Math.PI / 2)));
    }
  }

  setStarterHint(cell: (GridPoint & { level: number }) | undefined): void {
    this.starterLevel = cell?.level;
    if (cell) {
      const { x, z } = cellCenterLocal(cell.x, cell.z);
      this.starterHint.position.set(x, cell.level * LEVEL_HEIGHT + 0.046, z);
    }
    this.starterHint.visible = !!cell && (this.overview || cell.level === this.activeLevel);
  }

  updateVisuals(_alpha: number, elapsedSeconds: number): void {
    const state = this.latestState;
    if (!state) return;
    this.congestion.material.opacity = this.reducedMotion ? 0.72 : 0.65 + 0.07 * Math.sin(elapsedSeconds * 3);
    for (const building of state.buildings) {
      const visual = this.visuals.get(building.id);
      const setup = this.industrial?.[building.id];
      const speed = setup && building.type !== 'generator'
        ? machineRate(setup.equipment,setup.speed,setup.heat) : 1;
      visual?.update(building, elapsedSeconds, this.brownout || this.shed.has(building.id), this.reducedMotion,
        state.isPaused || this.halted, setup?.wear, speed);
    }
  }

  setReducedMotion(reduced: boolean): void {
    this.reducedMotion = reduced;
  }

  setMarkerDebugPose(pose: RigidPose | null): void {
    if (!pose) {
      this.markerDebug.visible = false;
      return;
    }
    applyPoseToObject(this.markerDebug, pose);
    this.markerDebug.visible = true;
  }

  setWorldPose(pose: RigidPose | null): void {
    if (!pose) {
      this.root.visible = false;
      return;
    }
    applyPoseToObject(this.root, pose);
    this.root.visible = true;
  }

  setPlacementPreview(pose: RigidPose | null, allowed: boolean): void {
    if (!pose) {
      this.previewRoot.visible = false;
      return;
    }
    applyPoseToObject(this.previewRoot, pose);
    this.previewRoot.visible = true;
    const color = allowed ? HOVER_COLOR : INVALID_COLOR;
    this.previewMaterial.color.setHex(color);
    (this.previewOutline.material as THREE.LineBasicMaterial).color.setHex(color);
  }

  pickCell(
    clientX: number,
    clientY: number,
    camera: THREE.Camera,
    viewport: DOMRect,
  ): GridPoint | null {
    const local = localPointOnPlane(
      camera,
      clientX,
      clientY,
      viewport,
      this.grid.raycastPlane,
      this.content,
    );
    if (!local) return null;
    const x = Math.floor(local.x + 5);
    const z = Math.floor(local.z + 5);
    if (x < 0 || x >= 10 || z < 0 || z >= 10) return null;
    return { x, z };
  }

  pickBuilding(
    clientX: number,
    clientY: number,
    camera: THREE.Camera,
    viewport: DOMRect,
  ): string | null {
    if (this.visuals.size === 0) return null;
    const groups = Array.from(this.visuals.values(), (visual) => visual.group).filter(group => group.visible);
    const hits = makeRay(camera, clientX, clientY, viewport).intersectObjects(groups, true);
    for (const hit of hits) {
      let object: THREE.Object3D | null = hit.object;
      while (object) {
        if (!object.visible) break;
        const id = object.userData.buildingId;
        if (typeof id === 'string') return id;
        object = object.parent;
      }
    }
    return null;
  }

  /** Used by E2E/debug tools to click a known cell without guessing pixels. */
  getCellScreenPoint(
    x: number,
    z: number,
    camera: THREE.Camera,
    viewport: DOMRect,
  ): { x: number; y: number } | null {
    const local = cellCenterLocal(x, z);
    const point = new THREE.Vector3(local.x, this.grid.group.position.y + this.grid.raycastPlane.position.y, local.z);
    this.content.localToWorld(point);
    const projected = projectToScreen(point, camera, viewport);
    return projected.inFront ? { x: projected.x, y: projected.y } : null;
  }

  setHoverCell(cell: GridPoint | null, valid = true): void {
    if (!cell) {
      this.hoverMesh.visible = false;
      return;
    }
    const local = cellCenterLocal(cell.x, cell.z);
    this.hoverMesh.position.set(local.x, this.activeLevel * LEVEL_HEIGHT + 0.02, local.z);
    this.hoverMaterial.color.setHex(valid ? HOVER_COLOR : INVALID_COLOR);
    this.hoverMesh.visible = true;
  }

  setBuildingGhost(
    type: BuildingType | null,
    cell: GridPoint | null,
    rotation: Direction,
    allowed: boolean,
    movingId?: string,
  ): void {
    if (!type || !cell) {
      if (this.ghostVisual) this.ghostVisual.group.visible = false;
      this.ghostArrow.visible = false;
      return;
    }
    if (this.ghostVisual?.type !== type) {
      if (this.ghostVisual) {
        this.content.remove(this.ghostVisual.group);
        this.ghostVisual.dispose();
      }
      // Independent materials keep preview opacity and invalid tint off real buildings.
      for (const [material, color] of this.ghostColors) {
        if ('color' in material) (material.color as THREE.Color).copy(color);
      }
      this.ghostColors.clear();
      this.ghostVisual = new BuildingVisual(type, this.ghostMaterials);
      this.ghostVisual.group.name = 'building-placement-ghost';
      this.ghostVisual.group.traverse(object => {
        if (!(object instanceof THREE.Mesh)) return;
        for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
          material.transparent = true;
          material.opacity = Math.min(material.opacity, 0.65);
          material.depthWrite = false;
          if ('color' in material) this.ghostColors.set(material, (material.color as THREE.Color).clone());
        }
      });
      this.content.add(this.ghostVisual.group);
    }
    const heights: Record<BuildingType, number> = {
      generator: 0.55,
      extractor: 0.65,
      conveyor: 0.22,
      processor: 0.95,
      lift: LEVEL_HEIGHT,
    };
    const height = heights[type];
    const local = cellCenterLocal(cell.x, cell.z);
    this.ghostVisual.group.position.set(local.x, this.activeLevel * LEVEL_HEIGHT, local.z);
    this.ghostArrow.position.set(local.x, this.activeLevel * LEVEL_HEIGHT + height + 0.1, local.z);
    this.ghostArrow.setDirection(new THREE.Vector3(Math.sin(rotation * Math.PI / 2), 0, Math.cos(rotation * Math.PI / 2)));
    this.ghostArrow.visible = true;
    this.ghostVisual.group.rotation.y = (rotation * Math.PI) / 2;
    if (type === 'conveyor' && this.latestState) {
      const occupancy = buildOccupancy(this.latestState.buildings.filter(building => building.id !== movingId));
      const preview = { id: 'preview', type, ...cell, level: this.activeLevel, rotation, enabled: true, buffer: [], progress: 0, purchaseSource: 'starter' as const };
      occupancy.set(`${cell.x}:${cell.z}:${this.activeLevel}`, preview);
      this.ghostVisual.setConveyorShape(conveyorShape(preview, occupancy));
    }
    const color = allowed ? HOVER_COLOR : INVALID_COLOR;
    for (const [material, original] of this.ghostColors) {
      const materialColor = (material as THREE.MeshBasicMaterial).color;
      materialColor.copy(allowed ? original : new THREE.Color(INVALID_COLOR));
    }
    this.ghostArrow.setColor(color);
    this.ghostVisual.group.visible = true;
    this.ghostVisual.group.userData.allowed = allowed;
    this.ghostVisual.group.userData.buildingType = type;
  }

  setSelectedBuilding(id: string | null): void {
    const changed = this.selectedId !== id;
    this.selectedId = id;
    if (changed) this.updateOverlay();
    if (!id) {
      this.selectionLine.visible = false;
      return;
    }
    const visual = this.visuals.get(id);
    if (!visual) {
      this.selectionLine.visible = false;
      return;
    }
    this.selectionLine.position.copy(visual.group.position);
    this.selectionLine.rotation.y = visual.group.rotation.y;
    this.selectionLine.visible = true;
  }

  flashSale(buildingId: string): void {
    this.visuals.get(buildingId)?.flashSale();
  }

  setGridVisible(visible: boolean): void {
    this.grid.setGridVisible(visible);
  }

  getStats(): { buildings: number; meshes: number } {
    let meshes = 0;
    this.root.traverse((object) => {
      if (object instanceof THREE.Mesh) meshes += 1;
    });
    return { buildings: this.visuals.size, meshes };
  }

  dispose(): void {
    for (const visual of this.visuals.values()) visual.dispose();
    this.visuals.clear();
    this.buildingsRoot.clear();
    this.overlay.dispose();
    this.grid.dispose();
    disposeVisualMaterials(this.materials);
    this.reservations.clear();
    this.reservationGeometry.dispose();
    this.reservationMaterial.dispose();
    for (const mesh of [this.deckTile, this.deckSupports, this.congestion]) {
      mesh.dispose();
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
    this.hoverMesh.geometry.dispose();
    this.hoverMaterial.dispose();
    this.ghostVisual?.dispose();
    disposeVisualMaterials(this.ghostMaterials);
    this.ghostColors.clear();
    for (const object of [this.ghostArrow.line, this.ghostArrow.cone]) {
      object.geometry.dispose();
      (object.material as THREE.Material).dispose();
    }
    for (const geometry of this.markerDebugGeometries) geometry.dispose();
    for (const material of this.markerDebugMaterials) material.dispose();
    this.selectionLine.geometry.dispose();
    (this.selectionLine.material as THREE.Material).dispose();
    this.lessonCell.geometry.dispose();
    this.lessonCell.material.dispose();
    this.lessonArrow.dispose();
    this.starterHint.geometry.dispose();
    this.starterHint.material.dispose();
    this.previewRoot.traverse((object) => {
      if (object instanceof THREE.Mesh || object instanceof THREE.Line || object instanceof THREE.LineSegments) {
        object.geometry.dispose();
        const material = object.material;
        if (Array.isArray(material)) {
          for (const item of material) item.dispose();
        } else {
          material.dispose();
        }
      }
    });
    this.detach();
    this.root.clear();
    this.previewRoot.clear();
    this.previewContent.clear();
  }

  private cellPosition(x: number, z: number): [number, number, number] {
    const local = cellCenterLocal(x, z);
    return [local.x, 0, local.z];
  }

  private ensureLights(scene: THREE.Scene): void {
    const hasLight = scene.children.some((child) => (child as THREE.Light).isLight === true);
    if (hasLight) return;
    const hemisphere = new THREE.HemisphereLight(0xfff4dd, 0x2b3338, 1.6);
    hemisphere.position.set(0, 4, 0);
    const sun = new THREE.DirectionalLight(0xfff0cc, 2.1);
    sun.position.set(2.5, 4, 2.5);
    sun.castShadow = false;
    scene.add(hemisphere, sun);
    scene.add(sun.target);
    this.ownedLights.push(hemisphere, sun);
  }
}
