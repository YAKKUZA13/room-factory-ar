import type { BuildingType, GridPoint } from '../core/types';
import { isInsideGrid } from '../core/grid';
import { moduleIcon } from '../ui/icons';

type Point = { x: number; y: number };
export interface AimTarget {
  cell: GridPoint;
  level: number;
  allowed: boolean;
  type: BuildingType;
  project(x: number, z: number): Point | null;
  building(x: number, z: number): BuildingType | undefined;
}

// Draw the actual projected cells, never sample the AR video or the WebGL framebuffer.
function magnify(target: AimTarget, finger: Point): string {
  const { cell, project } = target;
  const center = project(cell.x, cell.z);
  const right = project(cell.x + 1, cell.z);
  const down = project(cell.x, cell.z + 1);
  if (!center || !right || !down) return '';
  const step = Math.min(Math.hypot(center.x-right.x,center.y-right.y), Math.hypot(center.x-down.x,center.y-down.y));
  const zoom = Math.max(1.35, Math.min(7, 46 / Math.max(1,step)));
  const point = (x:number,z:number) => {
    const p = project(x,z);
    return p && {x: 76 + (p.x-finger.x)*zoom, y: 58 + (p.y-finger.y)*zoom};
  };
  const cells: string[] = [];
  for (let x=cell.x-2;x<=cell.x+2;x++) for (let z=cell.z-2;z<=cell.z+2;z++) {
    if (!isInsideGrid(x,z)) continue;
    const c = point(x,z);
    const corners = [point(x-.5,z-.5),point(x+.5,z-.5),point(x+.5,z+.5),point(x-.5,z+.5)];
    if (!c || corners.some(p=>!p)) continue;
    const points = corners.map(p=>p!.x+','+p!.y).join(' ');
    const selected = x===cell.x && z===cell.z;
    const type = target.building(x,z) ?? (selected ? target.type : null);
    const fill = selected ? target.allowed ? '#15695e' : '#93402d' : type ? '#b9c9cd' : '#edf2f2';
    cells.push(`<polygon points="${points}" fill="${fill}" stroke="#72888c"/>`);
    if (type) cells.push(`<g transform="translate(${c.x-12} ${c.y-12})" color="${selected?'white':'#324348'}">${moduleIcon(type).replace('<svg ', '<svg width="24" height="24" ')}</g>`);
  }
  return `<svg viewBox="0 0 152 116">${cells.join('')}<circle cx="76" cy="58" r="4" fill="#ffca59" stroke="#1b292e"/></svg>
    <b>Этаж ${target.level+1} · ${cell.x+1}, ${cell.z+1}</b>
    <span>${target.allowed ? 'Предпросмотр' : 'Недоступно'}</span>`;
}

export class TouchAim {
  private readonly lens = document.createElement('div');
  private active?: Point & { id: number; held: boolean };
  private timer = 0;
  private readonly events = new AbortController();

  constructor(host: HTMLElement, private readonly target: (x:number,y:number)=>AimTarget | null,
    private readonly preview: (x:number,y:number)=>void) {
    this.lens.className = 'touch-aim';
    this.lens.hidden = true;
    this.lens.setAttribute('aria-hidden','true');
    host.after(this.lens);
    const options = {capture:true, signal:this.events.signal};
    host.addEventListener('pointerdown',this.down,options);
    host.addEventListener('pointermove',this.move,options);
    host.addEventListener('pointerup',this.up,options);
    host.addEventListener('pointercancel',this.cancel,options);
    host.addEventListener('lostpointercapture',this.cancel,options);
    window.addEventListener('resize',this.cancel,options);
    window.visualViewport?.addEventListener('resize',this.cancel,options);
    document.addEventListener('visibilitychange',this.cancel,options);
  }

  private paint(x:number,y:number): boolean {
    const target = this.target(x,y);
    this.lens.hidden = !target;
    if (!target) return false;
    this.lens.innerHTML = magnify(target,{x,y});
    const viewport = window.visualViewport;
    const bounds = this.lens.parentElement!.getBoundingClientRect();
    const css = getComputedStyle(document.documentElement);
    const inset = (side:string) => 8+(parseFloat(css.getPropertyValue('--safe-'+side))||0);
    const w = this.lens.offsetWidth, h = this.lens.offsetHeight;
    const left = (viewport?.offsetLeft ?? 0)+inset('left'), top = (viewport?.offsetTop ?? 0)+inset('top');
    const right = (viewport?.offsetLeft ?? 0)+(viewport?.width ?? innerWidth)-inset('right')-w;
    const bottom = (viewport?.offsetTop ?? 0)+(viewport?.height ?? innerHeight)-inset('bottom')-h;
    const avoid = Array.from(document.querySelectorAll('.hud,.toolbar-root,.inspector-root,.tutorial,.floor-control,.ar-actions,.placement-hint,.mode-badge,.line-picker,.toast'))
      .map(node=>node.getBoundingClientRect()).filter(r=>r.width && r.height);
    const candidates = [[x-w/2,y-h-40],[x+52,y-h/2],[x-w-52,y-h/2],[x-w/2,y+65],
      [right,top],[left,top],[left,bottom],[right,bottom]];
    let best = Infinity;
    for (const [px,py] of candidates) {
      const l = Math.max(left,Math.min(right,px!)), t = Math.max(top,Math.min(bottom,py!));
      const overlap = avoid.reduce((sum,r)=>sum+Math.max(0,Math.min(r.right,l+w)-Math.max(r.left,l))*
        Math.max(0,Math.min(r.bottom,t+h)-Math.max(r.top,t)),0);
      const underFinger = x>l-25 && x<l+w+25 && y>t-25 && y<t+h+25;
      const score = overlap + (underFinger ? 1e6 : 0) + Math.hypot(x-l-w/2,y-t-h/2)*.1;
      if (score >= best) continue;
      best = score;
      this.lens.style.transform = `translate(${Math.round(l-bounds.left)}px,${Math.round(t-bounds.top)}px)`;
    }
    return true;
  }

  private down = (e:PointerEvent) => {
    this.cancel();
    if (e.pointerType === 'mouse' || !e.isPrimary || e.button !== 0 || !this.paint(e.clientX,e.clientY)) return;
    this.active = {id:e.pointerId,x:e.clientX,y:e.clientY,held:false};
    this.timer = window.setTimeout(()=>{ if (this.active) this.active.held=true; },280);
  };
  private move = (e:PointerEvent) => {
    const a=this.active;
    if (!a || e.pointerId!==a.id) return;
    if (!a.held && Math.hypot(e.clientX-a.x,e.clientY-a.y)>=6) return this.cancel();
    // Do not feed touch jitter into OrbitControls while waiting for the hold.
    e.stopPropagation();
    this.paint(e.clientX,e.clientY);
  };
  private up = (e:PointerEvent) => {
    if (this.active?.id===e.pointerId && this.active.held) {
      // OrbitControls still receives pointerup to release capture.
      e.preventDefault();
      this.preview(e.clientX,e.clientY);
    }
    this.cancel();
  };
  cancel = () => {
    window.clearTimeout(this.timer);
    this.active = undefined;
    this.lens.hidden = true;
  };
  dispose(): void {
    this.cancel();
    this.events.abort();
    this.lens.remove();
  }
}
