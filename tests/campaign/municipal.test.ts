import { describe, expect, it } from 'vitest';
import { parseCampaignCommand } from '../../server/campaign-validation';
import { advanceCampaign, applyCampaignCommand, createCampaign, joinCampaign, warehouse } from '../../src/campaign/engine';
import { starterAssembly } from '../../src/campaign/factory';
import { CYCLE_MINUTES, factoryId, hubId, type CampaignCommand, type Player } from '../../src/campaign/model';
import { municipalOffer } from '../../src/campaign/municipal';

const start = 1_000;
const accept = parseCampaignCommand({ type: 'world', command: { action: 'municipal-order' } });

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
    expect(() => act(members[4]!, accept)).toThrow('бюджет этого цикла исчерпан');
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
    act(members[4]!, accept);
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
