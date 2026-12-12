import { flightEndpoints } from './flight';
import { cargoSize, type CampaignView, type Drone } from './model';
import { vehicleLabel, vehicleStatus } from './vehicle-labels';
import { materialList, safe } from './world-ui';
import { transportMode } from './transport';

export function renderMinute(view: Pick<CampaignView,'minute'|'minuteMs'|'startedAt'|'ended'>, now: number, reduced: boolean) {
  if (reduced || view.startedAt === null || view.ended || !(view.minuteMs > 0)) return view.minute;
  return Math.max(view.minute, Math.min(view.minute + 1,(now - view.startedAt) / view.minuteMs));
}

export function journey(view: CampaignView, vehicle: Drone) {
  const { phase, route, cargo, lastUnload, flight } = vehicle;
  const amount = cargoSize(cargo);
  const docked = ['idle','maintenance','charging'].includes(phase);
  const waiting = phase === 'blocked' || phase === 'return-blocked';
  const empty = phase === 'pickup';
  const leg = flightEndpoints(vehicle,view.minute);
  const from = phase === 'idle' && route ? route.from : waiting ? flight?.at(-2)?.warehouse ?? leg.from : leg.from;
  const to = phase === 'idle' && route ? route.to : leg.to;
  const target = view.warehouses.find(store => store.id === to);
  const source = view.warehouses.find(store => store.id === from);
  const pickupReserve = (empty || phase === 'idle') && route
    ? view.warehouses.find(w => w.id === route.from)?.reservations?.[vehicle.id] : undefined;
  const arrival = empty ? vehicle.pickupAt : vehicle.until;
  const eta = phase !== 'idle' && !waiting && arrival !== undefined ? Math.max(0,arrival - view.minute) : undefined;
  const departure = flight?.at(-2);
  const unloading = lastUnload && lastUnload.minute === view.minute;
  const loading = amount > 0 && departure?.minute === view.minute &&
    (phase === 'outbound' && departure.warehouse === route?.from || phase === 'returning' && !!unloading);
  const status = empty ? (transportMode(vehicle) === 'air' ? 'Пустой подлёт' : 'Подача под погрузку')
    : phase === 'returning' && amount ? (vehicle.returningOrder || !lastUnload ? 'Возвращается к отправителю' : 'Обратный груз')
    : vehicleStatus(vehicle);
  const receipt = lastUnload && !['outbound','pickup','repositioning'].includes(phase) ? lastUnload : undefined;
  const label = (id: string) => view.warehouses.find(w => w.id === id)?.label ?? 'Склад недоступен';
  return { from,to,docked,waiting,amount,eta,status,receipt,loading,unloading,
    path: from === to ? label(to) : (source?.label ?? 'Склад недоступен') + ' → ' + (target?.label ?? 'Склад недоступен'),
    manifest: amount ? materialList(cargo) : 'Без груза',
    reserved: pickupReserve && cargoSize(pickupReserve) ? materialList(pickupReserve) : '',
    final: empty && route ? label(route.to) : '',
    accepted: receipt ? (receipt.returning ? 'Возвращено' : 'Принято') + ' · ' + materialList(receipt.cargo) + ' · ' + label(receipt.warehouse) : '',
  };
}

export function journeyPanel(view: CampaignView, vehicle: Drone) {
  const j = journey(view,vehicle);
  const title = j.waiting ? (view.warehouses.some(w => w.id === j.to) ? 'Нет места для разгрузки' : 'Склад недоступен') : j.status;
  return `<section class="trip-readout" data-trip-phase="${vehicle.phase}">
    <strong>${safe(title)}${j.eta !== undefined ? ' · ' + j.eta + ' мин' : ''}</strong>
    <div>${safe(j.path)}</div>
    ${j.final ? `<div>Получатель · ${safe(j.final)}</div>` : ''}
    ${j.reserved ? `<div>В резерве · ${safe(j.reserved)}</div>` : ''}
    ${j.accepted ? `<div class="trip-received">${vehicle.phase === 'idle' ? 'Последний рейс · ' : ''}${safe(j.accepted)}</div>` : ''}
    ${j.loading ? '<b>Погрузка подтверждена</b>' : ''}
    ${j.unloading ? '<b>Разгрузка подтверждена</b>' : ''}
  </section>`;
}

export function trackingLinks(view: CampaignView, contract: string) {
  return view.drones.filter(d => d.faction === view.player.faction && (d.route?.contract === contract
    || d.returningOrder === contract || d.lastUnload?.contract === contract && d.phase !== 'idle'))
    .map(d => `<a class="btn btn--small" href="#territory/vehicle/${encodeURIComponent(d.id)}">Отследить рейс · ${safe(vehicleLabel(d))}</a>`).join('');
}
