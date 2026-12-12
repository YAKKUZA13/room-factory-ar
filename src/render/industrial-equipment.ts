import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { EQUIPMENT, type EquipmentId } from '../campaign/content';
import { recipeOf } from '../core/recipes';
import type { Building } from '../core/types';

type Shape = 'furnace' | 'machine' | 'reactor' | 'electronics' | 'gantry' | 'power' | 'cooling' | 'terminal' | 'belt' | 'lift';
interface Appearance { equipment: EquipmentId; shape: Shape; cells: number; trim: number; installed: boolean }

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
  return { equipment, shape, cells: EQUIPMENT[equipment].footprint, trim: color.getHex(), installed: equipment !== 'standard' };
}

// Bake rigid pieces once per model. Keep the toolhead and indicator independent.
function batch(group: THREE.Group): void {
  const batches = new Map<THREE.Material, THREE.Mesh[]>();
  for (const mesh of group.children) {
    if (!(mesh instanceof THREE.Mesh)) continue;
    const batch = batches.get(mesh.material) ?? [];
    batch.push(mesh);
    batches.set(mesh.material, batch);
  }
  for (const [material, meshes] of batches) {
    if (meshes.length < 2) continue;
    const geometries = meshes.map(mesh => {
      mesh.updateMatrix();
      return mesh.geometry.applyMatrix4(mesh.matrix);
    });
    const merged = mergeGeometries(geometries);
    group.remove(...meshes);
    geometries.forEach(geometry => geometry.dispose());
    group.add(new THREE.Mesh(merged, material));
  }
}

export class IndustrialEquipment {
  readonly group = new THREE.Group();
  readonly overlay: boolean;
  private readonly shells: THREE.Material[] = [];
  private readonly indicator = new THREE.MeshBasicMaterial({ color: 0x93f1c1 });
  private readonly drive = new THREE.Group();

  private readonly glow: THREE.MeshStandardMaterial;
  private readonly home = new THREE.Vector3();

