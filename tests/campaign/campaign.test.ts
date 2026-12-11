import { describe, expect, it } from 'vitest';
import { advanceCampaign, applyCampaignCommand, campaignView, createCampaign, joinCampaign, warehouse } from '../../src/campaign/engine';
import { ASSEMBLY, CYCLE_MINUTES, MODULES, SUPPLY, cargoSize, factoryId, fieldId, hubId, type CampaignCommand, type Inventory, type Player } from '../../src/campaign/model';
import { parseCampaignCommand } from '../../server/campaign-validation';

function setup() {
  const state = createCampaign(false);
  const mechanics = joinCampaign(state, 'mechanics', 'Механик', 'foundry', 'airframe');
  const batteries = joinCampaign(state, 'power', 'Энергетик', 'foundry', 'battery');
  const electronics = joinCampaign(state, 'electronic', 'Электронщик', 'foundry', 'controller');
  const opponent = joinCampaign(state, 'rival', 'Соперник', 'relay', 'airframe');
  const start = Date.UTC(2026, 11, 10);
  const act = (player: Player, command: CampaignCommand) => applyCampaignCommand(state, player, command, start + state.minute * 1000);
  act(mechanics, { type: 'start' });
  const advance = (minute: number) => advanceCampaign(state, start + minute * 1000, 1000);
  return { state, mechanics, batteries, electronics, opponent, act, advance };
}

