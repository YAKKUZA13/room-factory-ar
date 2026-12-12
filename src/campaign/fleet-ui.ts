import { vehiclePortrait } from '../render/transport-art';
import { TRANSPORT } from './content';
import { assignmentLabel } from './dispatch-ui';
import { proposalStatus, vehicleBallot } from './governance';
import { cargoSize, type CampaignView, type Drone } from './model';
import { transportMode, transportRange } from './transport';
import { vehicleLabel, unitNumber, vehicleStatus } from './vehicle-labels';
import { materialList, safe } from './world-ui';

export function fleetCard(view: CampaignView, vehicle: Drone) {
  const { id, route, home, cargo, phase } = vehicle;
  const kind = vehicle.vehicle ?? 'cargo';
  const [name, capacity] = TRANSPORT[kind];
  const mode = transportMode(vehicle);
  const category = { air:'Воздух', rail:'Рельсы', ground:'Дорога' }[mode];
  const amount = cargoSize(cargo);
  const label = (id: string) => safe(view.warehouses.find(store => store.id === id)?.label ?? 'Склад недоступен');
  const vote = vehicleBallot(view,id,vehicle.faction);
  const status = vehicle.waitingFor || (phase === 'idle' && assignmentLabel(view,vehicle)) || vehicleStatus(vehicle);
  const active = view.startedAt !== null && !view.ended;
  const assign = active && !route && !vote && phase === 'idle';
  const eta = phase !== 'idle' && vehicle.until > view.minute ? ' · ' + (vehicle.until-view.minute) + ' мин' : '';
  return `<article class="fleet-card" data-unit="${safe(id)}" data-phase="${phase}">
    <header><span>${category}</span><b>${safe(unitNumber(vehicle))}</b></header>
    ${vehiclePortrait(kind)}
    <h3>${name}</h3>
    <div class="fleet-status">${safe(status)}${eta}</div>
    <div class="fleet-load"><span>Груз · ${amount} / ${capacity}</span><span>Свободно · ${Math.max(0,capacity-amount)}</span></div>
    <meter min="0" max="${capacity}" value="${amount}" aria-label="Занято грузовых мест"></meter>
    <div class="fleet-manifest">${amount ? safe(materialList(cargo)) : 'Без груза'}</div>
    <dl><dt>База</dt><dd>${label(home)}</dd><dt>Дальность</dt><dd>${transportRange(view,vehicle)} сект.</dd>
      ${route ? `<dt>Маршрут</dt><dd>${label(route.from)} → ${label(route.to)}</dd>` : ''}</dl>
    ${view.world ? `<div class="fleet-actions">
      <button type="button" class="btn btn--small" data-command="track" data-id="${safe(id)}">На карте</button>
      ${assign ? `<button type="button" class="btn btn--primary btn--small" data-command="plan-trip" data-id="${safe(id)}">Назначить рейс</button>` : ''}
      ${vote ? `<a class="btn btn--small" href="#votes/${encodeURIComponent(vote.id)}">${vote.plan ? 'К плану' : 'К голосованию'}</a>` : ''}
    </div>` : ''}
  </article>`;
}

// The vote records the exact vehicle created in the same transaction. Another
// member can complete an identical model at another depot between two reads.
export function fleetReceipt(view: CampaignView, soloId?: string) {
  const proposal = [...(view.factionProposals ?? [])].reverse().find(p => p.author === view.player.id && p.faction === view.player.faction
    && p.season === view.world?.season && (p.command.type === 'commission' || p.command.type === 'world' && p.command.command.action === 'assemble'));
  if (proposal && proposalStatus(proposal,view) === 'pending')
    return `Ввод в строй на голосовании. Требуется 51% состава. <a href="#votes/${encodeURIComponent(proposal.id)}">К решению →</a>`;
  const vehicle = view.drones.find(d => d.faction === view.player.faction && d.id === (proposal?.createdVehicle ?? soloId));
  if (!vehicle || !view.world) return '';
  const status = vehicle.phase === 'idle' && !vehicle.route ? 'На базе. Рейс назначается отдельно.' : vehicleStatus(vehicle);
  return `<strong>${safe(vehicleLabel(vehicle))}</strong> · Введён в строй. ${status}
    <button class="btn btn--small" data-command="track" data-id="${safe(vehicle.id)}">Показать на карте</button>`;
}
