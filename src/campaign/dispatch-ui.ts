import { vehicleLabel } from './vehicle-labels';
import { TRANSPORT } from './content';
import { vehicleBallot } from './governance';
import { CYCLE_MINUTES, type CampaignView, type Contract, type Drone } from './model';
import { deliveryWindow, type estimateTrip } from './transport';
import { safe } from './world-ui';

export function assignmentLabel(view: CampaignView, vehicle: Drone): string {
  const vote = vehicleBallot(view, vehicle.id, vehicle.faction);
  if (vote?.status === 'executed' && vote.command.type === 'supply-plan') return `План ${vote.id} · до минуты ${vote.command.deadline}`;
  if (vote) return `Голосование ${vote.id} · осталось ${vote.expiresMinute - view.minute} мин`;
  if (vehicle.phase !== 'idle') return 'Выполняет рейс или обслуживание';
  if (!vehicle.route) return '';
  const until = (vehicle.route.waitingSince ?? view.minute) + CYCLE_MINUTES;
  return `В очереди · до минуты ${until}`;
}

export function vehiclePicker(view: CampaignView, selected: Drone): string {
  return `<label class="dispatch-picker">Борт
    <select name="dispatch-vehicle">${view.drones.map(entry => {
      const conflict = assignmentLabel(view, entry);
      return `<option value="${safe(entry.id)}" ${entry.id === selected.id ? 'selected' : ''} ${conflict ? 'disabled' : ''}>
        ${safe(vehicleLabel(entry))} · ${conflict ? safe(conflict) : TRANSPORT[entry.vehicle ?? 'cargo'][1] + ' ед.'}</option>`;
    }).join('')}</select></label>`;
}

export function dispatchTimeline(minute: number, trip: ReturnType<typeof estimateTrip>, order: Contract | undefined, network: boolean) {
  if (!trip.connected) return '';
  const { lastStart, late } = deliveryWindow(minute, trip.minutes, order?.deadline);
  const pickup = trip.pickup?.minutes ?? 0;
  const mode = { air: 'Полёт', ground: 'По дороге', rail: 'По рельсам' }[trip.loaded.mode];
  return `<div class="dispatch-time" data-late="${!!late}">
    <div><span>За грузом<b>${pickup} мин</b></span><span>${mode}<b>${trip.loaded.minutes} мин</b></span><span>Приёмка<b>через ${trip.minutes} мин</b></span></div>
    ${order ? `<strong>До срока ${Math.max(0, order.deadline - minute)} мин · последний старт на ${lastStart}-й минуте</strong>` : ''}
    <small>Погрузка и приёмка в момент прибытия. Время ожидания${network ? ' голосов и' : ''} свободного места неизвестно.</small>
  </div>`;
}
