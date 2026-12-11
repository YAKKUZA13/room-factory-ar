import * as THREE from 'three';
import { EQUIPMENT, type EquipmentId } from '../campaign/content';
import { recipeOf } from '../core/recipes';
import type { Building } from '../core/types';

type Shape = 'furnace' | 'machine' | 'reactor' | 'electronics' | 'gantry' | 'power' | 'cooling' | 'terminal' | 'belt' | 'lift';
interface Appearance { shape: Shape; cells: number; trim: number; installed: boolean }

const profiles: Partial<Record<EquipmentId, Shape>> = {
  furnace: 'furnace', arc: 'furnace', mill: 'machine', lathe: 'machine', precision: 'machine',
  additive: 'gantry', press: 'gantry', assembler: 'gantry', lab: 'gantry',
  reactor: 'reactor', refinery: 'reactor', extruder: 'reactor', reclaimer: 'reactor',
  lithography: 'electronics', cleanroom: 'electronics', testbench: 'electronics', avionics: 'electronics', controller: 'electronics',
  passive: 'cooling', liquid: 'cooling', cryogenic: 'cooling',
  generator: 'power', capacitor: 'power', transformer: 'power',
  terminal: 'terminal', buffer: 'terminal', belt: 'belt', lift: 'lift',
};
const trim: Record<Shape, number> = {
  furnace: 0xe9933f, machine: 0xedb657, reactor: 0x65b9a2, electronics: 0x69b7d4,
  gantry: 0xcc9361, power: 0xddb660, cooling: 0x82c4c6, terminal: 0xa2c678, belt: 0xe8a948, lift: 0xe8a948,
};

function baseShape(building: Building): Shape | undefined {
  if (building.type === 'generator') return 'power';
  if (building.type !== 'processor') return undefined;
  const { group, output } = recipeOf(building);
  if (group === 'electronics' || ['radio','processor','sensor','navigation','server'].includes(output ?? '')) return 'electronics';
  if (group === 'assembly' || output === 'relay' || output === 'satellite') return 'gantry';
  if (group === 'power' || ['electrolyte','fuel','lubricant','composite','plastic','pellets'].includes(output ?? '')) return 'reactor';
  if (['plate','steel','titanium','aluminium','alloy'].includes(output ?? '')) return 'furnace';
  return 'machine';
}

export function industrialAppearance(building: Building, equipment: EquipmentId): Appearance | null {
  const shape = profiles[equipment] ?? baseShape(building);
  if (!shape) return null;
  const slot = Object.keys(profiles).indexOf(equipment);
  const color = new THREE.Color(trim[shape]);
  if (slot >= 0) color.offsetHSL((slot % 3 - 1) * 0.035, 0, (slot % 4 - 1) * 0.035);
  return { shape, cells: EQUIPMENT[equipment].footprint, trim: color.getHex(), installed: equipment !== 'standard' };
}

export class IndustrialEquipment {
  readonly group = new THREE.Group();
  readonly overlay: boolean;
  private readonly shells: THREE.Material[] = [];
  private readonly indicator = new THREE.MeshBasicMaterial({ color: 0x93f1c1 });
  private readonly drive = new THREE.Group();

