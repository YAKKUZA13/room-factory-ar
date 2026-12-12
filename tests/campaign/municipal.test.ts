import { returnPoint, returnRows, workHistory } from '../../src/campaign/return-summary';
import { describe, expect, it } from 'vitest';
import { parseCampaignCommand } from '../../server/campaign-validation';
import { advanceCampaign, campaignView, applyCampaignCommand, createCampaign, joinCampaign, warehouse } from '../../src/campaign/engine';
import { starterAssembly } from '../../src/campaign/factory';
import { CYCLE_MINUTES, factoryId, hubId, type CampaignCommand, type Player } from '../../src/campaign/model';
import { municipalCard } from '../../src/campaign/municipal-ui';
import { municipalJob, municipalOffer } from '../../src/campaign/municipal';

const start = 1_000;
const accept = parseCampaignCommand({ type: 'world', command: { action: 'municipal-order', season: 1, cycle: 0 } });

function campaign() {
  const state = createCampaign();
  const supplier = joinCampaign(state, 'supplier', 'Энергетик', 'foundry', 'battery');
  const rival = joinCampaign(state, 'rival', 'Соперник', 'relay', 'airframe');
  const act = (player: Player, command: CampaignCommand) => applyCampaignCommand(state, player, command, start + state.minute * 1000);
  const advance = (minute: number) => advanceCampaign(state, start + minute * 1000, 1000);
  act(supplier, { type: 'start' });
  return { state, supplier, rival, act, advance };
}

describe('municipal demand in a closed economy', () => {
  it('reserves real factory output, pays freight from the municipal order and pays the supplier only on arrival', () => {
    const { state, supplier, act, advance } = campaign();
    const factory = warehouse(state, factoryId(supplier.id));
    const hub = warehouse(state, hubId(supplier.faction));
    const vehicle = state.drones[0]!;
    expect(() => act(supplier, accept)).toThrow('Нужна готовая партия');
    act(supplier, { type: 'edit', revision: supplier.revision, command: starterAssembly(supplier.role) });
    act(supplier, { type: 'port', building: supplier.factory.buildings.at(-1)!.id, enabled: true });
    advance(45);
    expect(supplier.produced.battery).toBeGreaterThanOrEqual(2);
    supplier.factory.credits = 0;
    const before = factory.stock.battery!;
    const treasury = state.world!.treasury.foundry;
    act(supplier, accept);
    const order = state.contracts[0]!;
    expect(order).toMatchObject({ supplier: supplier.id, to: hub.id, quantity: 2, price: 32, accepted: 0 });
    expect(factory.stock.battery).toBe(before - 2);
    expect(factory.reservations?.[order.id]).toEqual({ battery: 2 });
    expect(supplier.factory.credits).toBe(0);
    expect(state.world!.treasury.foundry).toBe(treasury);
    expect(() => act(supplier, accept)).toThrow('уже принял');

    act(supplier, { type: 'route', drone: vehicle.id, from: factory.id, to: hub.id, cargo: { battery: 2 }, contract: order.id,
      repeat: false, batteryBelow: null });
    expect(vehicle.phase).toBe('pickup');
    expect(vehicle.cargo).toEqual({});
    expect(factory.reservations?.[vehicle.id]).toEqual({ battery: 2 });
    expect(supplier.factory.credits).toBe(0);
    expect(order.municipal?.freightSpent).toBeGreaterThan(0);
    advance(vehicle.pickupAt!);
    expect(vehicle.cargo.battery).toBe(2);
    expect(supplier.factory.credits).toBe(0);
    advance(vehicle.until);
    expect(order.accepted).toBe(2);
    expect(vehicle.cargo).toEqual({});
    expect(supplier.factory.credits).toBe(64);
    expect(hub.stock.battery).toBe(0);
    expect(state.world!.treasury.foundry).toBe(treasury + order.municipal!.freightSpent);
  });

  it('keeps the cycle budget independent per faction and returns expired reservations without paying anyone', () => {
    const { state, supplier, rival, act, advance } = campaign();
    const members = Array.from({ length: 5 }, (_, index) => joinCampaign(state, `member-${index}`, `Завод ${index}`, 'foundry', 'airframe'));
    for (const player of state.players) player.factory.isPaused = true;
    for (const player of [...members, rival]) warehouse(state, factoryId(player.id)).stock.airframe = 4;
    for (const player of members.slice(0, 4)) act(player, accept);
    expect(municipalOffer(state, supplier).remaining).toBe(0);
    const late = members[4]!;
    const view = campaignView(state, late, 1000);
    expect(municipalCard(view, municipalJob(view))).toContain('Стартовый резерв · 96 кр.');
    act(late, accept);
    expect(municipalOffer(state, late)).toMatchObject({ remaining: 0, claimed: true, introductory: true });
    expect(() => act(late, accept)).toThrow('уже принял');
    act(rival, accept);
    expect(municipalOffer(state, rival).remaining).toBe(288);
    advance(CYCLE_MINUTES);
    expect(municipalOffer(state, supplier).remaining).toBe(384);
    for (const player of [...members, rival]) {
      const store = warehouse(state, factoryId(player.id));
      expect(store.stock.airframe).toBe(4);
      expect(Object.keys(store.reservations ?? {})).toHaveLength(0);
      expect(player.factory.credits).toBe(900);
    }
    expect(() => act(members[4]!, accept)).toThrow('устарело');
    act(members[4]!, { type: 'world', command: { action: 'municipal-order', season: 1, cycle: 1 } });
    expect(state.contracts.at(-1)?.municipal?.cycle).toBe(1);
  });

  it('rejects external supply and surplus sales in a full campaign', () => {
    const { state, supplier, act } = campaign();
    for (const action of ['supply', 'export-surplus']) {
      expect(() => parseCampaignCommand({ type: 'world', command: { action, good: 'ore', quantity: 10 } })).toThrow();
    }
    expect(() => act(supplier, { type: 'lithium', quantity: 10 })).toThrow('Внешняя закупка отключена');
    expect(state.purchases).toHaveLength(0);
  });
});

