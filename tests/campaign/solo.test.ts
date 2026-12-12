import { describe, expect, it } from 'vitest';
import { PROJECTS } from '../../src/campaign/content';
import { applyCampaignCommand, warehouse } from '../../src/campaign/engine';
import { CYCLE_MINUTES, factoryId, hubId, operationWarehouse, type CampaignCommand, type CampaignState } from '../../src/campaign/model';
import { installedProjectModules, projectWarehouse } from '../../src/campaign/projects';
import { advanceSoloCampaign, createSoloAccess, newSoloCampaign } from '../../src/campaign/solo';
import { rivalWorkshop } from '../../src/campaign/solo-rival';
import { soloSuppliers } from '../../src/campaign/solo-suppliers';

function activeSolo() {
  const state = newSoloCampaign();
  const player = state.players[0]!;
  const now = 1_000;
  const action = (command: CampaignCommand) => applyCampaignCommand(state, player, command, now);
  action({ type: 'start' });
  const advance = (minute: number) => advanceSoloCampaign(state, now + minute * 60_000, 60_000, minute);
  return { state, player, action, advance };
}

describe('offline campaign', () => {
  it('resumes its own save and applies shared actions immediately without a vote', async () => {
    let time = 10_000;
    const data = new Map<string, string>();
    const storage = {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => { data.set(key, value); },
    };
    const clock = () => time;
    const campaign = createSoloAccess(storage, clock, 1_000);
    const initial = await campaign.read();
    expect(initial.players.filter(player => player.faction === initial.player.faction)).toHaveLength(4);
    expect(campaign.specialization?.available(initial)).toBe(true);
    const customized = await campaign.specialization!.change('battery');
    expect(customized.player.role).toBe('battery');
    expect(customized.warehouses.find(store => store.id === factoryId(initial.player.id))?.stock.lithium).toBe(10);
    await campaign.send({ type: 'start' });
    const direct = await campaign.send({ type: 'world', command: { action: 'funding', quantity: 75 } });
    expect(direct.player.factory.credits).toBe(initial.player.factory.credits + 75);
    expect(direct.factionProposals).toBeUndefined();
    await expect(campaign.specialization!.change('controller')).rejects.toThrow('в лобби');
    time += 12_000;
    const afterReload = createSoloAccess(storage, clock, 1_000);
    const resumed = await afterReload.read();
    expect(resumed.startedAt).toBe(10_000);
    expect(resumed.minute).toBe(12);
    expect(resumed.player.factory.credits).toBe(direct.player.factory.credits);
    expect(resumed.player.role).toBe('battery');
    expect(await afterReload.read(resumed)).toBe(resumed);
  });

  it('migrates existing saves once and refuses to replace an edited starter factory', async () => {
    const old = newSoloCampaign();
    const suppliers = new Set<string>(soloSuppliers.map(member => member.id));
    old.players = old.players.filter(player => !suppliers.has(player.id));
    old.warehouses = old.warehouses.filter(store => !soloSuppliers.some(member => store.id === factoryId(member.id)));
    for (const sector of old.world!.sectors.filter(site => site.material === 'crude')) {
      delete sector.material;
      sector.kind = 'plains';
    }
    let data = JSON.stringify(old);
    const campaign = createSoloAccess({ getItem: () => data, setItem: (_key, value) => { data = value; } }, () => 1_000);
    const first = await campaign.read();
    expect(first.players.filter(player => suppliers.has(player.id))).toHaveLength(3);
    expect(first.world?.sectors.filter(sector => sector.material === 'crude')).toHaveLength(2);
    expect(await campaign.read(first)).toBe(first);
    const current = await campaign.send({ type: 'edit', revision: first.player.revision, command: { type: 'pause', paused: true } });
    expect(campaign.specialization?.available(current)).toBe(false);
    await expect(campaign.specialization!.change('controller')).rejects.toThrow('настройки завода');
    expect((JSON.parse(data) as CampaignState).players[0]?.factory.isPaused).toBe(true);
  });

  it('produces, reserves and delivers cooperative stock against a direct order and a market match', () => {
    const { state, player, action, advance } = activeSolo();
    advance(120);
    const playerStore = warehouse(state, factoryId(player.id));
    const directSupplier = soloSuppliers.find(member => member.role === 'controller')!;
    action({ type: 'contract', supplier: directSupplier.id, good: 'controller', quantity: 2, price: 18, hours: 2 });
    const direct = state.contracts.at(-1)!;
    advance(126);
    const supplierStore = warehouse(state, factoryId(directSupplier.id));
    expect(supplierStore.reservations?.[direct.id]?.controller).toBe(2);
    expect(direct).toMatchObject({ supplier: directSupplier.id, accepted: 0 });
    action({ type: 'world', command: { action: 'insurance', contract: direct.id } });
    expect(state.world?.policies[0]?.contract).toBe(direct.id);
    const market = state.warehouses.find(store => store.sector === playerStore.sector && store.park === 0)!;
    action({ type: 'world', command: { action: 'order', side: 'bid', market: market.id, good: 'airframe', quantity: 2, price: 24 } });
    const matched = state.contracts.find(order => order.buyer === player.id && order.good === 'airframe')!;
    expect(state.world?.trades.at(-1)).toMatchObject({ market: market.id, good: 'airframe', amount: 2 });
    expect(matched.accepted).toBe(0);
    advance(230);
    expect(direct.accepted).toBe(2);
    expect(matched.accepted).toBe(2);
    expect(playerStore.stock).toMatchObject({ controller: 2, airframe: 2 });
    action({ type: 'world', command: { action: 'order', side: 'ask', market: market.id, good: 'airframe', quantity: 1, price: 16 } });
    advance(234);
    const resale = state.contracts.find(order => order.supplier === player.id && order.good === 'airframe')!;
    expect(soloSuppliers.some(member => member.id === resale.buyer)).toBe(true);
    expect(playerStore.reservations?.[resale.id]?.airframe).toBe(1);
    const transport = state.drones.find(drone => drone.faction === player.faction && drone.phase === 'idle' && !drone.route)!;
    action({ type: 'route', drone: transport.id, from: playerStore.id, to: resale.to!, cargo: { airframe: 1 },
      contract: resale.id, repeat: false, batteryBelow: null });
    const beforeDelivery = player.factory.credits;
    advance(300);
    expect(resale.accepted).toBe(1);
    expect(player.factory.credits).toBe(beforeDelivery + 16);
    expect(state.factionProposals).toBeUndefined();
  });

  it('supplies a locally authorized construction contract using the regular project and transport rules', () => {
    const { state, player, action, advance } = activeSolo();
    advance(120);
    state.world!.technologies.foundry.push('mobile-plants');
    const sector = state.world!.sectors.find(entry => entry.owner === player.faction && entry.kind === 'base')!;
    action({ type: 'world', command: { action: 'project-site', project: 'mobile', sector: sector.id } });
    const project = projectWarehouse(state, player.faction, 'mobile')!;
    action({ type: 'world', command: { action: 'project-contract', project: 'mobile', good: 'airframe', quantity: 2,
      price: 20, hours: 2, factionFunds: true } });
    const order = state.contracts.at(-1)!;
    expect(order.to).toBe(project.id);
    advance(230);
    expect(order.accepted).toBe(2);
    expect(project.stock.airframe).toBe(2);
    expect(state.factionProposals).toBeUndefined();
  });

  it('produces equipment, captures a sector, conducts research and fulfills municipal freight on its own', () => {
    const { state, advance } = activeSolo();
    advance(2_880);
    const rivals = state.players.filter(player => player.faction === 'relay');
    expect(rivals.some(player => (player.produced.drone ?? 0) > 0)).toBe(true);
    expect(state.contracts.some(contract => contract.faction === 'relay' && contract.accepted === contract.quantity)).toBe(true);
    expect(state.world?.technologies.relay).toContain('guidance');
    expect(state.world?.sectors.some(sector => sector.owner === 'relay' && sector.q < 3
      && (state.world?.front?.sectors[sector.id]?.units.relay ?? 0) > 0)).toBe(true);
  }, 45_000);

  it('reinforces a held sector when a hostile group approaches', () => {
    const { state, player, action, advance } = activeSolo();
    const approach = state.world!.sectors.find(sector => sector.q === 2 && sector.r === 0)!;
    const target = state.world!.sectors.find(sector => sector.q === 3 && sector.r === 0)!;
    approach.owner = player.faction;
    action({ type: 'world', command: { action: 'fortify', sector: approach.id } });
    const depot = warehouse(state, operationWarehouse(player.faction, approach.id));
    depot.stock.drone = 1;
    action({ type: 'world', command: { action: 'deploy-units', from: depot.id, sector: target.id, quantity: 1 } });
    advance(360);
    expect(state.world?.front?.sectors[target.id]?.units.foundry ?? 0).toBe(0);
    expect(state.world?.front?.sectors[target.id]?.units.relay ?? 0).toBeGreaterThan(0);
    expect(target.owner).toBe('relay');
  });

  it('rebases freight to extract from a mine beyond the capital fleet range', () => {
    const { state, advance } = activeSolo();
    const world = state.world!;
    const mine = world.sectors.find(sector => sector.q === -1 && sector.r === -2)!;
    const post = world.sectors.find(sector => sector.q === 1 && sector.r === 0)!;
    expect(mine.material).toBe('rare');
    expect(post.kind).toBe('logistic');
    const objectives = world.sectors.filter(sector => sector.kind === 'strategic' || sector.q === 0 && sector.r === 0).slice(0, 3);
    for (const sector of [...objectives, mine, post]) {
      sector.owner = 'relay';
      sector.held = 2;
    }
    world.technologies.relay.push('telemetry', 'computing', 'guidance', 'storage', 'networks', 'airframes');
    Object.assign(warehouse(state, hubId('relay')).stock, { powercell: 4, radio: 6, rare: 0 });
    Object.assign(warehouse(state, factoryId(rivalWorkshop)).stock, { chip: 14, silicon: 8 });

    advance(300);
    const forwardDepot = operationWarehouse('relay', post.id);
    expect(state.drones.some(drone => drone.home === forwardDepot)).toBe(true);
    expect(state.players.find(member => member.id === rivalWorkshop)?.produced.processor ?? 0).toBeGreaterThanOrEqual(6);
    expect(world.technologies.relay).toContain('distributed-control');
  }, 15_000);

  it('lets the rival research and build the elevator from real deliveries and win the strategic cycle', () => {
    const { state, advance } = activeSolo();
    const world = state.world!;
    const relayHub = warehouse(state, hubId('relay'));
    const factory = warehouse(state, factoryId(rivalWorkshop));
    const objectives = world.sectors.filter(sector => sector.kind === 'strategic' || sector.q === 0 && sector.r === 0).slice(0, 3);
    for (const sector of objectives) {
      sector.owner = 'relay';
      sector.held = 2;
    }
    // Load the late-game scenario inputs. The rival must research the last technology and construct every module.
    world.technologies.relay.push('orbital-nav', 'airframes');
    Object.assign(relayHub.stock, { satellite: 6, composite: 10 });
    expect(projectWarehouse(state, 'relay', 'elevator')).toBeUndefined();
    expect(world.technologies.relay).not.toContain('orbital-assembly');
    const modules = PROJECTS.elevator[2];
    for (const [module, bill] of modules.entries()) {
      Object.assign(factory.stock, bill);
      advance(state.minute + 120);
      expect(installedProjectModules(state, 'relay', 'elevator')).toContain(module);
      for (const good of Object.keys(bill) as (keyof typeof factory.stock)[]) {
        expect(factory.stock[good] ?? 0).toBe(0);
      }
    }
    expect(world.technologies.relay).toContain('orbital-assembly');
    advance((Math.floor(state.minute / CYCLE_MINUTES) + 1) * CYCLE_MINUTES);
    expect(state.winner).toBe('relay');
  }, 15_000);
});

