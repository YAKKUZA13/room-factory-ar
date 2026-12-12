import { neighbor } from '../core/grid';
import { ITEM_LABELS, recipeInputs, recipeOf } from '../core/recipes';
import type { Building } from '../core/types';
import { EQUIPMENT, neighbors } from './content';
import { importsFor, OWNER_WINDOW } from './factory';
import { cargoSize, factoryId, warehouseLoad, type CampaignView, type Good, type Player, type Warehouse } from './model';
import type { FactoryPolicy } from './world-model';

type History = NonNullable<FactoryPolicy['flow']>;

export function machineStop(player: Player, machine: Building, minute: number): string {
  const policy = player.policy;
  if (player.factory.isPaused) return 'Завод на паузе';
  if (!machine.enabled) return 'Станция выключена';
  if (minute - (player.lastActiveMinute ?? minute) > OWNER_WINDOW) return 'Прошло 24 ч без владельца. Проверка на следующем тике';
  if (policy?.status?.brownout) return 'Не хватает энергии';
  if (policy?.status?.shed?.includes(machine.id)) return 'Питание снято по приоритету';
  if ((policy?.machinery[machine.id]?.wear ?? 0) >= 100) return 'Нужен ремонт';
  return '';
}

// A smoothed rate is only meaningful after several transfers and with comparable recent windows.
function rate(samples: number[]) {
  const n = samples.length;
  const total = samples.reduce((sum, value) => sum + value, 0);
  const average = n ? total / n : 0;
  let reason = '';
  if (n < 6) reason = 'Мало истории';
  else if (!total) reason = 'Нет движения через порт';
  else if (samples.filter(value => value > 0).length < 3) reason = 'Мало партий для оценки';
  else {
    const half = Math.floor(n / 2);
    const recent = samples.slice(-half).reduce((sum, value) => sum + value, 0);
    if (Math.abs(recent / half - average) > average * 0.4 ||
      !samples.slice(-Math.max(4, Math.ceil(2 / average))).some(Boolean)) reason = 'Поток нестабилен';
  }
  return { total, average, reason };
}

function outputLimit(player: Player, machine: Building, good: Good, units: number, perBatch: number) {
  const output = recipeOf(machine).output!;
  const batches = Math.floor(units / perBatch);
  // Only fold a direct, unambiguous handoff into the next recipe. Never assume a fixed bill by profession.
  const next = neighbor(machine, machine.rotation);
  const consumer = player.factory.buildings.find(other => other.type === 'processor'
    && other.x === next.x && other.z === next.z && (other.level ?? 0) === (machine.level ?? 0));
  const required = consumer && recipeInputs(recipeOf(consumer)).find(([item]) => item === output)?.[1];
  if (consumer && required && recipeOf(consumer).output && !player.ports.includes(machine.id)) {
    const ready = (machine.output?.filter(item => item === output).length ?? 0) + consumer.buffer.filter(item => item === output).length;
    return { product: recipeOf(consumer).output!, units: Math.floor((batches + ready) / required), downstream: consumer.id };
  }
  return { product: output ?? good, units: batches, downstream: undefined };
}

