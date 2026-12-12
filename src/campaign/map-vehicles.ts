import { vehicleMark } from '../render/transport-art';
import type { CampaignView, Drone } from './model';
import { vehicleLabel, vehicleNumber } from './vehicle-labels';
import { journey } from './journey';
import { safe } from './world-ui';

const crate = '<rect x="-7" y="7" width="14" height="11" rx="1"/><polyline points="-6,8 6,17 6,8 -6,17"/>';
const badges = {
  charging: '<polygon points="1,-6 -4,1 0,1 -1,6 4,-1 0,-1"/>',
  maintenance: '<polyline points="-4,5 1,0 4,-1 5,-4 2,-2 0,-4 2,-6 -2,-5 -2,-1 -6,3 -4,5"/>',
  waiting: '<text y="4">!</text>',
};

export function mapVehicle(view: CampaignView, drone: Drone, tracked: boolean, lesson: boolean, count: number) {
  const id = drone.vehicle ?? 'cargo';
  const j = journey(view,drone);
  const number = vehicleNumber(drone);
  const badge = j.waiting ? badges.waiting : drone.phase === 'charging' || drone.phase === 'maintenance' ? badges[drone.phase] : '';
  const label = count > 1 ? 'Транспорт на базе · ' + count : [vehicleLabel(drone),j.status,j.manifest,j.path].join(' · ');
  return `<g class="frontier-drone" ${lesson ? 'role="img"' : 'role="button" tabindex="0"'} data-aircraft="${safe(drone.id)}" data-phase="${drone.phase}"
    data-load="${j.amount}" aria-pressed="${tracked}" aria-label="${safe(label)}"><title>${safe(label)}</title>
    <line class="vehicle-leader"/>
    <g class="vehicle-pin"><circle class="frontier-drone-marker" r="10"/>${vehicleMark(id)}</g>
    ${lesson ? '' : `<g class="vehicle-detail">
      <use href="#fleet-art-${id}" x="-40" y="-25" width="80" height="40" stroke="none"/>
      <rect x="-36" y="-21" width="72" height="32" fill="transparent" stroke="none"/>
      ${/^\d{1,4}$/.test(number) ? `<g class="vehicle-number"><rect x="-43" y="-21" width="26" height="13" rx="2"/><text x="-30" y="-11">${number}</text></g>` : ''}</g>
      ${j.amount ? `<g class="vehicle-crate${j.loading ? ' is-loading' : ''}">${crate}</g>` : ''}
      ${j.unloading ? `<g class="vehicle-crate is-unloading">${crate}</g>` : ''}
      ${badge || count > 1 ? `<g class="vehicle-badge"><circle r="8"/>${count > 1 ? '<text y="3">'+count+'</text>' : badge}</g>` : ''}`}
  </g>`;
}

// Keep the physical point fixed. Only displace the label/model, with a leader
// to the actual position when two vehicles cross or share a berth.
export function markerSlot(anchor: {x:number;y:number}, occupied: {x:number;y:number}[], large: boolean) {
  const w = large ? 81 : 30;
  const h = large ? 47 : 31;
  for (let ring = 0; ring <= occupied.length; ring++) {
    for (let i = 0; i <= 2 * ring; i++) {
      const col = Math.ceil(i / 2) * (i % 2 ? 1 : -1);
      const row = ring - Math.abs(col);
      for (const sign of [-1,1]) {
        const x = anchor.x + col * w, y = anchor.y + sign * row * h;
        if (occupied.every(p => Math.abs(p.x-x) >= w-1 || Math.abs(p.y-y) >= h-1)) {
          occupied.push({x,y});
          return {x,y};
        }
      }
    }
  }
  return anchor;
}
