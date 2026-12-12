import { vehicleIcon } from '../render/transport-art';
import { vehicleLabel } from './vehicle-labels';
import { factoryId, hubId, type CampaignView, type Contract, type Drone, type Warehouse } from './model';
import { mapIcon } from './map-scene';
import { safe } from './world-ui';

type Phase = 'reserved' | 'pickup' | 'loaded' | 'outbound' | 'accepted';
export interface DeliveryLesson {
  phase: Phase;
  contract: Contract;
  source: Warehouse;
  hub: Warehouse;
  vehicle: Drone;
  reserved: number;
  aboard: number;
  eta: number;
}

export function deliveryLesson(view: CampaignView, orderId: string): DeliveryLesson | undefined {
  const contract = view.contracts.find(order => order.id === orderId);
  if (!contract) return;
  const source = view.warehouses.find(store => store.id === factoryId(view.player.id))!;
  const hub = view.warehouses.find(store => store.id === hubId(view.player.faction))!;
  const active = view.drones.find(drone => drone.route?.contract === contract.id);
  const accepted = contract.accepted === contract.quantity;
  const vehicle = active ?? view.drones.find(drone => accepted ? drone.phase === 'returning' : drone.phase === 'idle' && !drone.route);
  if (!vehicle) return;
  const reserved = source.reservations?.[active?.id ?? contract.id]?.plate ?? 0;
  const aboard = vehicle.cargo.plate ?? 0;
  // Loading is atomic. Mark the actual pickup tick and retain its checkmark afterwards.
  const phase = accepted ? 'accepted' : aboard ? vehicle.flight?.[1]?.minute === view.minute ? 'loaded' : 'outbound'
    : active?.phase === 'pickup' ? 'pickup' : 'reserved';
  return { phase, contract, source, hub, vehicle, reserved, aboard, eta: Math.max(0, vehicle.until - view.minute) };
}

const stops: [Phase, string][] = [
  ['reserved', 'Резерв'], ['pickup', 'Подлёт'], ['loaded', 'Погрузка'], ['outbound', 'В пути'], ['accepted', 'Приёмка'],
];

export function deliveryProgress({ phase, contract }: DeliveryLesson): string {
  const step = stops.findIndex(([id]) => id === phase);
  return `<section class="lesson-progress" aria-label="Первая доставка" data-phase="${phase}">
    <div><strong>Первая доставка · ${safe(contract.id)}</strong><small>${phase === 'accepted' ? 'Хаб принял груз' : 'Прогресс на этом устройстве'}</small></div>
    <ol>${stops.map(([id, label], index) => `<li data-done="${index < step || phase === 'accepted'}" ${id === phase ? 'aria-current="step"' : ''}>
      <span>${index < step || phase === 'accepted' ? '✓' : index + 1}</span>${label}</li>`).join('')}</ol>
    </section>`;
}

export function deliveryPane(lesson: DeliveryLesson, stage: string, manifest: () => string): string {
  const { phase, vehicle, source, hub, contract, reserved, aboard, eta } = lesson;
  const origin = `<div class="lesson-source">${mapIcon('depot')}<span>${safe(source.label)}<small>Резерв · ${reserved} из ${contract.quantity} пластин</small></span></div>`;
  const board = `<div class="lesson-source">${vehicleIcon(vehicle.vehicle ?? 'cargo')}<span>${safe(vehicleLabel(vehicle))}<small>${phase === 'reserved' ? 'Свободен' : `На борту · ${aboard} из ${contract.quantity}`}</small></span></div>`;
  if (phase === 'accepted') {
    return `<div class="lesson-receipt">
      <span class="frontier-kicker">${safe(hub.label)} · ${safe(contract.id)}</span>
      <h2 tabindex="-1" data-lesson-focus>Обучение пройдено</h2>
      <div><span>Принято ${contract.accepted} из ${contract.quantity}</span><strong>+${contract.accepted * contract.price} кр.</strong></div>
      <p>Награда зачислена на учебный завод.</p>
      <p role="status" data-lesson-credit>Результат сохранён на этом устройстве.</p>
      <a class="btn btn--primary" data-lesson-next>Выбрать фракцию</a>
      <button type="button" class="frontier-back" data-command="reset-training">Начать обучение заново</button>
      </div>`;
  }
  if (phase !== 'reserved') {
    const title = phase === 'pickup' ? 'Пустой подлёт' : phase === 'loaded' ? 'Груз принят на борт' : 'Пластины в пути';
    return `<div role="status"><h3 tabindex="-1" data-lesson-focus>${title}</h3>
      ${board}${phase === 'pickup' ? origin : ''}
      <p>${phase === 'pickup' ? 'Борт летит из хаба на завод за резервом.' : 'Борт доставляет груз в сборочный хаб.'}</p>
      <strong>До приёмки · ${eta} игр. мин</strong></div>`;
  }
  const header = `<span class="frontier-kicker">Диспетчерская · ${safe(contract.id)}</span>`;
  if (stage === 'cargo') return `${header}<h3>Подтвердите груз</h3>
    <p>${safe(vehicleLabel(vehicle))} · ${safe(source.label)} → ${safe(hub.label)}</p>${manifest()}
    <button class="frontier-back" type="button" data-map-action="to">← Изменить назначение</button>`;
  if (stage === 'to') return `${header}<h3>Куда доставить?</h3>${origin}
    <p>Выберите сборочный хаб на карте или в списке.</p>
    <div class="frontier-local-depots"><button type="button" data-lesson-focus data-map-store="${safe(hub.id)}">
      ${mapIcon('depot')} <span>${safe(hub.label)}<small>Получатель · ${safe(contract.id)}</small></span> →</button></div>
    <button class="frontier-back" type="button" data-map-action="cancel-draft">← К резерву</button>`;
  return `${header}<h3>Партия готова</h3>${origin}${board}
    <button type="button" data-lesson-focus data-map-action="send-from" class="btn btn--primary">Отправить ${reserved} пластины</button>`;
}
