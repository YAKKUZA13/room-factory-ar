import { projectCaptions, projectLayers } from './project-art';
import { goalState, isGoal, HOLD_CYCLES } from './strategy';
import { mapVehicle, markerSlot } from './map-vehicles';
import { journey, renderMinute } from './journey';
import { vehicleLabel } from './vehicle-labels';
import { ITEM_LABELS } from '../core/recipes';
import { FIELD_KIND, neighbors, type Sector } from './content';
import { basemap, MAP_HEIGHT as height, MAP_WIDTH as width } from './cartography';
import { PARKS_PER_SECTOR, PLOTS_PER_PARK } from './factory-sites';
import { flightEndpoints } from './flight';
import { warehouseLoad, factoryId, FACTIONS, FACTION_NAMES, type CampaignView, type Drone, type Warehouse } from './model';
import { planTransportLeg, transportMode } from './transport';
import { safe } from './world-ui';

const radius = 43;
type Point = { x: number; y: number };
const markerZoom = 9;

const depotIcon = '<path d="M-9-4 0-9 9-4V7H-9zM-5 0H5M-5 3H5"/>';
const factoryIcon = '<path d="M-7 6V-1l4 2v-4l4 3v-4h5V6z"/>';
const constructionIcon = '<path d="M-6 7h12M-2 7V-7M-7-3l5-4 8 4H-7M4-3v5l-2 2"/>';
const forceIcon = '<path d="M-5 2 0-3 5 2M-5 6 0 1 5 6"/>';
const sites: Record<Sector['kind'], string> = {
  base: '<path d="m0-13 12 7v12L0 13-12 6V-6zM-5 5V-5H5V5z"/>',
  mine: '<path d="M-8 9 2-1M-7-7c5-4 12-4 16 1l2 5M-5-9 9 4"/>',
  power: '<path d="M2-12 -7 2h7l-2 10L8-2H1z"/>',
  industrial: '<path d="M-10 9V-3l7 4v-6l7 4V-9h5V9zM-6 5h2m5 0h2m4 0h2"/>',
  logistic: '<path d="M-10-4 0-10 10-4v9L0 11l-10-6zM-10-4 0 2l10-6M0 2v9"/>',
  strategic: '<path d="M0-12 12 0 0 12-12 0zM-4 0h8M0-4v8"/>',
  plains: '<path d="M-5 2 0-3 5 2"/>',
};

function project(sector: Sector): Point {
  return { x: width / 2 + Math.sqrt(3) * radius * (sector.q + sector.r / 2), y: height / 2 + 1.5 * radius * sector.r };
}

function parkCenter(sector: Sector, park: number): Point {
  const center = project(sector);
  const mirror = sector.q > 0 ? -1 : 1;
  return { x: center.x + (park % 2 ? 17 : -17) * mirror, y: center.y + (park < 2 ? -17 : 19) };
}

function factoryPoint(sector: Sector, plot: number): Point {
  const park = parkCenter(sector, Math.floor(plot / PLOTS_PER_PARK));
  const lot = (plot % PLOTS_PER_PARK + 41) % PLOTS_PER_PARK;
  return { x: park.x + (lot % 12 - 5.5) * 1.8 * (sector.q > 0 ? -1 : 1), y: park.y + (Math.floor(lot / 12) - 3.5) * 1.9 };
}

function polylinePosition(nodes: readonly Point[], progress: number) {
  const segments = nodes.slice(1).map((to, index) => {
    const from = nodes[index]!;
    return { from, dx: to.x - from.x, dy: to.y - from.y, length: Math.hypot(to.x - from.x, to.y - from.y) };
  }).filter(segment => segment.length > 0);
  if (!segments.length) return { ...nodes[0]!, angle: 0 };
  let distance = segments.reduce((total, segment) => total + segment.length, 0) * progress;
  const last = segments.at(-1)!;
  for (const segment of segments) {
    if (distance <= segment.length || segment === last) {
      const ratio = Math.min(1, distance / segment.length);
      return { x: segment.from.x + segment.dx * ratio, y: segment.from.y + segment.dy * ratio,
        angle: Math.atan2(segment.dy, segment.dx) * 180 / Math.PI + 90 };
    }
    distance -= segment.length;
  }
  return { ...nodes.at(-1)!, angle: 0 };
}

const hex = Array.from({ length: 6 }, (_, index) => {
  const angle = (index * 60 - 90) * Math.PI / 180;
  return `${((radius - 0.9) * Math.cos(angle)).toFixed(2)},${((radius - 0.9) * Math.sin(angle)).toFixed(2)}`;
}).join(' ');

export function mapIcon(kind: 'depot'): string {
  const icon = { depot:depotIcon }[kind];
  return `<svg viewBox="-12 -12 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">${icon}</svg>`;
}

interface SceneSelection {
  sector: number; depot: string | null; drone: string | null; from: string | null; to: string | null;
  choosing?: boolean;
  lesson?: { source: string; hub: string; choosing: boolean };
}
type SceneAction = (data: DOMStringMap) => void;

