import * as THREE from 'three';
import type { EquipmentId } from '../campaign/content';
import type { Building } from '../core/types';
import { BuildingVisual, createVisualMaterials, disposeVisualMaterials } from './building-factory';

// Project the actual workshop meshes onto a small canvas. A separate GPU context
// for each choice would evict the running AR view on memory-constrained devices.
export function equipmentThumbnail(building: Building, id: EquipmentId): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = 220;
  canvas.height = 156;
  canvas.setAttribute('aria-hidden','true');
  const ctx = canvas.getContext('2d')!;
  const materials = createVisualMaterials();
  const model = new BuildingVisual(building.type, materials);
  try {
    model.setIndustrialAppearance(building,id);
    model.group.updateMatrixWorld(true);
    const camera = new THREE.OrthographicCamera(-1,1,1,-1,.1,20);
    camera.position.set(3,3,5);
    camera.lookAt(0,0,0);
    camera.updateMatrixWorld();
    const light = new THREE.Vector3(-.25,.84,.48).normalize();
    const faces: { points:THREE.Vector3[]; depth:number; fill:string }[] = [];
    const bounds = new THREE.Box3();
    model.group.traverseVisible(mesh => {
      if (!(mesh instanceof THREE.Mesh) || mesh.material.transparent) return;
      const geometry = mesh.geometry;
      const position = geometry.getAttribute('position');
      const vertices = Array.from({length:position.count}, (_,i) => new THREE.Vector3()
        .fromBufferAttribute(position,i).applyMatrix4(mesh.matrixWorld).applyMatrix4(camera.matrixWorldInverse));
      const index = geometry.getIndex();
      for (let i=0; i<(index?.count ?? vertices.length); i+=3) {
        const points = [0,1,2].map(n => vertices[index ? index.getX(i+n) : i+n]!);
        const [a,b,c] = points as [THREE.Vector3,THREE.Vector3,THREE.Vector3];
        const normal = b.clone().sub(a).cross(c.clone().sub(a)).normalize();
        if (normal.z <= 0) continue;
        const color = mesh.material.color.clone().multiplyScalar(.62 + .64*Math.max(0,light.dot(normal)));
        if (mesh.material.emissive) color.add(mesh.material.emissive.clone().multiplyScalar(.2));
        faces.push({ points, depth:(a.z+b.z+c.z)/3, fill:'#'+color.getHexString() });
        for (const point of points) bounds.expandByPoint(point);
      }
    });
    const center = bounds.getCenter(new THREE.Vector3());
    const size = bounds.getSize(new THREE.Vector3());
    const scale = Math.min(196/size.x,138/size.y);
    ctx.translate(110,78);
    ctx.scale(scale,-scale);
    ctx.translate(-center.x,-center.y);
    ctx.lineWidth = .65/scale;
    for (const {points,fill} of faces.sort((a,b) => a.depth-b.depth)) {
      ctx.beginPath();
      for (const p of points) ctx.lineTo(p.x,p.y);
      ctx.closePath();
      ctx.strokeStyle = ctx.fillStyle = fill;
      ctx.fill();
      ctx.stroke();
    }
  } finally {
    model.dispose();
    disposeVisualMaterials(materials);
  }
  return canvas;
}
