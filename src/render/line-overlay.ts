import * as THREE from 'three';
import { connectedLine, signals, type Signal } from '../campaign/line-signals';
import { LEVEL_HEIGHT, MAX_BUILDINGS } from '../core/constants';
import { conveyorInputDirection, sideOutput } from '../core/conveyor-topology';
import { buildOccupancy, cellCenterLocal, directionVector, neighbor, cellKey } from '../core/grid';
import type { Building, Direction } from '../core/types';

function mark(geometry: THREE.BufferGeometry, color: number, capacity: number) {
  const mesh = new THREE.InstancedMesh(geometry,new THREE.MeshBasicMaterial({
    color, transparent:true, depthWrite:false, depthTest:false, side:THREE.DoubleSide,
  }),capacity);
  mesh.count = 0;
  mesh.renderOrder = 20;
  return mesh;
}

export class LineOverlay {
  readonly group = new THREE.Group();
  private readonly symbols = new Map<Signal, THREE.SpriteMaterial>();
  private readonly badges: THREE.Sprite[] = [];
  private readonly tiles = mark(new THREE.RingGeometry(.58,.65,4,1,Math.PI/4).rotateX(-Math.PI/2),0x008677,MAX_BUILDINGS);
  private readonly inputs = mark(new THREE.RingGeometry(.05,.101,14).rotateX(-Math.PI/2),0x075779,MAX_BUILDINGS*4);
  private readonly arrows = mark(new THREE.ConeGeometry(.115,.26,4).rotateX(Math.PI/2),0xff8c15,MAX_BUILDINGS*2);

  constructor() {
    this.group.add(this.tiles,this.inputs,this.arrows);
  }

  update(buildings: Building[], faults: ReadonlyMap<string,Signal>, selected: string | null, level: number, overview: boolean) {
    const line = selected && connectedLine(buildings,selected);
    const occupancy = buildOccupancy(buildings);
    const matrix = new THREE.Matrix4();
    const meshes = [this.tiles,this.inputs,this.arrows];
    for (const mesh of meshes) mesh.count = 0;
    let used = 0;
    for (const b of buildings) {
      const floor = b.level ?? 0;
      if (!overview && floor !== level) continue;
      const {x,z} = cellCenterLocal(b.x,b.z);
      const y = floor*LEVEL_HEIGHT;
      const fault = faults.get(b.id);
      if (fault && typeof document !== 'undefined') {
        const material = this.symbol(fault);
        let badge = this.badges[used++];
        if (!badge) {
          badge = new THREE.Sprite(material);
          badge.renderOrder = 22;
          this.group.add(badge);
          this.badges.push(badge);
        }
        badge.material = material;
        badge.visible = true;
        badge.scale.setScalar(.54);
        badge.position.set(x,y+(b.type === 'conveyor' ? .61 : 1.18),z);
      }
      if (!line || !line.has(b.id)) continue;
      this.tiles.setMatrixAt(this.tiles.count++,matrix.makeTranslation(x,y+.13,z));
      if (b.type === 'generator') continue;
      for (const dir of [b.rotation,sideOutput(b)]) {
        if (dir === undefined) continue;
        const v = directionVector(dir);
        matrix.makeRotationY(dir*Math.PI/2).setPosition(x+v.x*.39,y+.285,z+v.z*.39);
        this.arrows.setMatrixAt(this.arrows.count++,matrix);
      }
      if (b.type === 'extractor') continue;
      const accepts = (dir: Direction) => {
        if (b.type === 'conveyor') return dir === conveyorInputDirection(b,occupancy);
        const p = neighbor(b,dir);
        const source = occupancy.get(cellKey(p.x,p.z,floor));
        return source && line.has(source.id) && [source.rotation,sideOutput(source)].includes(((dir+2)%4) as Direction);
      };
      for (const dir of [0,1,2,3] as const) if (accepts(dir)) {
        const v = directionVector(dir);
        this.inputs.setMatrixAt(this.inputs.count++,matrix.makeTranslation(x+v.x*.35,y+.285,z+v.z*.35));
      }
    }
    for (const sprite of this.badges.slice(used)) sprite.visible = false;
    for (const mesh of meshes) {
      mesh.visible = mesh.count > 0;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.count) mesh.computeBoundingSphere();
    }
  }

  private symbol(fault: Signal) {
    const existing = this.symbols.get(fault);
    if (existing) return existing;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 96;
    const ctx = canvas.getContext('2d')!;
    const [glyph,,color] = signals[fault];
    ctx.beginPath();
    ctx.arc(48,48,43,0,Math.PI*2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.lineWidth = 6;
    ctx.strokeStyle = ctx.fillStyle = '#fff';
    ctx.stroke();
    ctx.font = 'bold ' + (glyph.length > 1 ? 41 : 61) + 'px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(glyph,48,50);
    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    const material = new THREE.SpriteMaterial({ map, depthTest:false, depthWrite:false });
    this.symbols.set(fault,material);
    return material;
  }

  dispose() {
    for (const material of this.symbols.values()) {
      material.map?.dispose();
      material.dispose();
    }
    for (const mesh of [this.tiles,this.inputs,this.arrows]) {
      mesh.geometry.dispose();
      mesh.material.dispose();
      mesh.dispose();
    }
    this.group.clear();
    this.badges.length = 0;
    this.symbols.clear();
  }
}
