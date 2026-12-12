import { TRANSPORT, type TransportId } from '../campaign/content';

// The small map glyphs use the same local origin as the depot marks. Airframes point north.
export const vehiclePaths: Record<TransportId, string> = {
  scout: 'M0-6 3 2 0 5-3 2ZM-3 0-6-3M3 0 6-3M-8-3h4m8 0h4M-2 6h4',
  cargo: 'M-2-3h4v6h-4zM-4-4 4 4M-4 4 4-4M-7-5a2 2 0 1 0 4 0 2 2 0 1 0-4 0M3-5a2 2 0 1 0 4 0 2 2 0 1 0-4 0M-7 5a2 2 0 1 0 4 0 2 2 0 1 0-4 0M3 5a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
  heavy: 'M-3-6h6V6h-6zM-6-4v8M6-4v8M-8 0H8M-7-4h4m6 0h4M-7 4h4m6 0h4',
  courier: 'M0-8 7 3 2 1 0 7-2 1-7 3ZM0-4v4',
  stratospheric: 'M0-7 2-2 9 0 8 2 1 1 2 6h-4l1-5-7 1-1-2 7-2Z',
  modular: 'M-3-3 0-6 3-3V5h-6zM-5-5h-2v9h2zM5-5h2v9H5zM-3 0h6',
  orbital: 'M0-8Q3-6 3 0L7 5 2 4 1 7h-2l-1-3-5 1 4-5Q-3-6 0-8ZM-1-2h2',
  crawler: 'M-8-4H1L0 1h-6ZM2-2h3l3 3v2H6m-4 0h-4M-6 4a2 2 0 1 0 4 0 2 2 0 1 0-4 0M2 4a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
  tanker: 'M-5-4h4a3 3 0 0 1 0 6h-4a3 3 0 0 1 0-6ZM-3-4v6M4 2v-4h2l2 4zM-5 5h1m3 0h1m5 0h1',
  service: 'M-8 2H7V0L5-2H3v4M-6 2v-5l7-3v4M-5 5h2m6 0h2',
  train: 'M-8-3h7v5h-7zM1 2v-7h4l3 4v3ZM2-2h4M-7 5H7M-5 2v3M4 2v3',
};

export function vehicleMark(id: TransportId): string {
  return `<path data-silhouette="${id}" stroke-linecap="round" stroke-linejoin="round" d="${vehiclePaths[id]}"/>`;
}

export function vehicleIcon(id: TransportId): string {
  return `<svg viewBox="-11 -11 22 22" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">${vehicleMark(id)}</svg>`;
}

type Point = [number, number, number];
type Paint = readonly [string, string, string];
// Roof, flank and front. Rigid panels share the industrial palette of the factory.
const chalk: Paint = ['#fcfcf7','#b2c2c6','#83979e'];
const iron: Paint = ['#526972','#2d414b','#192d38'];
const rubber: Paint = ['#314750','#162832','#11212a'];
const amber: Paint = ['#ffd07c','#ed8e32','#b85b1b'];
const teal: Paint = ['#67d0c3','#228f8f','#17606e'];
const red: Paint = ['#f88960','#cc5032','#982f27'];
const sea: Paint = ['#89c2df','#4285ad','#2e5774'];
const glass: Paint = ['#44758a','#193f52','#112e41'];

