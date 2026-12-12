import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { FactoryRenderer } from '../render/factory-renderer';

export interface ViewerStats {
  fps: number;
  frameTimeP95: number;
  drawCalls: number;
  triangles: number;
  visibleMeshes: number;
  geometries: number;
  textures: number;
}

export interface ViewerCallbacks {
  onFrame(deltaSeconds: number, elapsedSeconds: number): void;
  onTap(clientX: number, clientY: number): void;
  onDoubleTap(clientX: number, clientY: number): void;
  onBuildingGrab(clientX: number, clientY: number): boolean;
  onBuildingDrop(clientX: number, clientY: number): void;
  onBuildingCancel(): void;
  onHover(clientX: number, clientY: number): void;
  onHoverEnd(): void;
}

export type PerformanceMode = 'auto' | 'low' | 'high';

/**
 * Standalone desktop/3D viewer. Owns its own WebGLRenderer and RAF loop; the AR
 * pipeline never uses this loop. One viewer exists per page session.
 */
export class Desktop3DViewer {
  private readonly canvas: HTMLCanvasElement;
  private readonly factoryRenderer: FactoryRenderer;
  private readonly callbacks: ViewerCallbacks;
  private readonly scene = new THREE.Scene();
  private environmentGrid?: THREE.GridHelper;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly controls: OrbitControls;
  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];
  private readonly resizeObserver: ResizeObserver;
  private rafId = 0;
  private running = false;
  private lastFrameTime = 0;
  private userInteracted = false;
  private landscape?: boolean;
  private lastTouch = -Infinity;
  private readonly initialDirection = new THREE.Vector3(0.6, 0.36, 0.72).normalize();
  private training = false;
  private lessonFocus = false;
  private readonly target = new THREE.Vector3(0, 0.14, 0);
  private fps = 0;
  private fpsFrames = 0;
  private fpsWindowStart = 0;
  private frameTimeSamples: number[] = [];
  private drawCalls = 0;
  private triangles = 0;

  private pointerDown: { id: number; x: number; y: number; time: number; moved: boolean } | null = null;
  private readonly activePointers = new Set<number>();
  private grabbedBuilding = false;
  private lastHover = 0;

  constructor(
    canvas: HTMLCanvasElement,
    factoryRenderer: FactoryRenderer,
    callbacks: ViewerCallbacks,
  ) {
    this.canvas = canvas;
    this.factoryRenderer = factoryRenderer;
    this.callbacks = callbacks;

    this.scene.background = new THREE.Color(0xbfc5ca);
    this.scene.fog = new THREE.Fog(0xbfc5ca, 5, 12);

    this.camera = new THREE.PerspectiveCamera(40, 1, 0.01, 60);
    this.camera.position.set(1.55, 1.2, 1.7);

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.target.copy(this.target);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.075;
    this.controls.minDistance = 0.45;
    this.controls.maxDistance = 5;
    this.controls.maxPolarAngle = Math.PI * 0.49;
    this.controls.screenSpacePanning = true;
    this.controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.PAN };
    this.controls.addEventListener('start', () => {
      this.userInteracted = true;
    });
    this.controls.update();

    this.buildEnvironment();
    this.factoryRenderer.attach(this.scene);

    this.canvas.style.touchAction = 'none';
    this.canvas.tabIndex = 0;
    this.canvas.setAttribute('aria-label', '3D-сцена завода');
    this.canvas.addEventListener('touchend', this.consumeLessonTap, { passive: false });
    this.canvas.addEventListener('pointerdown', this.handlePointerDown, true);
    this.canvas.addEventListener('pointerup', this.handlePointerUp);
    this.canvas.addEventListener('pointercancel', this.handlePointerCancel);
    this.canvas.addEventListener('pointermove', this.handlePointerMove);
    this.canvas.addEventListener('pointerleave', this.handlePointerLeave);
    this.canvas.addEventListener('dblclick', this.handleDoubleClick);
    this.canvas.addEventListener('contextmenu', this.handleContextMenu);
    this.canvas.addEventListener('webglcontextlost', this.handleContextLost);
    this.canvas.addEventListener('webglcontextrestored', this.handleContextRestored);

    this.resizeObserver = new ResizeObserver(() => this.resize());
    if (canvas.parentElement) this.resizeObserver.observe(canvas.parentElement);
    this.resize();
    this.frameFactory();
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.lastFrameTime = performance.now();
    this.fpsWindowStart = this.lastFrameTime;
    this.rafId = requestAnimationFrame(this.frame);
  }

  focusLevel(heightMeters: number): void {
    this.flushControlMotion();
    const offset = this.camera.position.clone().sub(this.controls.target);
    this.target.y = heightMeters + 0.14;
    this.controls.target.copy(this.target);
    this.camera.position.copy(this.target).add(offset);
    this.controls.update();
  }

  focusStation(x: number, height: number, z: number): void {
    this.flushControlMotion();
    this.target.set(x, height + 0.025, z);
    this.frameFactory(true);
  }

  frameLesson(x = 0, z = 0, close = false): void {
    this.training = true;
    this.lessonFocus = close;
    this.flushControlMotion();
    this.target.set(x, 0.02, z);
    this.resize();
    this.frameFactory(close);
  }

  finishLessonFocus(): void {
    if (this.lessonFocus) this.frameLesson();
  }

  resetView(heightMeters: number): void {
    if (this.training) return this.frameLesson();
    this.flushControlMotion();
    this.target.set(0, heightMeters + 0.14, 0);
    this.frameFactory();
  }

  private flushControlMotion(): void {
    // Consume pending damping before assigning a new camera pose, so it cannot drift afterwards.
    const damping = this.controls.enableDamping;
    this.controls.enableDamping = false;
    this.controls.update();
    this.controls.enableDamping = damping;
  }

  stop(): void {
    this.running = false;
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = 0;
  }

  setPerformanceMode(mode: PerformanceMode): void {
    const dpr = window.devicePixelRatio || 1;
    const limit = mode === 'low' ? 1 : mode === 'high' ? 2 : 1.5;
    this.renderer.setPixelRatio(Math.min(dpr, limit));
    this.resize();
  }

  setControlsEnabled(enabled: boolean): void {
    this.controls.enabled = enabled;
  }

  getCamera(): THREE.Camera {
    return this.camera;
  }

  getViewport(): DOMRect {
    return this.canvas.getBoundingClientRect();
  }

  getStats(): ViewerStats {
    let visibleMeshes = 0;
    this.scene.traverseVisible((object) => {
      if (object instanceof THREE.Mesh) visibleMeshes += 1;
    });
    return {
      fps: this.fps,
      frameTimeP95: percentile(this.frameTimeSamples, 0.95),
      drawCalls: this.drawCalls,
      ...this.renderer.info.memory,
      triangles: this.triangles,
      visibleMeshes,
    };
  }

  isRunning(): boolean {
    return this.running;
  }

  setIndustrialTheme(): void {
    this.scene.background = new THREE.Color(0x263336);
    this.scene.fog = new THREE.Fog(0x263336, 3.5, 9);
    if (this.environmentGrid) this.environmentGrid.material.opacity = .12;
  }

  dispose(): void {
    this.stop();
    this.resizeObserver.disconnect();
    this.canvas.removeEventListener('touchend', this.consumeLessonTap);
    this.canvas.removeEventListener('pointerdown', this.handlePointerDown, true);
    this.canvas.removeEventListener('pointerup', this.handlePointerUp);
    this.canvas.removeEventListener('pointercancel', this.handlePointerCancel);
    this.canvas.removeEventListener('pointermove', this.handlePointerMove);
    this.canvas.removeEventListener('pointerleave', this.handlePointerLeave);
    this.canvas.removeEventListener('dblclick', this.handleDoubleClick);
    this.canvas.removeEventListener('contextmenu', this.handleContextMenu);
    this.canvas.removeEventListener('webglcontextlost', this.handleContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.handleContextRestored);
    this.scene.remove(this.factoryRenderer.root);
    this.controls.dispose();
    for (const geometry of this.ownedGeometries) geometry.dispose();
    for (const material of this.ownedMaterials) material.dispose();
    this.scene.clear();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }

  private frame = (time: number): void => {
    if (!this.running) return;
    this.rafId = requestAnimationFrame(this.frame);
    const rawDelta = (time - this.lastFrameTime) / 1000;
    this.lastFrameTime = time;
    const delta = Math.max(0, Math.min(0.25, rawDelta));

    this.callbacks.onFrame(delta, time / 1000);
    this.controls.update();
    this.renderer.render(this.scene, this.camera);

    this.drawCalls = this.renderer.info.render.calls;
    this.triangles = this.renderer.info.render.triangles;
    this.fpsFrames += 1;
    if (time - this.fpsWindowStart >= 1000) {
      this.fps = (this.fpsFrames * 1000) / (time - this.fpsWindowStart);
      this.fpsFrames = 0;
      this.fpsWindowStart = time;
    }
    this.frameTimeSamples.push(delta * 1000);
    if (this.frameTimeSamples.length > 120) this.frameTimeSamples.shift();
  };

  private resize(): void {
    const parent = this.canvas.parentElement;
    const width = Math.max(1, parent?.clientWidth ?? window.innerWidth);
    const height = Math.max(1, parent?.clientHeight ?? window.innerHeight);
    const landscape = width > height;
    if (this.landscape !== undefined && landscape !== this.landscape) {
      this.userInteracted = false;
      this.pointerDown = null;
      this.activePointers.clear();
    }
    this.landscape = landscape;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    // Reserve space for the bottom mobile dock; keep the factory in the usable scene area.
    const offset = this.training ? (width < 700 ? 0.035 : 0.13) : (width < 700 ? 0.14 : 0.06);
    const compact = height <= 500 && landscape;
    this.camera.setViewOffset(width, height, compact ? Math.round(width * .175) : 0,
      Math.round(height * (compact ? -.03 : offset)), width, height);
    this.renderer.setSize(width, height, false);
    if (!this.userInteracted) this.frameFactory(this.lessonFocus);
  }

  /** Fits the ~1 m factory platform into the current viewport. */
  private frameFactory(close = false): void {
    const aspect = Math.max(0.2, this.camera.aspect);
    const verticalFov = (this.camera.fov * Math.PI) / 180;
    const horizontalFov = 2 * Math.atan(Math.tan(verticalFov / 2) * aspect);
    const verticalDistance = 0.68 / Math.tan(verticalFov / 2);
    const horizontalDistance = 0.68 / Math.tan(horizontalFov / 2);
    const distance = Math.min(4.6, Math.max(1.45, Math.max(verticalDistance, horizontalDistance) * 1.12));
    if (this.training || close) {
      const radius = close ? 0.32 : Math.max(0.56, 0.85 * Math.min(aspect, 1));
      const fit = radius / (Math.min(1, aspect) * Math.tan(verticalFov / 2));
      this.camera.position.copy(this.target).addScaledVector(new THREE.Vector3(0, 0.88, 0.47).normalize(), fit);
    } else if (aspect < .8 || this.canvas.clientHeight <= 500) {
      const fit = (this.canvas.clientHeight <= 500 ? .71 : .60) / (Math.min(1,aspect)*Math.tan(verticalFov/2));
      this.camera.position.copy(this.target).addScaledVector(new THREE.Vector3(.06,.91,.41).normalize(), fit);
    } else this.camera.position.copy(this.target).addScaledVector(this.initialDirection, distance);
    this.controls.target.copy(this.target);
    this.controls.update();
  }

  private buildEnvironment(): void {
    const grid = new THREE.GridHelper(12, 60, 0xa1abb4, 0xb3bdc5);
    grid.position.y = -0.018;
    grid.material.transparent = true;
    grid.material.opacity = 0.3;
    this.scene.add(grid);
    this.environmentGrid = grid;
    this.ownedGeometries.push(grid.geometry);
    this.ownedMaterials.push(grid.material);

    const hemisphere = new THREE.HemisphereLight(0xf2f5f7, 0x788591, 1.35);
    const key = new THREE.DirectionalLight(0xffffff, 1.9);
    key.position.set(2.4, 4, 2.2);
    key.castShadow = false;
    const fill = new THREE.DirectionalLight(0xaac1d2, 0.55);
    fill.position.set(-2.5, 1.8, -2.2);
    this.scene.add(hemisphere, key, fill);
  }

  // pointerup already handled the tap. A compatibility click can hit a button
  // in the inspector which just opened beneath the finger.
  private consumeLessonTap = (event: TouchEvent): void => {
    if (event.cancelable) event.preventDefault();
  };

  private handlePointerDown = (event: PointerEvent): void => {
    this.canvas.focus({ preventScroll: true });
    if (event.pointerType !== 'mouse') this.lastTouch = performance.now();
    this.activePointers.add(event.pointerId);
    if (this.activePointers.size > 1) { this.pointerDown = null; return; }
    if (event.button !== 0) return;
    this.pointerDown = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      time: performance.now(),
      moved: false,
    };
    if (event.pointerType === 'mouse' && this.controls.enabled && this.callbacks.onBuildingGrab(event.clientX, event.clientY)) {
      this.flushControlMotion();
      this.grabbedBuilding = true;
      this.controls.enabled = false;
      this.canvas.setPointerCapture(event.pointerId);
    }
  };

  private handlePointerUp = (event: PointerEvent): void => {
    this.activePointers.delete(event.pointerId);
    const start = this.pointerDown;
    this.pointerDown = null;
    if (event.defaultPrevented || !start || start.id !== event.pointerId) return;
    if (this.grabbedBuilding) {
      this.grabbedBuilding = false;
      this.controls.enabled = true;
      if (start.moved) {
        this.callbacks.onBuildingDrop(event.clientX, event.clientY);
        return;
      }
      // Cancelling the grab already selects its owner. A second raycast here
      // could immediately clear that selection on a gap in the mesh.
      this.callbacks.onBuildingCancel();
      return;
    }
    const distance = Math.hypot(event.clientX - start.x, event.clientY - start.y);
    const duration = performance.now() - start.time;
    if (!start.moved && distance < 6 && duration < 700) {
      this.callbacks.onTap(event.clientX, event.clientY);
    }
  };

  private handlePointerCancel = (event: PointerEvent): void => {
    this.activePointers.delete(event.pointerId);
    this.pointerDown = null;
    if (this.grabbedBuilding) {
      this.grabbedBuilding = false;
      this.controls.enabled = true;
      this.callbacks.onBuildingCancel();
    }
  };

  private handlePointerMove = (event: PointerEvent): void => {
    if (this.pointerDown && Math.hypot(event.clientX - this.pointerDown.x, event.clientY - this.pointerDown.y) >= 6) this.pointerDown.moved = true;
    if (this.grabbedBuilding && this.pointerDown?.moved) {
      this.callbacks.onHover(event.clientX, event.clientY);
      return;
    }
    if (event.buttons || this.activePointers.size) return;
    if (this.pointerDown) return;
    const now = performance.now();
    if (now - this.lastHover < 45) return;
    this.lastHover = now;
    this.callbacks.onHover(event.clientX, event.clientY);
  };

  private handlePointerLeave = (): void => {
    this.callbacks.onHoverEnd();
  };

  private handleDoubleClick = (event: MouseEvent): void => {
    if (event.button === 0 && performance.now() - this.lastTouch > 800) this.callbacks.onDoubleTap(event.clientX, event.clientY);
  };

  private handleContextMenu = (event: Event): void => {
    event.preventDefault();
  };

  private handleContextLost = (event: Event): void => {
    event.preventDefault();
    console.warn('[viewer] WebGL context lost');
  };

  private handleContextRestored = (): void => {
    console.info('[viewer] WebGL context restored');
    this.resize();
  };
}

function percentile(samples: readonly number[], fraction: number): number {
  if (samples.length === 0) return 0;
  const sorted = [...samples].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.floor(sorted.length * fraction));
  return sorted[index] ?? 0;
}
