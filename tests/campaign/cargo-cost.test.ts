import { describe, expect, it } from 'vitest';
import { parseCampaignCommand } from '../../server/campaign-validation';
import { cargoChain, cargoCost } from '../../src/campaign/cargo-cost';
import { CARGO_COMPONENTS, TRANSPORT } from '../../src/campaign/content';
import { applyCampaignCommand, campaignView, createCampaign, joinCampaign, warehouse, CampaignError } from '../../src/campaign/engine';
import { applyGovernedCampaignCommand } from '../../src/campaign/governance';
import { cargoSize, factoryId, hubId, type CampaignCommand } from '../../src/campaign/model';

function scenario() {
  const state = createCampaign();
  const player = joinCampaign(state, 'p', 'Завод', 'foundry', 'airframe');
  joinCampaign(state, 'other', 'Союзник', 'foundry', 'controller');
  joinCampaign(state, 'enemy', 'Соперник', 'relay', 'airframe');
  const act = (command: CampaignCommand) => applyCampaignCommand(state, player, command, 1000);
  act({ type:'start' });
  const quote = (path: 'hub'|'factory') => cargoCost(campaignView(state, player, 1000), path)!;
  return { state, player, act, quote, hub:warehouse(state,hubId('foundry')), own:warehouse(state,factoryId('p')) };
}

describe('Cargo-02 economics', () => {
  it('counts shared subassemblies, double cells and alternatives for a single vehicle', () => {
    const old = cargoChain({ frame:4, motors:4, battery:2, controller:1, radio:1 });
    expect([cargoSize(old.raw), old.seconds]).toEqual([46, 200]);
    const kit = cargoChain(TRANSPORT.cargo[7]);
    expect(kit.raw).toEqual({ resin:2, sand:2, ore:2, copper:8, lithium:2 });
    expect(kit.seconds).toBe(65.5);
    expect(kit.stationCost).toBe(960);
    expect(kit.research).toEqual(['telemetry']);
    const factory = cargoChain({ drone:1 });
    expect([cargoSize(factory.raw), factory.seconds, factory.stationCost]).toEqual([20, 97.5, 1520]);
    expect(factory.research).toEqual([]);
    expect(cargoChain({ drone:1 }, {}, false).seconds).toBe(101.5);
    expect(cargoChain(CARGO_COMPONENTS, {}, false).raw.bauxite).toBe(1);
    expect(cargoChain(CARGO_COMPONENTS, { wire:1 }).raw.copper).toBe(7);
  });

  it('uses free stock, market depth and freight only within the faction and separates uncertain totals', () => {
    const { state, own, hub, quote } = scenario();
    own.stock = { frame:1, motors:1, radio:1 };
    own.reservations = { reserved:{ battery:1 } };
    expect(quote('hub').locked).toEqual([]);
    expect(quote('hub').purchases).toEqual({ copper:3 });
    expect(quote('hub').total).toBeNull();
    for (const [member, price, amount] of [['enemy',1,3],['other',8,2],['other',2,1],['p',1,3]] as const) {
      state.world!.orders.push({ faction:member === 'enemy' ? 'relay':'foundry', id:member+price, member, price, amount, side:'ask', good:'copper' });
    }
    const result = quote('hub');
    expect(result.market).toEqual({ price:18, shortage:{} });
    expect(result.total).toBe(18 + result.inbound!.fee + result.outbound!.fee);
    expect(result.inbound!.minutes).toBeGreaterThan(0);
    expect(own.stock).toEqual({ frame:1, motors:1, radio:1 });
    state.drones.forEach(d => { d.phase = 'charging'; });
    expect(quote('hub').total).toBeNull();
    Object.assign(hub.stock,CARGO_COMPONENTS);
    expect(quote('hub')).toMatchObject({ total:0, deficit:{}, work:{ seconds:0 } });
  });

  it('consumes exactly the selected bill and bases the new vehicle at that location', () => {
    const { state, own, hub, act, quote } = scenario();
    expect(quote('hub').locked).toEqual(['metrology','telemetry']);
    for (const good of Object.keys(CARGO_COMPONENTS) as (keyof typeof CARGO_COMPONENTS)[]) {
      state.world!.orders.push({ faction:'foundry', id:good, member:'other', price:10, amount:1, side:'ask', good });
    }
    expect(quote('hub').parts).toEqual({ price:40, shortage:{} });
    own.stock.drone = 1;
    Object.assign(hub.stock, CARGO_COMPONENTS);
    expect(quote('factory').total).toBe(0);
    act({ type:'world', command:{ action:'assemble', vehicle:'cargo' } });
    expect(state.drones.at(-1)?.home).toBe(hub.id);
    expect(own.stock.drone).toBe(1);
    expect(quote('hub').deficit).toEqual(CARGO_COMPONENTS);
    act(parseCampaignCommand({ type:'commission', source:'factory' }));
    expect(state.drones.at(-1)?.home).toBe(own.id);
    expect(own.stock.drone ?? 0).toBe(0);
    expect(() => parseCampaignCommand({ type:'commission', source:'other' })).toThrow();
  });

  it('never substitutes common stock for a drone lost during a vote', () => {
    const { state, own, hub } = scenario();
    own.stock.drone = 1;
    Object.assign(hub.stock, CARGO_COMPONENTS);
    const apply = (index:number, cmd:CampaignCommand) => applyGovernedCampaignCommand(state,state.players[index]!,cmd,1000,applyCampaignCommand,CampaignError);
    apply(0, { type:'commission', source:'factory' });
    const proposal = state.factionProposals![0]!;
    expect(proposal.status).toBe('pending');
    own.stock.drone = 0;
    apply(1, { type:'vote', proposal:proposal.id, approve:true });
    expect(state.factionProposals![0]!.status).toBe('failed');
    expect(hub.stock).toMatchObject(CARGO_COMPONENTS);
    expect(state.drones).toHaveLength(4);
  });
});