function illustration(id: TransportId) {
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  const parts: string[] = [];
  function point([x,y,z]: Point): string {
    const u = x*.91 - y*.59, v = x*.31 + y*.48 - z;
    left = Math.min(left,u); right = Math.max(right,u);
    top = Math.min(top,v); bottom = Math.max(bottom,v);
    return u.toFixed(1) + ',' + v.toFixed(1);
  }
  function face(color: string, ...points: Point[]) {
    parts.push(`<polygon points="${points.map(point).join(' ')}" fill="${color}"/>`);
  }
  function line(color: string, width: number, ...points: Point[]) {
    parts.push(`<polyline points="${points.map(point).join(' ')}" stroke="${color}" stroke-width="${width}" fill="none"/>`);
  }
  function box(x:number,y:number,z:number,l:number,w:number,h:number,paint:Paint) {
    const a=x-l/2, b=x+l/2, c=y-w/2, d=y+w/2, t=z+h;
    face(paint[1],[a,d,z],[b,d,z],[b,d,t],[a,d,t]);
    face(paint[2],[b,c,z],[b,d,z],[b,d,t],[b,c,t]);
    face(paint[0],[a,c,t],[b,c,t],[b,d,t],[a,d,t]);
  }
  function disc(x:number,y:number,z:number,r:number,axis:'y'|'z'|'x',color:string) {
    const ring:Point[] = Array.from({length:24},(_,i) => {
      const a = r*Math.sin(i*Math.PI/12), b = r*Math.cos(i*Math.PI/12);
      if (axis === 'z') return [x+a,y+b,z];
      if (axis === 'x') return [x,y+a,z+b];
      return [x+a,y,z+b];
    });
    face(color,...ring);
  }
  function rotor(x:number,y:number,z:number,r:number,paint:Paint,duct:boolean) {
    if (duct) {
      disc(x,y,z-3,r,'z',iron[1]); disc(x,y,z,r,'z',paint[0]);
      disc(x,y,z,r*.82,'z',rubber[1]);
    } else {
      box(x,y,z-6,9,9,6,paint);
      disc(x,y,z-1,r,'z','#52697226');
    }
    const blade = duct ? chalk[1] : rubber[0];
    for (const a of [.22,1.79]) {
      const reach = r*(duct ? .76 : .94), u=reach*Math.cos(a), v=reach*Math.sin(a);
      line(blade,2.4,[x-u,y-v,z],[x+u,y+v,z]);
    }
    disc(x,y,z+1,3,'z',duct ? paint[0] : chalk[0]);
  }
  function container(x:number,y:number,z:number,l:number,w:number,h:number,paint:Paint) {
    box(x,y,z,l,w,h,paint);
    for(let i=3;i<l-2;i+=5) line(paint[2],1.3,[x-l/2+i,y+w/2,z+2],[x-l/2+i,y+w/2,z+h-2]);
    for (const s of [-1,1]) {
      const rail = x+s*(l/2-1);
      line(iron[1],1.8,[rail,y+w/2,z],[rail,y+w/2,z+h],[rail,y-w/2,z+h]);
    }
    line(chalk[0],2.2,[x+l/2,y-w*.24,z+5],[x+l/2,y+w*.24,z+5]);
  }
  function truckCab(x:number,w:number,z:number,paint:Paint) {
    box(x,0,z,23,w,11,paint);
    box(x-1,0,z+11,20,w-2,11,glass);
    box(x-1,0,z+22,22,w,3,chalk);
    box(x+11,0,z,4,w+1,4,iron);
    for(const s of [-1,1]) box(x+11,s*w*.33,z+6,3,6,2,chalk);
    for(let i=0;i<3;i++) line(rubber[1],1.4,[x+12,-6,z+5+2*i],[x+12,6,z+5+2*i]);
  }
  function wheel(x:number,y:number,r:number) {
    disc(x,y-4,r,r,'y',rubber[2]); disc(x,y,r,r,'y',rubber[1]);
    disc(x,y,r,r*.62,'y',iron[0]); disc(x,y,r,r*.39,'y',chalk[1]);
    disc(x,y,r,r*.19,'y',rubber[1]);
  }
  function drone(kind:'scout'|'cargo'|'heavy') {
    const heavy=kind==='heavy', small=kind==='scout';
    const paint=heavy ? red : small ? teal : amber;
    const span=small ? 20 : heavy ? 43 : 33, length=small ? 19 : heavy ? 48 : 34;
    const height=small ? 11 : heavy ? 34 : 24;
    const arms=heavy ? [-length,0,length] : [-length,length];
    for(const s of [-1,1]) {
      line(iron[1],3,[-length*.69,s*10,3],[length*.69,s*10,3],[length*.78,s*10,6]);
      for (const end of [-1,1]) line(iron[0],2.7,[end*length*.54,s*10,3],[end*length*.42,s*7,height]);
    }
    if (!small) container(-2,0,5,length*1.35,heavy?29:22,height-8,heavy ? amber : teal);
    else { box(12,0,4,9,10,9,iron); disc(17,0,8,3,'x',sea[0]); }
    for (const y of [-span,span]) {
      if(heavy) box(0,y,height,2*length,5,5,iron);
      for(const x of arms) {
        line(iron[1],heavy?7:4,[x*.56,0,height],[x,y,height+3]);
        line(chalk[1],2,[x*.56,0,height+2],[x,y,height+5]);
      }
    }
    box(0,0,height-3,length*1.64,small?12:23,8,iron);
    box(-2,0,height+4,length*1.57,small?13:24,5,chalk);
    box(-3,0,height+9,length*.81,small?10:21,3,paint);
    box(length*.69,0,height+3,9,small?11:21,5,glass);
    for(let i=0;i<3;i++) box(-length*.57+i*3,0,height+9,1.3,small?7:13,1,iron);
    for(const x of arms) {
      line(iron[1],heavy?6:4,[x*.55,9,height+4],[x,span,height+5]);
      line(chalk[1],2,[x*.55,9,height+6],[x,span,height+7]);
    }
    for (const y of [-span,span]) for(const x of arms)
      rotor(x,y,height+9,small ? 12 : heavy ? 18 : 16,paint,!small);
  }
  function plane(kind:'courier'|'stratospheric'|'orbital') {
    const orbit=kind==='orbital', high=kind==='stratospheric';
    const span=high?99:orbit?46:37, back=high?-19:orbit?-40:-26;
    const paint=high ? sea : orbit ? red : teal;
    for(const s of [-1,1]) {
      face(iron[1],[-32,s*4,2],[back,s*span,2],[back+8,s*span,2],[29,s*4,2]);
      face(chalk[0],[-32,s*4,5],[back,s*span,5],[back+8,s*span,5],[29,s*4,5]);
      face(paint[1],[back,s*span,5],[back+8,s*span,5],[back+12,s*span*.85,5],[back,s*span*.85,5]);
      line(iron[0],1,[-19,s*9,5],[back+4,s*span*.85,5]);
      if(!orbit) {
        box(-2,s*span*.54,4,24,7,7,paint);
        disc(10,s*span*.54,7,3,'x',rubber[1]);
      } else {
        box(-28,s*13,3,29,9,10,iron);
        box(-30,s*13,13,22,6,2,paint);
      }
    }
    const w=orbit?11:7;
    box(-4,0,1,58,w*2,15,chalk);
    face(chalk[0],[25,-w,16],[49,0,6],[25,w,16]);
    face(iron[0],[25,w,1],[49,0,6],[25,w,16]);
    face(glass[1],[20,-w,16],[30,-w*.75,14],[34,0,12],[30,w*.75,14],[20,w,16]);
    box(-4,0,16,30,w*1.6,2,paint);
    for (let i=0;i<4;i++) box(-16+i*7,w,9,4,1,3,glass);
    for(const s of (orbit ? [0] : [-1,1])) {
      face(paint[1],[-32,s*w,16],[-40,s*w,orbit ? 41 : 31],[-32,s*w,orbit ? 41 : 31],[-14,s*w,16]);
      line(chalk[0],2,[-37,s*w,26],[-29,s*w,26]);
    }
  }
  function shuttle() {
    for(const y of [-25,25]) {
      box(0,y,5,86,11,11,iron);
      box(0,y,16,73,11,5,teal);
      for (const x of [-34,34]) {
        box(x,y,6,18,14,14,chalk);
        disc(x+9,y,13,6,'x',iron[2]); disc(x+9,y,13,3,'x',teal[0]);
      }
    }
    for(const x of [-26,23]) box(x,0,14,8,48,5,iron);
    for(const x of [-28,-7,14]) container(x,0,7,20,28,21, x===-7 ? amber : chalk);
    box(33,0,11,18,29,12,teal); box(35,0,23,13,26,6,glass);
  }
  function ground(kind:'crawler'|'tanker'|'service') {
    const big=kind==='crawler', tanker=kind==='tanker';
    const width=big ? 36 : 28, r=big ? 12 : 8;
    const axles=tanker?[-49,-31,10,40]:big?[-35,-8,32]:[-36,-17,27];
    for(const x of axles) wheel(x,-width/2+3,r);
    box(0,0,r, tanker ? 118:94,width,7,iron);
    truckCab(tanker?44:32,width,r+5,big ? amber : tanker ? teal : red);
    if(big) {
      for (const s of [-1,1]) face(amber[1],[-44,s*20,20],[-56,s*20,42],[19,s*20,42],[13,s*20,20]);
      face(amber[0],[-56,-20,42],[19,-20,42],[19,20,42],[-56,20,42]);
      face(iron[0],[-51,-17,42],[14,-17,42],[14,17,42],[-51,17,42]);
      for(let x=-42;x<12;x+=11) line(amber[2],3,[x,20,22],[x-3,20,40]);
    } else if(tanker) {
      disc(-43,0,29,15,'x',chalk[1]);
      face(chalk[1],[-43,-11,40],[13,-11,40],[13,11,18],[-43,11,18]);
      face(chalk[1],[-43,11,18],[13,11,18],[13,15,29],[-43,15,29]);
      face(chalk[1],[-43,15,29],[13,15,29],[13,7,42],[-43,7,42]);
      face(chalk[0],[-43,-10,40],[13,-10,40],[13,0,44],[-43,0,44]);
      face(chalk[0],[-43,0,44],[13,0,44],[13,7,42],[-43,7,42]);
      face(teal[1],[-43,15,28],[13,15,28],[13,14,34],[-43,14,34]);
      disc(13,0,29,15,'x',chalk[2]); disc(14,0,29,12,'x',chalk[1]);
      for(const x of [-34,-4]) {
        line(iron[0],2,[x,-11,40],[x,0,44],[x,11,40],[x,15,31],[x,12,20]);
        box(x,0,44,7,7,2,teal);
      }
    } else {
      container(-11,0,14,43,27,15,chalk);
      box(-36,0,14,16,27,20,red);
      line(iron[1],9,[-36,0,31],[-26,0,53],[17,0,42]);
      line(red[0],5,[-36,0,32],[-26,0,54],[17,0,43]);
      line(iron[2],1.7,[17,0,43],[17,0,30],[14,0,28],[12,0,31]);
      box(32,0,41,4,17,3,amber);
    }
    for(const x of axles) wheel(x,width/2+3,r);
  }
  function train() {
    for(const y of [-9,9]) box(0,y,0,194,2,2,iron);
    for(const x of [-62,0,62]) {
      box(x,0,6,61,24,5,iron);
      for(const offset of [-22,-12,12,22]) wheel(x+offset,11,5);
      if(x!==62) container(x,0,11,55,23,22,x===0 ? teal : amber);
      else {
        box(53,0,11,38,23,19,iron);
        for(let i=0;i<7;i++) box(37+4*i,12,15,2,1,12,chalk);
        truckCab(79,24,11,amber);
        for(const y of [-7,7]) line(glass[1],2,[40,y,30],[49,y,41],[59,y,30]);
        box(49,0,41,4,21,2,iron);
      }
    }
  }
  switch(id) {
    case 'scout': case 'cargo': case 'heavy': drone(id); break;
    case 'stratospheric': case 'courier': case 'orbital': plane(id); break;
    case 'modular': shuttle(); break;
    case 'crawler': case 'tanker': case 'service': ground(id); break;
    case 'train': train(); break;
  }
  const scale=Math.min(244/(right-left),111/(bottom-top),id==='scout' ? 1.57 : 2.2);
  return `<symbol id="fleet-art-${id}" viewBox="0 0 280 140">
    <g transform="translate(140 67) scale(${scale.toFixed(3)}) translate(${-(left+right)/2} ${-(top+bottom)/2})" stroke-linejoin="round" stroke-linecap="round">${parts.join('')}</g></symbol>`;
}

// One set of geometry per dashboard. All cards and the assembly selector reference it.
let library = '';
export function fleetLibrary() {
  library ||= `<svg width="0" height="0" aria-hidden="true" style="position:absolute"><defs>${(Object.keys(TRANSPORT) as TransportId[]).map(illustration).join('')}</defs></svg>`;
  return library;
}

export function vehiclePortrait(id: TransportId) {
  return `<svg class="vehicle-portrait" data-model="${id}" viewBox="0 0 280 140" role="img" aria-label="${TRANSPORT[id][0]}">
    <ellipse cx="140" cy="111" rx="${id==='scout'?48:86}" ry="8" fill="#263e4d" opacity=".09"/>
    <use href="#fleet-art-${id}"/></svg>`;
}