  constructor(readonly appearance: Appearance) {
    const { shape, cells, equipment: id } = appearance;
    this.overlay = shape === 'lift' || shape === 'belt';
    this.group.name = `industrial-${shape}`;
    const shell = new THREE.MeshStandardMaterial({ color: appearance.trim, roughness: .48, metalness: .42 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x243034, roughness: .53, metalness: .35 });
    const frame = new THREE.MeshStandardMaterial({ color: 0x829497, roughness: .38, metalness: .58 });
    const glass = new THREE.MeshStandardMaterial({ color: shape === 'furnace' ? 0x5e2e1f : 0x204349,
      emissive: shape === 'furnace' ? 0xe35b20 : 0x43b9ba, emissiveIntensity: .42, roughness: .38, metalness: .26 });
    this.glow = glass;
    this.drive.name = 'toolhead-' + id;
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
          if (shape === 'reactor' || shape === 'cooling' && id !== 'passive') {
            const h = id === 'refinery' || id === 'cryogenic' ? .85 : .44 + cell*.073;
            tube(.24,h,x,.12+h/2,z,shell);
            for (const y of [.2,h+.09]) tube(.255,.045,x,y,z,frame);
            tube(.08,.14,x,h+.19,z,dark);
            box(.055,h*.7,.04,x,.12+h/2,z+.24,glass);
            tube(.04,.65,x-.27,.28,z,frame,'z');
          } else if (shape === 'furnace') {
            const h = cell === 1 ? .84 : .47;
            for (const dx of [-.16,.16]) {
              tube(.114,h,x+dx,h/2+.11,z,shell);
              for (const y of [.18,h*.6,h+.1]) tube(.137,.049,x+dx,y,z,frame);
              tube(.074,.05,x+dx,h+.14,z,dark);
            }
            tube(.048,.36,x,h,z,frame,'x');
          } else if (shape === 'power' || id === 'passive') {
            for (let i=-3;i<=3;i++) box(.053,.42,.56,x+i*.096,.33,z,frame);
            for (const side of [-1,1]) box(.74,.085,.064,x,.43,z+.29*side,shell);
            if (id === 'transformer') for (const dx of [-.22,0,.22]) tube(.055,.19,x+dx,.61,z,dark);
          } else if (shape === 'gantry' && cell === 1) {
            tube(.22,.13,x,.18,z,frame);
            box(.14,.41,.16,x+.09,.398,z,shell).rotation.z = .42;
            tube(.11,.24,x,.57,z,dark,'z');
            box(.41,.1,.11,x-.17,.59,z,shell).rotation.z = -.26;
            tube(.046,.18,x-.35,.55,z,frame);
          } else {
            crate(x,z,.25);
            if (shape === 'electronics') {
              for (let n=-2;n<=2;n++) box(.05,.035,.28,x+n*.08,.433,z, n === 0 ? glass : dark);
              if (id === 'lithography') tube(.135,.15,x,.52,z,shell);
            } else if (shape === 'machine') {
              for (const dz of [-.16,0,.16]) tube(.07,.55,x,.455,z+dz,frame,'x');
            } else box(.49,.12,.042,x,.28,z+.318,appearance.installed ? shell : dark);
          }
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
        tube(.197,.035,0,.79,-.04,glass);
        if (id === 'arc') {
          this.drive.position.set(0,.98,-.04);
          for (const x of [-.12,0,.12]) tube(.04,.32,x,0,0,frame,'y',this.drive);
          box(.49,.09,.19,0,.17,0,dark,this.drive);
        } else {
          tube(.085,.42,-.33,.79,.09,frame);
          tube(.098,.053,-.33,1,.09,shell);
          this.drive.position.set(0,.838,-.04);
          box(.39,.052,.25,0,0,0,dark,this.drive);
        }
        box(.39,.27,.11,0,.33,.18,shell);
        box(.25,.137,.025,0,.34,.247,glass);
        tube(.046,.43,-.33,.44,-.16,frame);
        break;
      case 'machine':
        crate(0,-.04,.21);
        if (id === 'mill') for (const dz of [-.21,.17]) tube(.057,.41,0,.43,dz,frame,'x');
        if (id === 'precision') box(.55,.065,.32,0,.67,-.08,glass);
        box(.13,.3,.49,-.25,.48,-.06,shell);
        box(.13,.25,.49,.25,.455,-.06,dark);
        this.drive.position.set(0,.451,-.05);
        tube(.072,.38,0,0,0,frame,'x',this.drive);
        for (const direction of [-1,1]) tube(.112,.04,direction*.13,0,0,glass,'x',this.drive);
        break;
      case 'reactor':
        this.drive.position.set(0,.731,-.015);
        tube(.085,.08,0,0,0,dark,'y',this.drive);
        for (const angle of [0,Math.PI/2]) box(.34,.03,.063,0,.048,0,frame,this.drive).rotation.y = angle;
        if (id === 'extruder') tube(.1,.77,0,.31,.23,frame,'x');
        if (id === 'reclaimer') for (const x of [-.26,.26]) box(.08,.31,.27,x,.61,.09,dark).rotation.z = -x;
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
        box(.48,.029,.36,0,.536,0,dark);
        for (const x of [-.29,.29]) box(.04,.048,.55,x,.555,-.02,frame);
        this.drive.position.set(0,.6,-.015);
        box(.66,.07,.07,0,0,0,frame,this.drive);
        box(.19,.109,.13,0,.036,0,glass,this.drive);
        if (id === 'testbench') for (const x of [-.25,.25]) tube(.023,.32,x,.7,-.29,frame);
        if (id === 'avionics') tube(.17,.05,0,.8,-.25,shell,'z');
        if (id === 'cleanroom') box(.72,.08,.56,0,.81,-.03,shell);
        if (id === 'controller') box(.53,.19,.049,0,.66,-.28,glass);
        break;
      case 'gantry':
        for (const x of [-.32,.32]) box(.135,.62,.22,x,.427,-.14,shell);
        box(.77,.15,.29,0,.73,-.14,dark);
        box(.61,.04,.05,0,.745,.025,shell);
        this.drive.position.set(0,.54,-.06);
        if (id === 'press') {
          tube(.13,.21,0,.88,-.14,frame);
          box(.45,.11,.4,0,-.08,.04,shell,this.drive);
          box(.47,.054,.42,0,-.16,.04,dark,this.drive);
          for (const x of [-.13,.13]) tube(.035,.23,x,.038,.03,frame,'y',this.drive);
        } else {
          box(.17,.22,.19,0,-.04,.038,frame,this.drive);
          if (id === 'additive') tube(.036,.103,0,-.18,.05,glass,'y',this.drive);
          else for (const x of [-.092,.092]) box(.033,.13,.13,x,-.16,.075,glass,this.drive);
          if (id === 'lab') tube(.23,.05,0,.84,-.14,shell);
        }
        box(.54,.075,.53,0,.19,.04,frame);
        break;
      case 'power':
        crate(0,-.06,.22);
        if (id === 'capacitor') for (const x of [-.14,0,.14]) tube(.057,.35,x,.49,.155,frame);
        if (id === 'generator') tube(.17,.57,0,.63,.156,frame,'x');
        for (const x of [-.19,.19]) {
          tube(.12,.28,x,.475,-.10,shell);
          for (const y of [.40,.50,.59]) tube(.136,.032,x,y,-.1,dark);
        }
        tube(.036,.5,0,.625,-.10,frame,'x');
        box(.45,.12,.034,0,.32,.28,glass);
        break;
      case 'cooling':
        if (id !== 'passive') {
          this.drive.position.set(0,.68,-.02);
          tube(.076,.09,0,0,0,dark,'y',this.drive);
          for (const angle of [0,Math.PI/3,Math.PI*2/3]) box(.58,.031,.072,0,0,0,frame,this.drive).rotation.y = angle;
        }
        for (let x = -.31; x <= .32; x += .105) box(.035,.38,.53,x,.34,-.03,shell);
        for (const z of [-.26,.24]) tube(.055,.72,0,.575,z,frame,'x');
        box(.39,.11,.095,0,.21,.276,glass);
        break;
      case 'terminal':
        if (id === 'buffer') for (const x of [-.19,0,.19]) box(.12,.15,.16,x,.27,.12,shell);
        for (const x of [-.3,.3]) box(.12,.36,.25,x,.31,-.08,shell);
        box(.73,.12,.29,0,.51,-.08,frame);
        box(.37,.067,.05,0,.51,.086,glass);
        box(.47,.08,.55,0,.163,-.02,dark);
        break;
      case 'belt':
        for (const x of [-.42,.42]) box(.068,.086,.89,x,.231,0,shell);
        break;
      case 'lift':
        tube(.105,.66,1,.67,0,frame,'x');
        for (const x of [.7,1.3]) box(.09,.65,.16,x,.37,0,shell);
        for (const x of [-.43,.43]) box(.064,.9,.085,x,.5,-.35,shell);
        break;
    }
    this.home.copy(this.drive.position);
    batch(this.group);
    batch(this.drive);
  }

  update(elapsed: number, running: boolean, enabled: boolean, worn: boolean, progress: number, reduced: boolean): void {
    this.indicator.color.setHex(running ? 0x94f5c2 : enabled && !worn ? 0xe6b85d : 0xe46c43);
    const { shape, equipment } = this.appearance;
    const phase = progress * Math.PI * 2;
    const time = reduced || !running ? 0 : elapsed;
    this.glow.emissiveIntensity = !running ? .015 : shape === 'furnace' ? 1 + .6*progress + .1*Math.sin(time*8) : .6;
    if (!this.drive.children.length) return;
    this.drive.position.copy(this.home);
    this.drive.rotation.set(0,0,0);
    if (!running) return;
    const stroke = Math.sin(phase/2) * (.93 + .07 * Math.cos(time*4));
    if (shape === 'machine') this.drive.rotation.x = phase + time*7;
    if (shape === 'cooling' || shape === 'reactor') this.drive.rotation.y = phase + time*(shape === 'cooling' ? 7 : 3);
    if (shape === 'electronics') this.drive.position.z += .19 * Math.sin(phase + time*2);
    if (shape === 'furnace') {
      if (equipment === 'arc') this.drive.position.y -= stroke*.092;
      else this.drive.position.x = .27*stroke;
    }
    if (shape === 'gantry') {
      if (equipment === 'press') this.drive.position.y -= stroke*.108;
      else {
        this.drive.position.x = Math.sin(phase + time*1.6)*.16;
        this.drive.position.y -= stroke*.061;
      }
    }
  }

  setMuted(muted: boolean): void {
    for (const material of this.shells) {
      if (material.transparent === muted) continue;
      material.transparent = muted;
      material.depthWrite = !muted;
      material.opacity = muted ? .24 : 1;
      material.needsUpdate = true;
    }
  }

  dispose(): void {
    this.group.removeFromParent();
    this.group.traverse(object => { if (object instanceof THREE.Mesh) object.geometry.dispose(); });
    for (const material of this.shells) material.dispose();
  }
}