describe('first income and dispatch', () => {
  function prepare(role: 'airframe' | 'battery' | 'controller' = 'airframe') {
    const { state, act, advance, supplier } = campaign();
    const player = joinCampaign(state, 'seller', 'Поставщик', 'foundry', role);
    for (const member of state.players) member.factory.isPaused = true;
    const store = warehouse(state, factoryId(player.id));
    const view = () => campaignView(state, player, 1000);
    const job = () => municipalJob(view());
    const render = () => municipalCard(view(), job());
    const ship = () => {
      const current = job();
      const drone = current.choices[0]!.drone;
      act(player, { type: 'route', from: store.id, to: current.hub!.id, cargo: current.cargo, contract: current.order!.id,
        drone: drone.id, repeat: false, batteryBelow: null });
      return state.drones.find(vehicle => vehicle.id === drone.id)!;
    };
    return { state, act, advance, player, supplier, store, view, job, render, ship };
  }

  it.each([['airframe', 4, 72], ['battery', 2, 64], ['controller', 4, 72]] as const)(
    'pays for %s exactly once after loading the reservation and reaching the hub', (role, quantity, net) => {
      const { state, act, advance, player, store, job, render, ship } = prepare(role);
      expect(job().offer.status).toBe('shortage');
      expect(render()).toContain('Не хватает');
      store.stock[role] = 20;
      const point=returnPoint(campaignView(state,player,1000));
      const before = player.factory.credits;
      expect(job().offer.status).toBe('ready');
      expect(job().offer.price * quantity).toBe(net);
      act(player, accept);
      const order = job().order!;
      expect(store.stock[role]).toBe(20 - quantity);
      expect(job()).toMatchObject({ reserved: quantity, pickup: 0, loaded: 0, offer: { supply: 20 - quantity } });
      expect(() => act(player, accept)).toThrow('уже принял');
      expect(render()).toContain('Назначить рейс');
      const drone = ship();
      expect(job()).toMatchObject({ reserved: 0, pickup: quantity, loaded: 0 });
      expect(job().choices).toHaveLength(0);
      advance(drone.pickupAt!);
      expect(job()).toMatchObject({ reserved: 0, pickup: 0, loaded: quantity });
      expect(player.factory.credits).toBe(before);
      const receipt = drone.until;
      advance(receipt);
      expect(player.factory.credits).toBe(before + net);
      expect(order.accepted).toBe(quantity);
      expect(warehouse(state, hubId(player.faction)).stock[role] ?? 0).toBe(0);
      expect(render()).toContain('+' + net + ' кр.');
      expect(render()).toContain('Выставить на бирже');
      advance(receipt + 35);
      expect(player.factory.credits).toBe(before + net);
      expect(player.contribution?.total.orders).toBe(1);
      const snapshot=campaignView(state,player,1000);
      const rows=returnRows(snapshot,point).map(row=>row.label).join(' ');
      expect(rows).toContain('Баланс +'+net);
      expect(rows).toContain('Доставлено '+quantity);
      expect(rows).toContain('Закрыто заказов 1');
      expect(workHistory(snapshot)).toContain(encodeURIComponent(order.id));
      expect(snapshot.player.contribution?.recent).toHaveLength(1);
      expect(store.stock[role]).toBe(20 - quantity);
    });

  it('protects late starters once, then exposes only real demand when the common pool runs out', () => {
    const { state, act, player, store, job, render, ship, advance } = prepare();
    const others = Array.from({ length: 4 }, (_, i) => joinCampaign(state, 'm'+i, 'М'+i, 'foundry', 'airframe'));
    for (const other of others) {
      other.factory.isPaused = true;
      warehouse(state, factoryId(other.id)).stock.airframe = 8;
      act(other, accept);
    }
    store.stock.airframe = 10;
    act(player, accept);
    const flight = ship();
    advance(flight.until);
    expect(player.factory.credits).toBe(972);
    advance(CYCLE_MINUTES);
    const next = { type: 'world', command: { action: 'municipal-order', season: 1, cycle: 1 } } as const;
    for (const other of others) act(other, next);
    expect(job().offer).toMatchObject({ remaining: 0, status: 'budget', introductory: false });
    expect(render()).toContain('Следующее предложение через 6 ч');
    expect(render()).toContain('#exchange/airframe/sell');
    expect(() => act(player, next)).toThrow('бюджет этого цикла исчерпан');
    expect(player.factory.credits).toBe(972);
    expect(store.stock.airframe).toBe(6);
    act(state.players[1]!, { type:'world', command:{ action:'order', side:'bid', good:'airframe', quantity:1, price:35 } });
    expect(render()).not.toContain('Проверить заявку');
    act(others[0]!, { type:'world', command:{ action:'order', side:'bid', good:'airframe', quantity:1, price:19 } });
    expect(render()).toContain('Проверить заявку');
    act(player, { type:'world', command:{ action:'order', side:'ask', good:'airframe', quantity:1, price:19 } });
    expect(player.factory.credits).toBe(991);
    expect(state.world!.orders.map(o => o.faction)).toEqual(['relay']);
  });

  it('publishes measured milestones once on acceptance, never on refresh',()=>{
    const {state,player,store,act,ship,advance,view}=prepare();
    const total={delivered:999,orders:9,produced:0,modules:0};
    player.contribution={total,cycles:{1:{...total}}};
    store.stock.airframe=4;
    act(player,accept);
    const flight=ship();
    const news=()=>view().events.filter(e=>e.message.startsWith('Вестник'));
    expect(news()).toHaveLength(0);
    advance(flight.until);
    expect(news().map(e=>e.message).join(' ')).toContain('1003 ед.');
    expect(news().map(e=>e.message).join(' ')).toContain('10 закрытых заказов');
    advance(state.minute+60);
    expect(news()).toHaveLength(2);
    expect(campaignView(state,state.players.find(p=>p.faction==='relay')!,1000).events.some(e=>e.message.startsWith('Вестник'))).toBe(false);
  });

  it('only offers usable transport and distinguishes allocated freight, budget and actual buyers', () => {
    const { state, act, player, supplier, store, job, render, ship, advance } = prepare();
    store.stock.airframe = 20;
    act(player, accept);
    const order = job().order!;
    const terms = order.municipal!;
    terms.freightSpent = terms.freightAllowance;
    expect(job().choices).toHaveLength(0);
    expect(render()).toContain('Лимита перевозки');
    terms.freightSpent = 0;
    state.drones[0]!.phase = 'maintenance';
    expect(job().choices).toHaveLength(1);
    state.drones[1]!.phase = 'charging';
    expect(render()).toContain('Нет свободного транспорта');
    for (let i = 0; i < 3; i++) {
      const ally = joinCampaign(state, 'a' + i, 'Союзник ' + i, 'foundry', 'airframe');
      warehouse(state, factoryId(ally.id)).stock.airframe = 4;
      act(ally, accept);
    }
    const other = campaignView(state, supplier, 1000);
    expect(municipalJob(other).offer.status).toBe('shortage');
    expect(municipalCard(other, municipalJob(other))).toContain('Стартовый резерв · 88 кр.');
    state.world!.orders.push({ faction: 'foundry', id: 'buy', member: supplier.id, amount: 2, good: 'airframe', side: 'bid', price: 21 });
    expect(render()).not.toContain('Проверить заявку');
    state.drones[0]!.phase = 'idle';
    const flight = ship();
    advance(flight.until);
    expect(order.accepted).toBe(4);
    expect(render()).toContain('#exchange/airframe/buy');
  });

  it('rejects outdated cards, releases reserved stock and never credits undelivered cargo', () => {
    const { state, act, advance, player, store, job, render } = prepare();
    store.stock.airframe = 20;
    expect(() => parseCampaignCommand({ type: 'world', command: { action: 'municipal-order' } })).toThrow();
    expect(() => act(player, { type: 'world', command: { action: 'municipal-order', season: 2, cycle: 0 } })).toThrow('устарело');
    act(player, accept);
    state.minute = CYCLE_MINUTES - 1;
    expect(job().choices).toHaveLength(0);
    advance(CYCLE_MINUTES);
    expect(store.stock.airframe).toBe(20);
    expect(job().offer.status).toBe('ready');
    expect(render()).toContain('Снят резерв · 4 ед.');
    expect(() => act(player, accept)).toThrow('устарело');
    expect(state.contracts).toHaveLength(1);
    expect(player.factory.credits).toBe(900);
  });

  it('records a single release when pickup and expiry share a tick', () => {
    const { state, act, advance, player, store, job, render, ship } = prepare();
    store.stock.airframe = 20;
    act(player, accept);
    const drone = ship();
    const shift = CYCLE_MINUTES - drone.pickupAt!;
    state.minute += shift;
    drone.pickupAt! += shift;
    drone.until += shift;
    advance(CYCLE_MINUTES);
    expect(job().previous?.municipal?.released).toBe(4);
    expect(store.stock.airframe).toBe(20);
    expect(render()).toContain('Снят резерв · 4 ед.');
    expect(drone.cargo).toEqual({});
    expect(player.factory.credits).toBe(900);
  });

  it('keeps cargo in transit until an expired, blocked shipment physically returns', () => {
    const { state, act, advance, player, store, job, render, ship } = prepare();
    state.minute = CYCLE_MINUTES - 60;
    store.stock.airframe = 20;
    act(player, accept);
    const drone = ship();
    advance(drone.pickupAt!);
    job().hub!.capacity = 0;
    advance(drone.until);
    expect(drone.phase).toBe('blocked');
    advance(CYCLE_MINUTES);
    expect(drone.phase).toBe('returning');
    expect(render()).toContain('возвращает груз');
    expect(store.stock.airframe).toBe(16);
    advance(drone.until);
    expect(render()).toContain('Возвращено на завод · 4 ед.');
    expect(store.stock.airframe).toBe(20);
    expect(player.factory.credits).toBe(900);
  });
});
