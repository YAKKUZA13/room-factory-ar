import { TRANSPORT } from './content';
import type { CampaignView, Drone } from './model';
import { transportMode } from './transport';

type Identity = Pick<Drone,'id'|'vehicle'>;

export function vehicleNumber(vehicle: Identity): string {
  // Before the world map, IDs looked like Cargo-01, with no vehicle field.
  return /(?:№\s*|^Cargo-)(\d+)$/.exec(vehicle.id)?.[1] ?? vehicle.id;
}

export function vehicleLabel(vehicle: Identity): string {
  return `${TRANSPORT[vehicle.vehicle ?? 'cargo'][0]} №${vehicleNumber(vehicle)}`;
}

export function vehicleById(view: CampaignView, id: string): string {
  const vehicle = view.drones.find(d => d.id === id);
  return vehicle ? vehicleLabel(vehicle) : id;
}

export function unitNumber(vehicle: Identity): string {
  const unit = {air:'Борт', rail:'Состав', ground:'Машина'}[transportMode(vehicle)];
  return unit + ' №' + vehicleNumber(vehicle);
}

const statuses: Record<Drone['phase'], string> = {
  idle: 'Готов к рейсу', pickup: 'Едет за грузом', outbound: 'Груз в пути', blocked: 'Ожидает разгрузки',
  returning: 'Возвращается', 'return-blocked': 'Ожидает разгрузки обратного груза', repositioning: 'Меняет базу',
  charging: 'Заряжается', maintenance: 'На обслуживании',
};

export function vehicleStatus(vehicle: Pick<Drone,'vehicle'|'phase'|'route'>): string {
  if (vehicle.phase === 'idle' && vehicle.route) return 'В очереди';
  if (vehicle.phase === 'pickup') return { air:'Летит за грузом', ground:'Едет за грузом', rail:'Следует за грузом' }[transportMode(vehicle)];
  return statuses[vehicle.phase];
}