describe('closed campaign', () => {
  it('runs all three tabletop starter lines and pays an escrowed contract only when a drone unloads', () => {
    const { state, mechanics, batteries, electronics, act, advance } = setup();
    advance(45);
    expect(warehouse(state, factoryId(mechanics.id)).stock.airframe).toBeGreaterThanOrEqual(4);
    expect(warehouse(state, factoryId(batteries.id)).stock.battery).toBeGreaterThan(0);
    expect(warehouse(state, factoryId(electronics.id)).stock.controller).toBeGreaterThan(0);

    act(batteries, { type: 'contract', good: 'airframe', price: 10, quantity: 4, hours: 2 });
    const contract = state.contracts[0]!;
    const drone = state.drones[0]!;
    expect(batteries.factory.credits).toBe(860);
    act(mechanics, { type: 'route', drone: drone.id, from: factoryId(mechanics.id), to: hubId('foundry'),
      cargo: { airframe: 4 }, contract: contract.id, repeat: false, batteryBelow: null });
    expect(mechanics.factory.credits).toBe(900);
    expect(drone.cargo).toEqual({ airframe: 4 });
    advance(drone.until);
    expect(contract.accepted).toBe(4);
    expect(mechanics.factory.credits).toBe(940);
    expect(warehouse(state, hubId('foundry')).stock.airframe).toBe(4);
    expect(drone.phase).toBe('returning');
    advance(drone.until);
    expect(drone.phase).toBe('charging');
    advance(drone.until);
    expect(drone.phase).toBe('idle');
    expect(drone.trips).toBe(1);
  });

  it('keeps blocked cargo aboard and delivers it once after diversion', () => {
    const { state, mechanics, act, advance } = setup();
    const hub = warehouse(state, hubId('foundry'));
    hub.stock = { lithium: hub.capacity };
    const field = warehouse(state, fieldId('foundry'));
    advance(20);
    const drone = state.drones[0]!;
    act(mechanics, { type: 'route', drone: drone.id, from: factoryId(mechanics.id), to: hub.id,
      cargo: { airframe: 1 }, contract: null, repeat: true, batteryBelow: null });
    advance(drone.until + 2);
    expect(drone.phase).toBe('blocked');
    expect(drone.cargo).toEqual({ airframe: 1 });
    expect(hub.stock.airframe).toBeUndefined();
    act(mechanics, { type: 'divert', drone: drone.id, to: field.id });
    advance(drone.until);
    expect(drone.cargo).toEqual({});
    expect(field.stock.airframe).toBe(1);
    expect(state.events.filter(event => event.message.includes('ждёт разгрузки'))).toHaveLength(1);
  });

  it('resolves control, quota and a funded megaproject across two cycles', () => {
    const { state, mechanics, act, advance } = setup();
    const field = warehouse(state, fieldId('foundry'));
    const hub = warehouse(state, hubId('foundry'));
    field.stock = { airframe: 8, battery: 8, controller: 4 };
    advance(CYCLE_MINUTES);
    expect(state.cycles[0]).toEqual({ cycle: 1, kits: { foundry: 4, relay: 0 }, owner: 'foundry' });
    expect(state.winner).toBeNull();
    act(mechanics, { type: 'lithium', quantity: 8 });
    expect(state.quota.foundry).toBe(16);
    advance(CYCLE_MINUTES + 12);
    expect(hub.stock.lithium).toBe(20);

    hub.stock = { airframe: 20, battery: 18, controller: 12 };
    for (const module of Object.keys(MODULES) as Array<keyof typeof MODULES>) {
      act(mechanics, { type: 'module', module });
    }
    field.stock = { airframe: 2, battery: 2, controller: 1 };
    advance(2 * CYCLE_MINUTES);
    expect(state.winner).toBe('foundry');
    expect(state.ended).toBe(true);
    expect(state.streak).toBe(2);
  });

  it('returns expired escrow, rejects stale edits and keeps rival logistics private', () => {
    const { state, mechanics, opponent, act, advance } = setup();
    act(mechanics, { type: 'contract', quantity: 5, price: 12, hours: 1, good: 'controller' });
    expect(mechanics.factory.credits).toBe(840);
    advance(60);
    expect(mechanics.factory.credits).toBe(900);
    act(mechanics, { type: 'edit', revision: 0, command: { type: 'pause', paused: true } });
    expect(() => act(mechanics, { type: 'edit', revision: 0, command: { type: 'pause', paused: false } })).toThrow(/изменился/);
    const produced = { ...mechanics.produced };
    advance(75);
    expect(mechanics.produced).toEqual(produced);
    const view = campaignView(state, opponent, 1000);
    expect(view.warehouses.every(store => store.faction === 'relay')).toBe(true);
    expect(view.players.find(member => member.id === mechanics.id)).not.toHaveProperty('factory');
    expect(view.contracts).toEqual([]);
  });

  it('can win using only production, procurement and flights from the three starter plants', () => {
    const { state, mechanics, batteries, electronics, opponent, act, advance } = setup();
    act(opponent, { type: 'edit', revision: 0, command: { type: 'pause', paused: true } });
    const hub = warehouse(state, hubId('foundry'));
    const field = warehouse(state, fieldId('foundry'));
    const batteryPlant = warehouse(state, factoryId(batteries.id));
    const plants = [batteries, mechanics, electronics].map(player => ({
      role: player.role, store: warehouse(state, factoryId(player.id)),
    }));
    const modules = Object.keys(MODULES) as Array<keyof typeof MODULES>;
    const canSupply = (stock: Inventory, need: Inventory) =>
      Object.entries(need).every(([good, quantity]) => (stock[good as keyof Inventory] ?? 0) >= quantity);
    for (let minute = 6; minute <= 6 * CYCLE_MINUTES && !state.ended; minute += 6) {
      advance(minute);
      if (state.ended) break;
      const lithiumBuyer = [batteries, mechanics, electronics].find(player => player.factory.credits >= 288);
      if (lithiumBuyer && (hub.stock.lithium ?? 0) < 12 && !state.purchases.length) {
        act(lithiumBuyer, { type: 'lithium', quantity: 24 });
      }
      for (const module of modules) {
        if (!state.modules.foundry.includes(module) && canSupply(hub.stock, MODULES[module].inputs)) {
          act(mechanics, { type: 'module', module });
        }
      }
      if (state.drones.filter(drone => drone.faction === 'foundry').length === 2 && canSupply(hub.stock, ASSEMBLY)) {
        act(mechanics, { type: 'commission' });
      }
      for (const drone of state.drones.filter(asset => asset.faction === 'foundry' && asset.phase === 'idle')) {
        const send = (from: string, to: string, cargo: Inventory) =>
          act(mechanics, { type: 'route', drone: drone.id, from, to, cargo, repeat: false, contract: null, batteryBelow: null });
        const flyingTo = (id: string) => state.drones.some(asset => asset.phase === 'outbound' && asset.route?.to === id);
        if (!canSupply(field.stock, SUPPLY) && canSupply(hub.stock, SUPPLY) && !flyingTo(field.id)) {
          send(hub.id, field.id, SUPPLY);
        } else if ((batteryPlant.stock.lithium ?? 0) < 6 && (hub.stock.lithium ?? 0) >= 12
            && cargoSize(batteryPlant.stock) <= batteryPlant.capacity - 12 && !flyingTo(batteryPlant.id)) {
          send(hub.id, batteryPlant.id, { lithium: 12 });
        } else {
          const ready = plants.find(({ role, store }) => (hub.stock[role] ?? 0) < 24 && (store.stock[role] ?? 0) >= 4
            && !state.drones.some(asset => asset.phase === 'outbound' && asset.route?.from === store.id));
          const quantity = ready && Math.min(ready.store.stock[ready.role] ?? 0, 12, hub.capacity - cargoSize(hub.stock));
          if (ready && quantity && quantity >= 4) send(ready.store.id, hub.id, { [ready.role]: quantity });
        }
      }
    }
    expect(state.winner).toBe('foundry');
    expect(state.drones.filter(drone => drone.faction === 'foundry')).toHaveLength(3);
  });

  it('rejects invalid quantities, module names and factory edits at the boundary', () => {
    expect(() => parseCampaignCommand({ type: 'lithium', quantity: -1 })).toThrow();
    expect(() => parseCampaignCommand({ type: 'module', module: 'constructor' })).toThrow();
    expect(() => parseCampaignCommand({ type: 'edit', revision: 0, command: { type: 'toggle', id: 'b3', enabled: 1 } })).toThrow();
  });
});