export function createMapScene(host: HTMLElement, activate: SceneAction) {
  host.innerHTML = `
    <div class="frontier-map-viewport">
      <svg class="frontier-scene" viewBox="0 0 ${width} ${height}" preserveAspectRatio="xMidYMid meet" role="group" tabindex="0" aria-label="Интерактивная карта континента">
        <g class="frontier-camera">
          ${basemap()}
          <g class="frontier-parks" aria-hidden="true"></g><g class="frontier-cells"></g><g class="frontier-lines"></g>
          <g class="frontier-depots"></g><g class="frontier-aircraft"></g>
          <g class="frontier-forces" aria-hidden="true"></g><g class="frontier-marches" aria-hidden="true"></g>
        </g>
      </svg>
      <h2 class="frontier-map-heading">Карта рубежа</h2>
      <div class="frontier-zoom" aria-label="Масштаб карты">
        <button type="button" class="icon-btn" data-map-zoom="in" aria-label="Приблизить">+</button>
        <button type="button" class="icon-btn" data-map-zoom="out" aria-label="Отдалить">−</button>
        <button type="button" class="icon-btn" data-map-zoom="reset" aria-label="Показать весь континент">◎</button>
        <button type="button" class="icon-btn" data-map-zoom="factory" aria-label="Показать мой завод">${mapIcon('depot')}</button>
        <button type="button" class="icon-btn" data-map-boundaries aria-pressed="false" aria-label="Границы секторов">◇</button>
      </div>
      <div class="trip-strip" hidden></div>
      <div class="frontier-legend"><span data-owner="foundry">${FACTION_NAMES.foundry}</span><span data-owner="relay">${FACTION_NAMES.relay}</span><span data-owner="neutral">Нейтральные</span><span class="legend-rail">Магистраль</span><span class="legend-forces">Техника</span></div>
    </div>`;
  const viewport = host.querySelector<HTMLElement>('.frontier-map-viewport')!;
  const svg = host.querySelector<SVGSVGElement>('svg')!;
  const camera = svg.querySelector<SVGGElement>('.frontier-camera')!;
  const cells = svg.querySelector<SVGGElement>('.frontier-cells')!;
  const parks = svg.querySelector<SVGGElement>('.frontier-parks')!;
  const paths = svg.querySelector<SVGGElement>('.frontier-lines')!;
  const depots = svg.querySelector<SVGGElement>('.frontier-depots')!;
  const fleet = svg.querySelector<SVGGElement>('.frontier-aircraft')!;
  const forces = svg.querySelector<SVGGElement>('.frontier-forces')!;
  const marches = svg.querySelector<SVGGElement>('.frontier-marches')!;
  const strip = viewport.querySelector<HTMLElement>('.trip-strip')!;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  let shown: Drone[] = [];
  let grouped = new Map<string,number>();
  let following = '';
  let lastLeg = '';
  const layers = new WeakMap<Element, string>();
  let view: CampaignView | undefined;
  let selected: SceneSelection | undefined;
  let points = new Map<string, Point>();
  let factories = new Map<number, Warehouse[]>();
  let facilities: Warehouse[] = [];
  let clusters = new Map<string, { location: Point; zoom: number; sector: number }>();
  let zoom = 1;
  let pan = { x: 0, y: 0 };
  let dragged = false;
  let frame = 0;
  let visible = false;

  function layer(element: SVGElement, markup: string): void {
    if (layers.get(element) === markup) return;
    const active = document.activeElement;
    const target = active instanceof SVGElement && element.contains(active)
      ? ['sector', 'depot', 'aircraft', 'cluster'].map(key => [key, active.dataset[key]] as const).find(entry => entry[1])
      : undefined;
    element.innerHTML = markup;
    layers.set(element, markup);
    if (target) element.querySelector<SVGElement>(`[data-${target[0]}="${CSS.escape(target[1]!)}"]`)?.focus({ preventScroll: true });
  }

  function transform(): void {
    camera.setAttribute('transform', `translate(${width / 2 + pan.x} ${height / 2 + pan.y}) scale(${zoom}) translate(${-width / 2} ${-height / 2})`);
    const detail = zoom >= 5 ? 'site' : zoom >= 2.8 ? 'region' : 'continent';
    if (svg.dataset.detail !== detail) {
      svg.dataset.detail = detail;
      paintFleet();
    }
    paintDepots();
    paintForces();
    paintVehicles();
  }

  function locate(latest: CampaignView): void {
    points = new Map();
    factories = new Map();
    facilities = [];
    const facilityCount = new Map<number, number>();
    const projectCount = new Map<number, number>();
    for (const store of latest.warehouses) {
      const sector = latest.world!.sectors[store.sector]!;
      if (store.plot !== undefined) {
        points.set(store.id, factoryPoint(sector, store.plot));
        const group = factories.get(store.sector) ?? [];
        group.push(store);
        factories.set(store.sector, group);
      } else if (store.park !== undefined) {
        const park = parkCenter(sector, store.park);
        points.set(store.id, { x: park.x, y: park.y + (store.park < 2 ? -10 : 10) });
        facilities.push(store);
      } else if (store.project) {
        const index = projectCount.get(store.sector) ?? 0;
        const center = project(sector);
        points.set(store.id, { x: center.x + (index % 3 - 1) * 19, y: center.y - 4 + Math.floor(index / 3) * 10 });
        facilities.push(store);
        projectCount.set(store.sector, index + 1);
      } else {
        const index = facilityCount.get(store.sector) ?? 0;
        const center = project(sector);
        points.set(store.id, { x: center.x + index * 15, y: center.y + 23 });
        facilities.push(store);
        facilityCount.set(store.sector, index + 1);
      }
    }
  }

  function onScreen(point: Point): boolean {
    const x = (point.x - width / 2) * zoom + pan.x + width / 2;
    const y = (point.y - height / 2) * zoom + pan.y + height / 2;
    return x >= -32 && x <= width + 32 && y >= -32 && y <= height + 32;
  }

  function paintDepots(): void {
    if (!view?.world || !selected) return;
    const own = factoryId(view.player.id);
    const { depot, lesson } = selected;
    const tracked = !lesson && !selected.from && !selected.to && view.drones.find(d => d.id === selected!.drone && d.flight);
    const trip = tracked && journey(view,tracked);
    const from = trip ? trip.from : selected.from;
    const to = trip ? trip.to : selected.to;
    clusters = new Map();
    const markers: string[] = [];
    const foreground: string[] = [];
    const pixel = 1 / (screenScale() || 1);
    const scale = ((lesson ? pixel : Math.max(1, Math.min(pixel, zoom < 2.8 ? 1.57 : 3))) / zoom).toFixed(4);
    function showStore(store: Warehouse): void {
      const point = points.get(store.id)!;
      if (!onScreen(point)) return;
      const factory = store.plot !== undefined;
      const waypoint = store.id === from ? '1' : store.id === to ? '2' : '';
      const pressed = Boolean(waypoint || store.id === depot);
      if (store.park !== undefined && zoom < 2.8 && !pressed) return;
      const name = safe(store.label);
      if (lesson) {
        const hub = store.id === lesson.hub;
        if (!hub && store.id !== lesson.source) return;
        const enabled = hub && lesson.choosing;
        foreground.push(`<g transform="translate(${point.x} ${point.y}) scale(${scale})" class="frontier-depot delivery-pin"
          data-depot="${safe(store.id)}" data-choosing="${enabled}" aria-label="${name}" ${enabled ? 'role="button" tabindex="0"' : 'role="img"'}>
          <title>${name}</title><circle r="20"/>${hub ? depotIcon : factoryIcon}
          <text y="${hub ? 36 : -27}">${name}</text></g>`);
        return;
      }
      const terminal = store.park !== undefined;
      const detailed = zoom >= markerZoom && (factory || terminal || !store.project);
      const size = detailed ? Math.min((factory ? 1.72 : 3.2) / 24, 1.7 * pixel / zoom) : Number(scale);
      const construction = store.project && zoom >= 5 && !waypoint
        ? `<rect class="map-site" x="-26" y="-13" width="52" height="26" rx="3"/>
           <g class="project-art" transform="scale(.36) translate(-68 -32)">${projectLayers(store.project,store.projectModules ?? [])}</g>` : '';
      const symbol = factory ? factoryIcon : store.project ? constructionIcon : depotIcon;
      const building = `<g class="park-building">
        <rect x="-11" y="-9" width="22" height="18" rx="2"/>
        <path d="M-9-3 0-7 9-3V6H-9Z" fill="#859ca3"/><path d="M-9-3H9L0-7Z" fill="#f3f5ed"/>
        ${factory ? '<path d="M-7-4V-9H-4V-5M-6 0H-3M0 0H3M-6 3H-3M0 3H3"/>' :
          '<path d="M-7 6V0H-1V6M2 6V0H7V6" fill="#ffe0a2"/>'}
        </g>`;
      const label = pressed && zoom >= 2.8 ? (waypoint ? waypoint + ' · ' : '') + name : '';
      const other = waypoint && points.get((waypoint === '2' ? from : to) ?? '');
      const offset = other && (point.y > other.y || point.y === other.y && waypoint === '2') ? 30 : -24;
      const compact = zoom < markerZoom && pixel > 1.5;
      const caption = label && store.project ? (waypoint ? waypoint + ' · ' : '') + projectCaptions[store.project]
        : compact && label ? name.replace('Сборочный хаб','Хаб').split(' · ').at(-1) : label;
      (pressed ? foreground : markers).push(`<g transform="translate(${point.x} ${point.y}) scale(${size})" class="frontier-depot${factory ? ' frontier-factory-site' : terminal ? ' frontier-park-depot' : ''}"
        role="button" tabindex="0" data-depot="${safe(store.id)}" data-waypoint="${waypoint}" data-personal="${store.id === own}" aria-label="${name}" aria-pressed="${pressed}">
        <title>${name} · ${warehouseLoad(store)}/${store.capacity}</title>
        ${construction || (detailed ? building : `<circle r="${factory ? 7.5 : 10}"/>${waypoint ? `<text y="3">${waypoint}</text>` : symbol}`)}
        ${label ? `<text class="frontier-depot-label" transform="scale(${pixel / zoom / size})" y="${compact ? (offset < 0 ? -13 : 20) : offset}">${caption}</text>` : ''}</g>`);
    }

    function showCluster(sector: Sector, key: string, location: Point, count: number, next: number, rival = false): void {
      if (!onScreen(location)) return;
      clusters.set(key, { location, zoom: next, sector: sector.id });
      const owner = rival ? (view!.player.faction === 'foundry' ? 'relay' : 'foundry') : view!.player.faction;
      const description = `${sector.name} · ${rival ? 'Заводов другой фракции' : 'Заводов'}: ${count}`;
      markers.push(`<g transform="translate(${location.x} ${location.y}) scale(${scale})" class="frontier-cluster" role="button" tabindex="0"
        data-cluster="${key}" data-owner="${owner}" aria-label="${safe(description)}"><title>${safe(description)}</title>
        <rect x="-13" y="-8" width="26" height="16" rx="3"/><text y="3">${count}</text></g>`);
    }

    const pinned: Warehouse[] = [];
    for (const [sectorId, group] of factories) {
      const sector = view.world.sectors[sectorId]!;
      if (group.length <= 4 || zoom >= markerZoom) {
        group.forEach(showStore);
        continue;
      }
      pinned.push(...group.filter(store => store.id === from || store.id === to || store.id === depot));
      if (zoom < 2.8) {
        const center = project(sector);
        showCluster(sector, `sector-${sectorId}`, { x: center.x + 14, y: center.y - 11 }, group.length, 3.5);
      } else {
        for (let park = 0; park < PARKS_PER_SECTOR; park++) {
          const count = group.filter(store => Math.floor(store.plot! / PLOTS_PER_PARK) === park).length;
          const center = parkCenter(sector,park);
          if (count) showCluster(sector, `park-${sectorId}-${park}`, {x:center.x, y:center.y + (park < 2 ? 5 : -5)}, count, 11);
        }
      }
    }
    for (const [id, count] of Object.entries(view.rivalFactories)) {
      const sector = view.world.sectors[Number(id)]!;
      const center = project(sector);
      showCluster(sector, `rival-${id}`, { x: center.x, y: center.y + 18 }, count!, 3.5, true);
    }
    facilities.forEach(showStore);
    pinned.forEach(showStore);
    layer(depots, markers.join('') + foreground.join(''));
  }

  function routePoints(from: string, to: string, waypoints?: readonly number[]): Point[] {
    const a = points.get(from);
    const b = points.get(to);
    if (!a || !b) return [];
    const intermediate = (waypoints ?? []).flatMap(id => {
      const sector = view?.world?.sectors[id];
      return sector ? [project(sector)] : [];
    });
    return [a, ...intermediate, b];
  }

  function routeLine(from: string, to: string, className: string, waypoints?: readonly number[]): string {
    if (from === to) return '';
    const nodes = routePoints(from, to, waypoints);
    if (!nodes.length) return '';
    const path = nodes.map(({ x, y }, index) => `${index ? 'L' : 'M'}${x} ${y}`).join('');
    return `<path class="${className}" d="${path}"/>`;
  }

  function plannedLine(drone: Drone | undefined, from: string | null, to: string | null, className: string): string {
    if (!view || !drone || !from || !to) return '';
    const source = view.warehouses.find(store => store.id === from);
    const target = view.warehouses.find(store => store.id === to);
    if (!source || !target) return '';
    const leg = planTransportLeg(view, drone, source, target);
    return leg.connected ? routeLine(from, to, className, leg.waypoints) : '';
  }

  function paintForces(): void {
    const world = view?.world;
    if (!world) return;
    const scale = Math.min(2.4,1.15/(screenScale()||1));
    layer(forces, world.sectors.map(sector => {
      const units = world.front?.sectors[sector.id]?.units;
      const stacks = FACTIONS.filter(faction => (units?.[faction] ?? 0) > 0);
      if (!stacks.length) return '';
      const position = project(sector);
      const anchor = { x: position.x, y: position.y - 26 / Math.sqrt(zoom) - 6 * scale / zoom };
      if (!onScreen(anchor)) return '';
      return stacks.map((faction, index) => {
        const x = anchor.x + (index - (stacks.length - 1) / 2) * 32 * scale / zoom;
        const quantity = units![faction]!;
        return `<g class="frontier-force" data-owner="${faction}" data-force-sector="${sector.id}"
          transform="translate(${x.toFixed(2)} ${anchor.y.toFixed(2)}) scale(${(scale / zoom).toFixed(4)})">
          <rect x="-15" y="-8" width="30" height="16" rx="3"/><g transform="translate(-7 -1)">${forceIcon}</g>
          <text x="6" y="3">${quantity > 99 ? '99+' : quantity}</text></g>`;
      }).join('');
    }).join(''));
  }

  function update(latest: CampaignView, selection: SceneSelection): void {
    if (!latest.world) return;
    view = latest;
    selected = selection;
    const sectors = latest.world.sectors;
    locate(latest);
    layer(parks, sectors.filter(sector => sector.r === 0 && Math.abs(sector.q) >= 3).map(sector =>
      Array.from({ length: PARKS_PER_SECTOR }, (_, index) => {
        const park = parkCenter(sector, index);
        const dock = index < 2 ? -1 : 1;
        return `<g transform="translate(${park.x} ${park.y})"><rect x="-11" y="-8" width="22" height="16" rx=".7"/>
          <g class="park-lots" transform="scale(1 ${dock})">
            <path d="M-10.7-5.7H10.7M-10.7-1.9H10.7M-10.7 1.9H10.7M-10.7 5.7H10.7"/>
            <path d="${Array.from({length:11},(_,n)=>'M'+((n-5)*1.8).toFixed(1)+' -7.5v15').join('')}"/>
            <path class="park-lane" d="M-10-3.8H10M-10 0H10M-10 3.8H10M0-7.9V10"/>
            <path class="park-stripe" d="M-10-3.8H10M-10 0H10M-10 3.8H10M0-7.9V10"/>
            <rect x="-3.6" y="8.3" width="7.2" height="2.7" rx=".25"/>
            <path class="park-bays" d="M-3.2 9h2M-3.2 9.6h2M-3.2 10.2h2M1.2 9h2M1.2 9.6h2M1.2 10.2h2"/>
          </g></g>`;
      }).join('')).join(''));
    layer(cells, selection.lesson ? '' : sectors.map(sector => {
      const center = project(sector);
      const isOperation = latest.world!.operations.some(operation => operation.sector === sector.id);
      const front = latest.world!.front?.sectors[sector.id];
      const units = FACTIONS.flatMap(faction => front?.units[faction]
        ? [`${FACTION_NAMES[faction]} · ${front.units[faction]} дронов`] : []);
      const status = units.length > 1 ? 'contested' : front?.claim?.faction ?? '';
      const main = sector.kind === 'base' || sector.q === 0 && sector.r === 0;
      const goal = isGoal(sector) && goalState(latest,latest.player.faction,sector);
      const adjacent = neighbors(sectors[selection.sector] ?? sector,sector) === 1;
      const title = [sector.name, ...(goal ? ['Цель сезона ' + goal.held + '/' + HOLD_CYCLES] : []),
        ...(adjacent ? ['Соседний сектор'] : []), ...(units.length > 1 ? ['Оспаривается'] : []), sector.material ? ITEM_LABELS[sector.material] : FIELD_KIND[sector.kind], ...units].join(' · ');
      return `<g transform="translate(${center.x.toFixed(2)} ${center.y.toFixed(2)})" class="frontier-hex${isOperation ? ' is-operation' : ''}" role="button" tabindex="0"
        data-sector="${sector.id}" data-adjacent="${adjacent}" data-goal="${goal ? goal.held : ''}" data-owner="${sector.owner ?? 'neutral'}" data-kind="${sector.kind}" data-frontier-status="${status}" aria-pressed="${sector.id === selection.sector}" aria-label="${safe(title)}">
        <title>${safe(title)}</title><polygon points="${hex}"/><g class="frontier-site-icon" transform="translate(0 ${main ? -11 : -4})">${sites[sector.kind]}</g>
        ${goal ? `<g class="goal-mark"><circle cy="-4" r="17"/><path d="M-6 15h5M1 15h5"/></g>` : ''}
        ${main ? `<text class="frontier-site-label" y="${sector.kind === 'base' ? -34 : 27}">${safe(sector.name)}</text>` : ''}
      </g>`;
    }).join(''));
    const rail = sectors.filter(sector => sector.rail);
    const track = rail.flatMap(from => rail.filter(to => to.id > from.id && neighbors(from, to) === 1).map(to => {
      const a = project(from);
      const b = project(to);
      const y = from.r === 0 && to.r === 0 ? -3 : 0;
      return `<path class="frontier-track" d="M${a.x} ${a.y + y}L${b.x} ${b.y + y}"/>`;
    })).join('');
    svg.classList.toggle('choosing-store', !!selection.choosing && !selection.lesson);
    const flights = latest.drones.flatMap(drone => {
      const cls = drone.id === selection.drone ? 'frontier-live is-tracked' : 'frontier-live';
      if (drone.flight?.length) {
        const leg = flightEndpoints(drone,latest.minute);
        return drone.flight.slice(1).map((stop, index) => {
          const start = drone.flight![index]!.warehouse;
          if (start === leg.from && stop.warehouse === leg.to) return routeLine(start,stop.warehouse,cls,stop.waypoints);
          if (drone.phase === 'pickup') return routeLine(start,stop.warehouse,'frontier-next',stop.waypoints);
          return '';
        });
      }
      return drone.route && drone.phase === 'idle' ? [plannedLine(drone, drone.route.from, drone.route.to, 'frontier-next')] : [];
    }).join('');
    const draftVehicle = latest.drones.find(drone => drone.id === selection.drone);
    const frontMovements = latest.world.front?.marches ?? [];
    const advances = frontMovements.map(march => {
      if (march.from === march.sector) return '';
      const from = project(sectors[march.from]!);
      const to = project(sectors[march.sector]!);
      return `<path class="frontier-advance" data-owner="${march.faction}" d="M${from.x} ${from.y}L${to.x} ${to.y}"/>`;
    }).join('');
    const plan = selection.lesson && !draftVehicle?.route
      ? plannedLine(draftVehicle, selection.lesson.source, selection.lesson.hub, 'frontier-planned')
      : plannedLine(draftVehicle, selection.from, selection.to, 'frontier-planned');
    layer(paths, track + flights + advances + plan);
    paintDepots();
    paintForces();
    paintFleet();
    const active = !selection.lesson && !selection.from && !selection.to && draftVehicle;
    strip.hidden = !active || active.phase === 'idle' && !active.route;
    if (active && !strip.hidden) {
      const t = journey(latest,active);
      const content = `<b>${safe(vehicleLabel(active))} · ${safe(t.status)}${t.eta === undefined ? '' : ' · '+t.eta+' мин'}</b>
        <span>${safe(t.reserved ? 'Резерв · ' + t.reserved : t.manifest)} · ${safe(t.path)}</span>`;
      if (strip.innerHTML !== content) strip.innerHTML = content;
    }
    if (following && following !== selection.drone) following = '';
    if (following && active && lastLeg !== legKey(active)) focusVehicle(active.id);
    layer(marches, frontMovements.map(march => `<g class="frontier-march" data-owner="${march.faction}" data-march-sector="${march.sector}">
      <circle r="8"/>${forceIcon}</g>`).join(''));
    animate();
  }

  function paintFleet() {
    if (!view || !selected) return;
    grouped = new Map();
    const bases = new Map<string,string>();
    shown = view.drones.filter(d => {
      if (selected!.lesson) return d.id === selected!.drone;
      if (zoom >= 2.8 || d.id === selected!.drone || d.route || d.flight || d.phase !== 'idle') return true;
      const first = bases.get(d.home);
      if (!first) { bases.set(d.home,d.id); return true; }
      grouped.set(first,(grouped.get(first) ?? 1) + 1);
      return false;
    });
    layer(fleet,shown.map(d => mapVehicle(view!,d,d.id === selected!.drone,!!selected!.lesson,grouped.get(d.id) ?? 1)).join(''));
  }

  function paintVehicles(): void {
    if (!view) return;
    const minute = renderMinute(view,Date.now(),reduced.matches);
    const occupied: Point[] = [];
    const scale = screenScale() || 1;
    const unit = (selected?.lesson ? 1.4 / scale : 1 / scale) / zoom;
    const large = zoom >= 5 && !selected?.lesson;
    const markers = fleet.children;
    for (const [index, drone] of shown.entries()) {
      const endpoints = flightEndpoints(drone, minute);
      const from = points.get(endpoints.from);
      const to = points.get(endpoints.to);
      const marker = markers[index]!;
      if (!from || !to) { marker.setAttribute('visibility', 'hidden'); continue; }
      marker.removeAttribute('visibility');
      const moving = endpoints.from !== endpoints.to;
      const position = endpoints.waypoints?.length ? polylinePosition(routePoints(endpoints.from, endpoints.to, endpoints.waypoints), endpoints.progress)
        : { x: from.x + (to.x - from.x) * endpoints.progress, y: from.y + (to.y - from.y) * endpoints.progress,
          angle: Math.atan2(to.y - from.y, to.x - from.x) * 180 / Math.PI + 90 };
      const anchor = {x:position.x/unit, y:position.y/unit};
      const vertical = Math.abs(to.y-from.y) > Math.abs(to.x-from.x);
      const offset = selected?.lesson ? {x:moving ? 0 : 30,y:moving ? 0 : -14}
        : large && !moving && drone.phase === 'idle' && drone.id !== selected?.drone ? {x:62,y:-36}
        : !moving && zoom < 2.8 ? {x:0,y:32}
        : vertical || !moving && large ? {x:large ? -68 : -30,y:0}
        : {x:0,y:large ? -55 : -31};
      const slot = markerSlot({x:anchor.x + offset.x,y:anchor.y + offset.y},occupied,large);
      const leader = marker.querySelector<SVGLineElement>('.vehicle-leader')!;
      const dx = Math.round(anchor.x-slot.x), dy = Math.round(anchor.y-slot.y);
      if (leader.x2.baseVal.value !== dx || leader.y2.baseVal.value !== dy) {
        leader.setAttribute('x2',String(dx));
        leader.setAttribute('y2',String(dy));
        for (const crate of marker.querySelectorAll<SVGGElement>('.vehicle-crate')) {
          crate.style.setProperty('--dock-x',dx+'px');
          crate.style.setProperty('--dock-y',(dy-12)+'px');
        }
      }
      const angle = moving && transportMode(drone) === 'air' ? position.angle : 0;
      marker.querySelector('.vehicle-pin')!.setAttribute('transform',`rotate(${angle.toFixed(1)})`);
      marker.setAttribute('transform', `translate(${(slot.x*unit).toFixed(3)} ${(slot.y*unit).toFixed(3)}) scale(${unit.toFixed(6)})`);
    }
    for (const [index, march] of (view.world?.front?.marches ?? []).entries()) {
      const from = project(view.world!.sectors[march.from]!);
      const to = project(view.world!.sectors[march.sector]!);
      const progress = Math.max(0, Math.min(1, (minute - march.departed) / Math.max(1, march.arrives - march.departed)));
      const x = from.x + (to.x - from.x) * progress;
      const y = from.y + (to.y - from.y) * progress;
      const angle = Math.atan2(to.y - from.y, to.x - from.x) * 180 / Math.PI + 90;
      marches.children[index]?.setAttribute('transform', `translate(${x.toFixed(2)} ${y.toFixed(2)}) rotate(${angle.toFixed(1)}) scale(${(Math.min(1.7,1/scale) / zoom).toFixed(4)})`);
    }
  }

  function animate() {
    cancelAnimationFrame(frame);
    paintVehicles();
    if (!visible || reduced.matches || !view || view.ended || document.hidden) return;
    if (!shown.some(d => !!d.flight) && !view.world?.front?.marches.length) return;
    const paintedAt = renderMinute(view,Date.now(),false);
    if (paintedAt < view.minute+1) frame = requestAnimationFrame(animate);
  }
  reduced.addEventListener('change',animate);
  document.addEventListener('visibilitychange',animate);
  new ResizeObserver(() => transform()).observe(viewport);
  const observer = new IntersectionObserver(entries => {
    visible = !!entries[0]?.isIntersecting;
    cancelAnimationFrame(frame);
    if (!visible) return;
    animate();
  });
  observer.observe(viewport);

  function selectEvent(event: Event): void {
    if (dragged && event.type === 'click') return;
    following = '';
    const marker = (event.target as Element).closest<SVGElement>('[data-sector], [data-depot], [data-aircraft], [data-cluster]');
    if (!marker) return;
    if (selected?.choosing && marker.dataset.aircraft) return;
    const cluster = clusters.get(marker.dataset.cluster ?? '');
    if (marker.dataset.aircraft && grouped.has(marker.dataset.aircraft)) {
      const home = shown.find(d => d.id === marker.dataset.aircraft)?.home;
      const point = home && points.get(home);
      if (point) centerAt(point,3.5);
      activate({ roster:'true' });
    } else if (cluster) {
      centerAt(cluster.location, Math.max(zoom, cluster.zoom));
      activate({ region: String(cluster.sector) });
    } else activate(marker.dataset);
  }
  svg.addEventListener('click', selectEvent);
  svg.addEventListener('keydown', event => {
    const arrows: Record<string,Point> = {ArrowUp:{x:0,y:1},ArrowDown:{x:0,y:-1},ArrowLeft:{x:1,y:0},ArrowRight:{x:-1,y:0}};
    if (Object.hasOwn(arrows,event.key)) {
      event.preventDefault();
      following = '';
      const delta = arrows[event.key]!;
      moveBy(delta.x * 64,delta.y * 64);
      return;
    }
    if (['+','=','-'].includes(event.key)) {
      event.preventDefault();
      zoomAt({x:width/2,y:height/2},event.key === '-' ? 1/1.5 : 1.5);
      return;
    }
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    selectEvent(event);
  });
  host.addEventListener('click', event => {
    const control = (event.target as Element).closest<HTMLButtonElement>('[data-map-zoom], [data-map-boundaries]');
    if (!control) return;
    if (control.hasAttribute('data-map-boundaries')) {
      const shown = svg.classList.toggle('show-sector-boundaries');
      control.setAttribute('aria-pressed', String(shown));
      return;
    }
    following = '';
    const mode = control.dataset.mapZoom;
    if (mode === 'reset' && selected?.lesson) {
      focusDelivery(selected.lesson.source, selected.lesson.hub);
    } else if (mode === 'factory' && view) {
      const id = factoryId(view.player.id);
      const point = points.get(id);
      if (point) { centerAt(point, Math.min(42,22 / screenScale())); activate({ locate: id }); }
    } else if (mode === 'reset') centerAt({ x: width / 2, y: height / 2 }, 1);
    else zoomAt({ x: width / 2, y: height / 2 }, mode === 'in' ? 1.5 : 1 / 1.5);
  });

  function focusDelivery(source: string, hub: string): void {
    const a = points.get(source);
    const b = points.get(hub);
    if (!a || !b) return;
    const fit = Math.min(width * 0.48 / Math.abs(a.x - b.x), height * 0.51 / Math.abs(a.y - b.y));
    centerAt({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, Math.max(1,Math.min(selected?.lesson ? 12 : 38, fit)));
  }

  function centerAt(point: Point, level: number): void {
    zoom = level;
    pan = { x: (width / 2 - point.x) * zoom, y: (height / 2 - point.y) * zoom };
    transform();
  }

  function zoomAt(point: Point, factor: number): void {
    following = '';
    const before = zoom;
    zoom = Math.max(1, Math.min(48, zoom * factor));
    const ratio = zoom / before;
    pan = zoom === 1 ? { x: 0, y: 0 } : {
      x: (point.x - width / 2) * (1 - ratio) + pan.x * ratio,
      y: (point.y - height / 2) * (1 - ratio) + pan.y * ratio,
    };
    transform();
  }

  function screenScale(): number { return Math.min(svg.clientWidth / width, svg.clientHeight / height); }

  svg.addEventListener('wheel', event => {
    event.preventDefault();
    const rect = svg.getBoundingClientRect();
    const scale = screenScale();
    zoomAt({ x: width / 2 + (event.clientX - rect.left - rect.width / 2) / scale,
      y: height / 2 + (event.clientY - rect.top - rect.height / 2) / scale }, event.deltaY < 0 ? 1.25 : 0.8);
  }, { passive: false });
  function moveBy(dx:number, dy:number) {
    const limit = (value:number, size:number) => Math.max(-size*zoom/2, Math.min(size*zoom/2,value));
    pan = { x:limit(pan.x+dx/screenScale(),width), y:limit(pan.y+dy/screenScale(),height) };
    transform();
  }

  const fingers = new Map<number,Point>();
  function pinch() {
    const [a,b] = [...fingers.values()];
    if (!a || !b) return;
    return { x:(a.x+b.x)/2,y:(a.y+b.y)/2,distance:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y)) };
  }
  svg.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    fingers.set(event.pointerId,{x:event.clientX,y:event.clientY});
    dragged = fingers.size > 1;
    if (dragged) for (const id of fingers.keys()) svg.setPointerCapture(id);
  });
  svg.addEventListener('pointermove', event => {
    const old = fingers.get(event.pointerId);
    if (!old) return;
    const dx = event.clientX-old.x, dy = event.clientY-old.y;
    if (!dragged && Math.hypot(dx,dy) < 6) return;
    dragged = true;
    following = '';
    svg.setPointerCapture(event.pointerId);
    const before = pinch();
    fingers.set(event.pointerId,{x:event.clientX,y:event.clientY});
    const after = pinch();
    if (before && after) {
      const rect = svg.getBoundingClientRect();
      zoomAt({x:width/2 + (before.x-rect.left-rect.width/2)/screenScale(),
        y:height/2 + (before.y-rect.top-rect.height/2)/screenScale()},after.distance/before.distance);
      moveBy(after.x-before.x,after.y-before.y);
    } else moveBy(dx,dy);
  });
  function release(event: PointerEvent): void {
    fingers.delete(event.pointerId);
    if (!fingers.size) setTimeout(() => { if (!fingers.size) dragged = false; },0);
  }
  window.addEventListener('pointerup', release);
  window.addEventListener('pointercancel', release);
  window.addEventListener('pagehide', event => {
    if (!event.persisted) { observer.disconnect(); cancelAnimationFrame(frame); }
  });

  function legKey(d:Drone) {
    return [d.phase,d.flight?.[0]?.minute,d.flight?.at(-1)?.warehouse,d.home].join('/');
  }
  function focusVehicle(id:string) {
    const d = view?.drones.find(d => d.id === id);
    if (!d || !view) return;
    const j = journey(view,d);
    const location = points.get(j.to);
    if (!location) return;
    following = id;
    lastLeg = legKey(d);
    if (j.from !== j.to && points.has(j.from)) focusDelivery(j.from,j.to);
    else centerAt(location,j.docked && !d.lastUnload ? 3.5 : 12);
  }
  transform();
  return {
    update,
    focusDelivery,
    focusVehicle,
    focusSector(sector: Sector, depot: string | null) { following = ''; centerAt(depot && points.get(depot) || project(sector), depot ? Math.min(42,22 / screenScale()) : 2.25); },
  };
}
