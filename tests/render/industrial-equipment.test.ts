import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { EQUIPMENT, type EquipmentId } from '../../src/campaign/content';
import { connectedLine, lineSignals } from '../../src/campaign/line-signals';
import { equipmentProfile, machineMinute } from '../../src/campaign/plant';
import { createInitialFactoryState } from '../../src/core/initial-world';
import { RECIPES } from '../../src/core/recipes';
import type { Building } from '../../src/core/types';
import { BuildingVisual, createVisualMaterials, disposeVisualMaterials } from '../../src/render/building-factory';
import { industrialAppearance, IndustrialEquipment } from '../../src/render/industrial-equipment';

function node(id:string, x:number, props:Partial<Building> = {}): Building {
  return { id,x,z:2,rotation:1,enabled:true,purchaseSource:'starter',type:'processor',recipe:'plate',
    progress:0,buffer:[],...props };
}

describe('industrial workshop rendering', () => {
  it('builds every profile and batches the static surfaces without sharing disposable meshes', () => {
    const shapes = new Set<string>();
    const signatures = new Set<string>();
    const ids = Object.keys(EQUIPMENT) as EquipmentId[];
    for (const id of ids) {
      const appearance = industrialAppearance(node(id,0),id)!;
      const model = new IndustrialEquipment(appearance);
      shapes.add(appearance.shape);
      const vertices:number[] = [];
      let meshes = 0;
      let released = 0;
      model.group.updateMatrixWorld(true);
      model.group.traverse(o => {
        if (!(o instanceof THREE.Mesh)) return;
        meshes++;
        o.geometry.addEventListener('dispose',() => released++);
        const positions = o.geometry.getAttribute('position');
        for (let i=0;i<positions.count;i++) {
          const v = new THREE.Vector3().fromBufferAttribute(positions,i).applyMatrix4(o.matrixWorld);
          vertices.push(Math.round(v.x*100),Math.round(v.y*100),Math.round(v.z*100));
        }
      });
      signatures.add(vertices.join(','));
      expect(meshes).toBeLessThanOrEqual(10);
      model.dispose();
      expect(released).toBe(meshes);
    }
    expect(shapes.size).toBe(10);
    expect(signatures.size).toBe(ids.length);
  });

  it.each(['furnace','press','assembler','reactor','lithography','liquid'] as const)(
    '%s follows the live operation, respects reduced motion and parks when stopped',id => {
      const model = new IndustrialEquipment(industrialAppearance(node(id,0),id)!);
      const tool = model.group.getObjectByName('toolhead-'+id)!;
      function pose(time:number, active:boolean, progress:number, reduced = false) {
        model.update(time,active,true,false,progress,reduced);
        tool.updateMatrix();
        return tool.matrix.toArray();
      }
      expect(pose(1,true,.2)).not.toEqual(pose(2,true,.6));
      expect(pose(1,true,.2,true)).toEqual(pose(2,true,.2,true));
      expect(pose(1,false,.2)).toEqual(pose(2,false,.6));
      model.dispose();
    });

  it('does not present imaginary products when the input is missing, unpowered, paused or worn out', () => {
    const materials = createVisualMaterials();
    const visual = new BuildingVisual('processor',materials);
    const station = node('board',0,{ recipe:'board',progress:RECIPES.board.seconds*.82 });
    visual.setIndustrialAppearance(station,'lithography');
    const cargo = (brownout=false,paused=false,wear=0) => {
      visual.update(station,1,brownout,false,paused,wear);
      const list:string[] = [];
      visual.group.traverseVisible(o => { if (o.name.startsWith('cargo-')) list.push(o.name); });
      return list;
    };
    expect(cargo()).toEqual([]);
    station.buffer = [...RECIPES.board.inputs];
    expect(cargo()).toEqual(['cargo-board']);
    expect(cargo(true)).toEqual(['cargo-plastic']);
    expect(cargo(false,true)).toEqual(['cargo-plastic']);
    expect(cargo(false,false,100)).toEqual(['cargo-plastic']);
    station.output = ['board'];
    expect(cargo(false,true)).toEqual(['cargo-board']);
    visual.dispose();
    disposeVisualMaterials(materials);
  });

  it('traces lifts across levels without taking a nearby unrelated machine', () => {
    const entries = [
      node('mine',0,{type:'extractor'}),node('belt',1,{type:'conveyor'}),
      node('up',2,{type:'lift'}),node('landing',2,{type:'lift',level:1}),node('metal',3,{level:1}),
      node('other',6,{level:1}),
    ];
    expect(connectedLine(entries,'metal')).toEqual(new Set(['mine','belt','up','landing','metal']));
  });

  it('distinguishes an actual transfer from wrong cargo, a full output and disconnection', () => {
    const state = createInitialFactoryState();
    const belt = node('belt',1,{type:'conveyor',buffer:['copper'],progress:.75});
    const station = node('metal',2);
    state.buildings = [belt,station];
    const current = (power=false) => lineSignals(state,{},new Set(),power,['metal'],true,false);
    expect(current().get('belt')).toBe('wrong');
    expect(current().get('metal')).toBe('empty');
    belt.buffer = ['ore'];
    expect(current().has('belt')).toBe(false);
    station.buffer = ['ore'];
    station.output = ['plate'];
    expect(current().get('belt')).toBe('jam');
    expect(current().get('metal')).toBe('full');
    expect(current(true).get('metal')).toBe('power');
    expect(lineSignals(state,{},new Set(['metal']),false,[],false,false).get('metal')).toBe('power');
  });

  it('uses the same full-load heat and wear for the preview as for a real minute', () => {
    const preview = equipmentProfile('processor','arc',1.5,50,6);
    const step = machineMinute('arc',1.5,50,6,1);
    expect(preview.power).toBe(26);
    expect(preview.heat).toBeCloseTo(step.heat-50);
    expect(preview.wear).toBeCloseTo(step.wear);
    expect(machineMinute('arc',1.5,50,6,0).wear).toBe(0);
    expect(equipmentProfile('generator','capacitor',1,0,0)).toMatchObject({power:10,capacity:40,wear:0});
  });
});