export function cargoProgress(view: CampaignView, store: Warehouse) {
  const fleet = view.drones.filter(drone => drone.faction === view.player.faction);
  const loads = fleet.flatMap(drone => {
    const route = drone.route;
    if (drone.inboundTo === store.id && (drone.phase === 'returning' || drone.phase === 'return-blocked') && cargoSize(drone.cargo)) {
      return [{ id: drone.id, cargo: drone.cargo, stage: 'Загружено · возврат',
        eta: drone.phase === 'returning' ? Math.max(0, drone.until - view.minute) : undefined }];
    }
    if (route?.from === store.id && route.backhaul) {
      const cargo = view.warehouses.find(entry => entry.id === route.to && entry.faction === store.faction)?.reservations?.[drone.id];
      if (cargo) return [{ id: drone.id, cargo, stage: 'Зарезервировано · обратный рейс', eta: undefined }];
    }
    if (!route || route.to !== store.id || drone.recalled || !['idle','pickup','outbound','blocked'].includes(drone.phase)) return [];
    const source = view.warehouses.find(entry => entry.id === route.from && entry.faction === view.player.faction);
    const waiting = drone.phase === 'idle' || drone.phase === 'pickup';
    const cargo = waiting ? source?.reservations?.[drone.id] : drone.cargo;
    if (!cargo || !cargoSize(cargo)) return [];
    return [{ id: drone.id, cargo, stage: waiting ? 'Зарезервировано' : 'Загружено',
      eta: drone.phase === 'blocked' || drone.phase === 'idle' ? undefined : Math.max(0, drone.until - view.minute) }];
  });
  for (const order of view.contracts) {
    if (order.faction !== store.faction || order.to !== store.id || !order.supplier || order.deadline <= view.minute) continue;
    const source = view.warehouses.find(entry => entry.id === factoryId(order.supplier!) && entry.faction === store.faction);
    const cargo = source?.reservations?.[order.id];
    if (cargo && cargoSize(cargo)) loads.push({ id: order.id, cargo, stage: 'Зарезервировано', eta: undefined });
  }
  return loads;
}

export function factoryFlow(view: CampaignView) {
  const { player, minute } = view;
  const store = view.warehouses.find(entry => entry.id === factoryId(player.id) && entry.faction === player.faction);
  if (!view.world || !store || view.startedAt === null || view.ended) return;
  const loads = cargoProgress(view, store);
  const history: History = player.policy?.flow?.at(-1)?.minute === minute ? player.policy.flow : [];
  const room = store.capacity - warehouseLoad(store);
  const sent = rate(history.map(sample => sample.sent));
  const taken = history.reduce((sum, sample) => sum + cargoSize(sample.taken), 0);
  const net = history.length ? (sent.total - taken) / history.length : 0;
  const ports = player.factory.buildings.filter(machine => player.ports.includes(machine.id));
  const reason = !ports.length ? 'Нет станций отгрузки' : ports.every(machine => machineStop(player, machine, minute))
    ? machineStop(player, ports[0]!, minute) : sent.reason || (net <= 0 ? 'Заполнение склада не растёт' : '');
  const fill = room <= 0 ? 0 : reason ? undefined : Math.ceil(room / net);
  const imports = new Set(player.policy?.imports);
  const lines = player.factory.buildings.flatMap(machine => importsFor(machine, imports).map(([good, quantity]) => {
    const stock = store.stock[good] ?? 0;
    const reserved = Object.values(store.reservations ?? {}).reduce((sum, cargo) => sum + (cargo[good] ?? 0), 0);
    const buffered = machine.buffer.filter(item => item === good).length;
    const inbound = loads.reduce((sum, load) => sum + (load.cargo[good] ?? 0), 0);
    const limit = outputLimit(player, machine, good, stock + buffered, quantity);
    const next = player.factory.buildings.find(entry => entry.id === limit.downstream);
    const stopped = machineStop(player, machine, minute) || (next && machineStop(player, next, minute))
      || (fill === 0 && ports.length ? 'Склад заполнен' : '');
    const usage = rate(history.map(sample => sample.taken[good] ?? 0));
    const uncertain = stopped || usage.reason;
    const minutes = uncertain || !stock ? undefined : Math.ceil(stock / usage.average);
    const setup = player.policy?.machinery[machine.id];
    const nominal = 2 * (setup ? EQUIPMENT[setup.equipment].speed * setup.speed : 1) * quantity / recipeOf(machine).seconds;
    const target = Math.max(quantity, Math.ceil(60 * (usage.reason ? nominal : usage.average)));
    const need = Math.max(0, target - stock - buffered - inbound);
    return { machine, good, quantity, stock, buffered, reserved, inbound, minutes, target, need, usage, limit, stopped, uncertain };
  })).sort((a,b) => Number(!!a.stopped) - Number(!!b.stopped)
    || (a.stock ? a.minutes ?? Infinity : 0) - (b.stock ? b.minutes ?? Infinity : 0)
    || a.limit.units - b.limit.units);
  return { store, room, loads, lines, history: history.length, fill, reason, sent, net, ports };
}