  constructor(appearance: Appearance) {
    const { shape, cells } = appearance;
    this.overlay = shape === 'lift' || shape === 'belt';
    this.group.name = `industrial-${shape}`;
    const shell = new THREE.MeshStandardMaterial({ color: appearance.trim, roughness: .48, metalness: .42 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x243034, roughness: .53, metalness: .35 });
    const frame = new THREE.MeshStandardMaterial({ color: 0x829497, roughness: .38, metalness: .58 });
    const glass = new THREE.MeshStandardMaterial({ color: shape === 'furnace' ? 0x5e2e1f : 0x204349,
      emissive: shape === 'furnace' ? 0xe35b20 : 0x43b9ba, emissiveIntensity: .42, roughness: .38, metalness: .26 });
    this.shells.push(shell, dark, frame, glass, this.indicator);
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, material = dark as THREE.Material, group = this.group) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
      mesh.position.set(x,y,z);
      group.add(mesh);
      return mesh;
    };
    const tube = (r: number, h: number, x: number, y: number, z: number, material = shell as THREE.Material, axis: 'y' | 'x' | 'z' = 'y', group = this.group) => {
      const mesh = new THREE.Mesh(new THREE.CylinderGeometry(r,r,h,10), material);
      mesh.position.set(x,y,z);
      if (axis === 'x') mesh.rotation.z = Math.PI / 2;
      if (axis === 'z') mesh.rotation.x = Math.PI / 2;
      group.add(mesh);
      return mesh;
    };
    const crate = (x: number, z: number, height: number) => {
      box(.67,height,.62,x,.115+height/2,z,shell);
      box(.53,.04,.5,x,.135+height,z,frame);
      box(.22,.14,.026,x-.15,.19+height/2,z+.32,glass);
      for (const rib of [0,.08,.16]) box(.1,.022,.03,x+.15,.14+height/2+rib,z+.321);
    };
    if (!this.overlay) {
      this.group.add(this.drive);
      for (let cell = 0; cell < cells; cell++) {
        const x = cell % 2, z = Math.floor(cell / 2);
        box(.93,.09,.93,x,.045,z,dark);
        box(.88,.03,.87,x,.102,z,frame);
        for (const corner of [-.38,.38]) box(.11,.023,.08,x+corner,.122,z-.37,shell);
        if (cell > 0) {
          crate(x,z,.25);
          box(.49,.12,.042,x,.28,z+.318,appearance.installed ? shell : dark);
          tube(.037,.99,x === 1 ? .5 : x,.24,z === 1 ? .5 : z,frame,x === 1 ? 'x' : 'z');
        }
      }
      box(.16,.047,.045,-.29,.168,.433,this.indicator);
      box(.31,.081,.11,0,.171,.419,shell);
    }
    switch (shape) {
      case 'furnace':
        tube(.28,.38,0,.33,-.04,dark);
        tube(.235,.30,0,.63,-.04,shell);
        tube(.28,.06,0,.48,-.04,frame);
        tube(.14,.20,.14,.81,-.15,frame);
        box(.39,.27,.11,0,.33,.18,shell);
        box(.25,.137,.025,0,.34,.247,glass);
        tube(.046,.43,-.33,.44,-.16,frame);
        break;
      case 'machine':
        crate(0,-.04,.21);
        box(.13,.3,.49,-.25,.48,-.06,shell);
        box(.13,.25,.49,.25,.455,-.06,dark);
        this.drive.position.set(0,.451,-.05);
        tube(.072,.38,0,0,0,frame,'x',this.drive);
        for (const direction of [-1,1]) tube(.112,.04,direction*.13,0,0,glass,'x',this.drive);
        break;
      case 'reactor':
        for (const x of [-.174,.174]) {
          tube(.142,.36,x,.316,-.015,shell);
          tube(.14,.045,x,.52,-.015,frame);
          tube(.151,.049,x,.37,-.015,dark);
          tube(.047,.16,x,.60,-.015,frame);
          tube(.046,.36,x,.24,.14,glass,'z');
        }
        tube(.04,.44,0,.655,-.015,frame,'x');
        box(.39,.134,.08,0,.21,.313,dark);
        break;
      case 'electronics':
        crate(0,-.03,.32);
        box(.73,.038,.66,0,.50,-.03,shell);
        box(.53,.15,.032,0,.375,.31,glass);
        for (const x of [-.19,-.09,.01,.11,.21]) box(.06,.018,.02,x,.373,.33,frame);
        for (const x of [-.27,.27]) tube(.034,.12,x,.57,-.2,frame);
        break;
      case 'gantry':
        for (const x of [-.32,.32]) box(.135,.62,.22,x,.427,-.14,shell);
        box(.77,.15,.29,0,.73,-.14,dark);
        box(.61,.04,.05,0,.745,.025,shell);
        this.drive.position.set(0,.49,-.11);
        box(.17,.3,.19,0,-.04,.038,frame,this.drive);
        box(.27,.078,.2,0,-.19,.065,glass,this.drive);
        box(.54,.075,.53,0,.19,.04,frame);
        break;
      case 'power':
        crate(0,-.06,.22);
        for (const x of [-.19,.19]) {
          tube(.12,.28,x,.475,-.10,shell);
          for (const y of [.40,.50,.59]) tube(.136,.032,x,y,-.1,dark);
        }
        tube(.036,.5,0,.625,-.10,frame,'x');
        box(.45,.12,.034,0,.32,.28,glass);
        break;
      case 'cooling':
        for (let x = -.31; x <= .32; x += .105) box(.035,.38,.53,x,.34,-.03,shell);
        for (const z of [-.26,.24]) tube(.055,.72,0,.575,z,frame,'x');
        box(.39,.11,.095,0,.21,.276,glass);
        break;
      case 'terminal':
        for (const x of [-.3,.3]) box(.12,.36,.25,x,.31,-.08,shell);
        box(.73,.12,.29,0,.51,-.08,frame);
        box(.37,.067,.05,0,.51,.086,glass);
        box(.47,.08,.55,0,.163,-.02,dark);
        break;
      case 'belt':
        for (const x of [-.42,.42]) box(.068,.086,.89,x,.231,0,shell);
        break;
      case 'lift':
        for (const x of [-.43,.43]) box(.064,.9,.085,x,.5,-.35,shell);
        break;
    }
  }

  update(elapsed: number, running: boolean, enabled: boolean, worn: boolean): void {
    this.indicator.color.setHex(running ? 0x94f5c2 : enabled && !worn ? 0xe6b85d : 0xe46c43);
    if (this.drive.children.length) {
      if (this.group.name === 'industrial-machine') this.drive.rotation.x = running ? elapsed * 7 : 0;
      else this.drive.position.x = running ? Math.sin(elapsed * 3.5) * .17 : 0;
    }
  }

  dispose(): void {
    this.group.removeFromParent();
    this.group.traverse(object => { if (object instanceof THREE.Mesh) object.geometry.dispose(); });
    for (const material of this.shells) material.dispose();
  }
}