it('persists each bounded offline batch, skips only minutes after 24 hours and resumes on return',async()=>{
  const {state,player}=activeSolo();
  let time=1000+1500*1000;
  let save=JSON.stringify(state);
  const storage={getItem:()=>save,setItem:(_:string,s:string)=>{save=s;}};
  const open=()=>createSoloAccess(storage,()=>time,1000);
  let solo=open();
  let latest=await solo.read();
  expect(latest).toMatchObject({minute:180,catchUpTo:1500});
  await expect(solo.send({type:'world',command:{action:'funding',quantity:50}})).rejects.toThrow('досчитывает');
  solo=open();
  for(let i=0;i<8 && latest.catchUpTo;i++){
    latest=await solo.read(latest);
    expect(latest.minute).toBe(JSON.parse(save).minute);
    if (latest.catchUpTo) expect(latest.player.lastActiveMinute).toBe(0);
  }
  expect(latest.minute).toBe(1500);
  expect(latest.catchUpTo).toBeUndefined();
  expect(latest.player.offline).toEqual({through:1500,skipped:60});
  expect(latest.player.factory.credits).toBe(player.factory.credits);
  expect(latest.player.lastActiveMinute).toBe(1500);
  const seconds=latest.player.factory.simulationTimeSeconds;
  time+=1000;
  const next=await solo.read(latest);
  expect(next.player.factory.simulationTimeSeconds).toBeCloseTo(seconds+2);
  expect(next.player.offline?.skipped).toBe(60);
},30000);