export type Flow = NonNullable<ReturnType<typeof factoryFlow>>;
export type InputLine = Flow['lines'][number];

export function lineStatus(line: InputLine): string {
  if (line.stopped) return line.stopped;
  if (!line.stock) return line.buffered ? 'Свободный запас исчерпан, есть сырьё в буфере' : 'На складе нет свободного сырья';
  return line.minutes === undefined ? line.uncertain : `До исчерпания ≈ ${line.minutes} мин`;
}

export function flowAlert(flow: Flow): string {
  if (flow.fill === 0) return 'Склад заполнен · нужен вывоз';
  const line = flow.lines[0];
  const urgent = line && !line.stopped && (!line.stock || (line.minutes ?? Infinity) <= 60 || line.need > 0 && line.usage.reason);
  if (flow.fill !== undefined && flow.fill <= 60 && (!urgent || line.stock && flow.fill < (line.minutes ?? Infinity)))
    return `До заполнения склада ≈ ${flow.fill} мин`;
  if (line?.stopped || urgent) return `${ITEM_LABELS[line.good]} · ${lineStatus(line)}`;
  return '';
}

export function depositFor(view: CampaignView, good: Good, store: Warehouse) {
  const home = view.world!.sectors[store.sector]!;
  return view.world!.sectors.filter(sector => sector.material === good).sort((a,b) =>
    Number(b.owner === store.faction) - Number(a.owner === store.faction) || neighbors(a,home) - neighbors(b,home))[0];
}

// Share only the material shortfall. No other player's factory history or policy leaves the server.
export function factionNeeds(members: Player[], stores: Warehouse[], state: Pick<CampaignView, 'world'|'minute'|'startedAt'|'ended'|'drones'|'contracts'>,
  faction: Player['faction']) {
  if (!state.world || state.startedAt === null || state.ended) return [];
  const needs = new Map<Good, number>();
  const supply = new Set(stores.filter(store => store.faction === faction).flatMap(store =>
    (Object.keys(store.stock) as Good[]).filter(good => store.stock[good])));
  for (const order of state.world.orders) if (order.faction === faction && order.side === 'ask' && order.amount) supply.add(order.good);
  for (const member of members) {
    if (member.faction !== faction) continue;
    const store = stores.find(entry => entry.id === factoryId(member.id));
    if (!store || warehouseLoad(store) >= store.capacity) continue;
    const imports = new Set(member.policy?.imports);
    for (const machine of member.factory.buildings) {
      if (machine.type !== 'processor' || machineStop(member, machine, state.minute)) continue;
      for (const [good, count] of importsFor(machine, imports)) {
        const shortage = count - machine.buffer.filter(item => item === good).length;
        if (supply.has(good) || shortage <= 0
          || state.drones.some(drone => drone.faction === faction && (drone.inboundTo === store.id && drone.cargo[good]
            || drone.route?.to === store.id && drone.phase !== 'idle' && drone.route.cargo[good]))
          || state.contracts.some(order => order.faction === faction && order.to === store.id && order.good === good
            && order.deadline > state.minute && order.accepted < order.quantity && order.supplier)) continue;
        needs.set(good, (needs.get(good) ?? 0) + shortage);
      }
    }
  }
  return [...needs].map(([good, quantity]) => ({ good, quantity }));
}

export function lineBrief(line: InputLine): string {
  return `${ITEM_LABELS[line.good]} · свободно ${line.stock}, в буфере ${line.buffered}, в поставке ${line.inbound}. ${lineStatus(line)}. По этому запасу до ${line.limit.units} ед. «${ITEM_LABELS[line.limit.product]}».`;
}
