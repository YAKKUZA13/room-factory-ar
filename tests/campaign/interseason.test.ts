import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { openCampaign } from '../../server/campaign-server';
import { recordContribution } from '../../src/campaign/contribution';
import { applyCampaignCommand, CampaignError, createCampaign, joinCampaign, warehouse } from '../../src/campaign/engine';
import { applyGovernedCampaignCommand } from '../../src/campaign/governance';
import { FACTIONS, factoryId, hubId, type CampaignCommand, type CampaignState, type CampaignView } from '../../src/campaign/model';
import { createSoloAccess, newSoloCampaign } from '../../src/campaign/solo';
import { campaignSyncHeader } from '../../src/campaign/sync';
import { recordAchievement, type WorldCommand } from '../../src/campaign/world-model';

const world = (command: WorldCommand): CampaignCommand => ({ type: 'world', command });
const launch: CampaignCommand = { type: 'launch', season: 2 };
const next = world({ action: 'next', weeks: 2 });
const vote = (proposal: string): CampaignCommand => ({ type: 'vote', proposal, approve: true });
const offer = (target: string) => world({ action: 'offer-swap', season: 2, target });
const accept = (id: string) => world({ action: 'accept-swap', season: 2, offer: id });

it.each([4, 24])('transitions a %i-per-side HTTP lobby, persists consent and commits one simultaneous exchange', async size => {
  const dir = await mkdtemp(join(tmpdir(), 'campaign-swap-'));
  const file = join(dir, 'save.json');
  const campaign = createCampaign();
  const keys: Record<string, string> = {};
  const tokens: Record<string, string> = {};
  for (const faction of FACTIONS) for (let i = 0; i < size; i++) {
    const id = faction + i;
    joinCampaign(campaign, id, id, faction, faction === 'relay' ? 'battery' : 'controller');
    tokens[id] = randomBytes(32).toString('base64url');
    keys[createHash('sha256').update(tokens[id]).digest('hex')] = id;
  }
  const first = 'foundry1', second = 'relay1';
  const user = campaign.players[1]!;
  campaign.startedAt = Date.now() - 600000;
  campaign.minute = 10;
  applyCampaignCommand(campaign, user, world({action:'order',good:'battery',quantity:1,price:8,side:'bid'}), Date.now());
  applyCampaignCommand(campaign, user, {type:'contract',good:'battery',quantity:1,price:8,hours:3}, Date.now());
  const store = warehouse(campaign, factoryId(first));
  store.stock = { steel: 20 };
  const drone = campaign.drones[0]!;
  applyCampaignCommand(campaign,user,{type:'route',drone:drone.id,from:store.id,to:hubId('foundry'),
    cargo:{steel:10},repeat:true,batteryBelow:null,contract:null},Date.now());
  expect(drone.phase).toBe('pickup');
  expect(Object.values(store.reservations ?? {})).toContainEqual({steel:10});
  user.produced = { steel: 20 };
  user.offline = { skipped: 50, through: 1 };
  recordContribution(user, 8, 'delivered', 8);
  recordAchievement(campaign, first, 'Поставщик');
  recordAchievement(campaign, second, 'Энергетик');
  campaign.ended = true;
  campaign.winner = 'foundry';
  await writeFile(file, JSON.stringify({ campaign, keys, minuteMs: 60000 }), {mode:0o600});
  const persisted = async (): Promise<CampaignState> => JSON.parse(await readFile(file, 'utf8')).campaign;
  async function listen() {
    const api = openCampaign(file,60000);
    const server = createServer((req,res) => void api.handle(req.url!,req,res));
    await new Promise<void>(resolve => server.listen(0,'127.0.0.1',resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('Нет локального порта');
    return { base: 'http://127.0.0.1:' + address.port,
      close: () => new Promise<void>(resolve => server.close(() => resolve())) };
  }
  let server = await listen();
  async function request(actor:string, command?:CampaignCommand & { intent?: unknown }, since?:string) {
    return fetch(server.base + (command ? '/command' : '/state'), {
      method:command ? 'POST' : 'GET',
      headers:{ Authorization:'Bearer ' + tokens[actor], 'Content-Type':'application/json',
        ...(since ? {[campaignSyncHeader]:since} : {}) },
      body:command ? JSON.stringify(command) : undefined,
    });
  }
  const send = async (actor:string, command?:CampaignCommand):Promise<CampaignView> => {
    const response = await request(actor,command);
    const data = await response.json();
    expect(response.status,data.error).toBe(200);
    return data;
  };
  const threshold = Math.ceil(size * .51);
  // foundry0 (organizer) is absent throughout both joint decisions.
  async function approve(input:CampaignCommand, switched:boolean) {
    const proposed = await send('relay2',input);
    const id = proposed.factionProposals!.at(-1)!.id;
    const voters = (side:string) => proposed.players.filter(p => p.faction === side && p.id !== 'foundry0');
    for (const p of voters('foundry').slice(0,threshold)) await send(p.id,vote(id));
    const remaining = voters('relay').filter(p => p.id !== 'relay2');
    for (const p of remaining.slice(0,threshold-2)) await send(p.id,vote(id));
    const pending = await send('relay2');
    expect(pending.factionProposals!.at(-1)!.status).toBe('pending');
    expect(pending.ended).toBe(!switched);
    if (switched) expect(pending.startedAt).toBeNull();
    else expect(pending.world!.season).toBe(1);
    const last = remaining[threshold-2]!.id;
    const result = await send(last,vote(id));
    expect((await request(last,vote(id))).status).toBe(400);
    return result;
  }
  try {
    const lobby = await approve(next,false);
    expect(lobby.world!.season).toBe(2);
    expect(lobby.factionProposals).toEqual([]);
    const reset = await send(first);
    expect(reset.contracts).toEqual([]);
    expect(reset.drones.every(asset => asset.id !== drone.id && asset.phase === 'idle' && !asset.route && !asset.trips)).toBe(true);
    expect(reset.world!.front?.sectors ?? {}).toEqual({});
    expect(reset.world!.orders).toEqual([]);
    expect(reset.player).toMatchObject({ produced:{}, ports:[], factory:{ credits:900 } });
    expect(reset.player.offline).toBeUndefined();
    expect(reset.player.contribution).toBeUndefined();
    const clean = reset.warehouses.find(store => store.id === factoryId(first))!;
    expect(clean.reservations).toBeUndefined();
    expect(clean.stock).toEqual({});
    if (size === 24) expect((await request(first,world({action:'switch-faction',faction:'relay'}))).status).toBe(400);
    expect((await request(first,offer('foundry2'))).status).toBe(400);
    const old = (await send(first,offer(second))).world!.swaps![0]!.id;
    expect((await send('relay3')).world!.swaps).toEqual([]);
    expect((await request(first,accept(old))).status).toBe(400);
    expect((await request('relay3',accept(old))).status).toBe(400);
    await send(first,world({action:'cancel-swap',offer:old,season:2}));
    expect((await request(second,accept(old))).status).toBe(400);
    const pending = await send('relay3',launch);
    const exchange = (await send(first,offer(second))).world!.swaps![0]!.id;
    expect(exchange).not.toBe(old);
    await send(second,offer(first));
    await server.close();
    server = await listen();
    const before = await (await request(first,undefined,'init')).json();
    expect(before.view.world.swaps).toHaveLength(2);
    const reverse = before.view.world.swaps[1].id;
    const responses = await Promise.all([request(second,accept(exchange)),request(first,accept(reverse))]);
    expect(responses.map(r => r.status).sort()).toEqual([200,400]);
    const refreshed = await (await request(first,undefined,before.cursor)).json();
    expect(refreshed.kind).toBe('snapshot');
    const changed:CampaignView = refreshed.view;
    expect(changed.player.faction).toBe('relay');
    expect((await request(first,{ ...launch, intent: {
      id:'a'.repeat(32), player:first, season:2, serial:1, faction:'foundry',
    } })).status).toBe(409);
    expect((await send(second)).player.faction).toBe('foundry');
    expect(changed.warehouses.every(store=>store.faction==='relay')).toBe(true);
    expect(changed.world!.treasury.foundry).toBe(0);
    expect(changed.world!.swaps).toEqual([]);
    expect(changed.world!.archive[0]!.profiles).toEqual({ [first]:{faction:'foundry',awards:['Поставщик']} });
    expect(changed.world!.archive[0]!.report!.personal).toEqual({ [first]:{delivered:8,produced:0,orders:0,modules:0} });
    expect(changed.world!.achievements).toEqual({[first]:['Поставщик']});
    expect((await request(first,vote(pending.factionProposals!.at(-1)!.id))).status).toBe(400);
    const stores = (await persisted()).warehouses.filter(store=>store.plot!==undefined);
    expect(stores).toHaveLength(size*2);
    expect(new Set(stores.map(s=>s.sector+':'+s.plot)).size).toBe(size*2);
    const open = (await send(first,offer(second))).world!.swaps![0]!.id;
    const running = await approve(launch,true);
    expect(running.startedAt).not.toBeNull();
    expect(running.world!.swaps).toBeUndefined();
    expect((await request(second,accept(open))).status).toBe(400);
    expect((await request('foundry0',{type:'start'})).status).toBe(400);
    expect((await request(second,launch)).status).toBe(400);
    expect((await request(first,world({action:'order',side:'bid',price:1,quantity:1,good:'steel',
      market:(await persisted()).warehouses.find(w=>w.faction==='foundry' && w.park!==undefined)!.id}))).status).toBe(400);
    const saved = await persisted();
    expect(saved.startedAt).toBe(running.startedAt);
    expect(saved.events.filter(e=>e.message==='Кампания началась.')).toHaveLength(1);
    expect(saved.world!.archive).toHaveLength(1);
    expect(warehouse(saved,hubId('foundry')).stock.lithium).toBe(12);
  } finally { await server.close(); await rm(dir,{recursive:true,force:true}); }
},30000);

it('requires both sides in a 1v1 and leaves both factories intact when one side has no plot', () => {
  const state = createCampaign();
  joinCampaign(state,'a','А','foundry','controller');
  joinCampaign(state,'b','Б','relay','battery');
  const send = (id:string,cmd:CampaignCommand) => applyGovernedCampaignCommand(state,
    state.players.find(p=>p.id===id)!,cmd,1000,applyCampaignCommand,CampaignError);
  send('b',{type:'launch',season:1});
  expect(state.startedAt).toBeNull();
  send('a',vote(state.factionProposals![0]!.id));
  state.ended=true;
  send('b',next);
  expect(state.ended).toBe(true);
  send('a',vote(state.factionProposals!.at(-1)!.id));
  send('a',offer('b'));
  const id = state.world!.swaps![0]!.id;
  for (const sector of state.world!.sectors) if (sector.owner==='foundry') sector.owner=null;
  const before=structuredClone(state);
  expect(()=>send('b',accept(id))).toThrow(/участков/);
  expect(state).toEqual(before);
  send('b',world({action:'cancel-swap',offer:id,season:2}));
  expect(state.world!.swaps).toEqual([]);
});

it('rebuilds the current solo roster only at reset, with a new role and no stale workshop goal',async()=>{
  const state = newSoloCampaign();
  const old = state.players[1]!;
  warehouse(state, factoryId(old.id)).id = factoryId('former-bot');
  old.id='former-bot';
  old.rivalPlan={goal:'old',deficit:12,since:0};
  state.startedAt=1;
  state.ended=true;
  state.minute=40;
  state.players[0]!.factory.credits=5000;
  let raw=JSON.stringify(state);
  let now=1000;
  const api=createSoloAccess({ getItem:()=>raw, setItem:(_,s)=>{raw=s;} },()=>now,1);
  const lobby=await api.send(next);
  expect(lobby.players.map(member=>member.id)).toEqual(newSoloCampaign().players.map(member=>member.id));
  expect(lobby.world!.archive).toHaveLength(1);
  expect(lobby.player.factory.credits).toBe(900);
  expect(api.specialization!.available(lobby)).toBe(true);
  await api.specialization!.change('battery');
  await expect(api.send(launch)).rejects.toThrow(/сетевой/);
  await api.send({type:'start'});
  now+=30;
  const current=await api.read();
  expect(current.player.role).toBe('battery');
  const saved:CampaignState=JSON.parse(raw);
  expect(saved.players.slice(1).some(member=>member.produced[member.role])).toBe(true);
  expect(saved.players.every(member=>member.rivalPlan?.goal!=='old')).toBe(true);
  expect(saved.warehouses.filter(w=>w.plot!==undefined)).toHaveLength(current.players.length);
  await expect(api.send({type:'start'})).rejects.toThrow(/запущен/);
});

it('invalidates the start vote on recruitment and closes all offers on the organizer’s ordinary launch',()=>{
  const state=createCampaign();
  const host=joinCampaign(state,'host','А','foundry','airframe');
  const guest=joinCampaign(state,'guest','Б','relay','battery');
  state.world!.season=2;
  const send=(actor:typeof host,cmd:CampaignCommand)=>applyGovernedCampaignCommand(state,actor,cmd,1000,applyCampaignCommand,CampaignError);
  send(guest,launch);
  const old=state.factionProposals![0]!;
  joinCampaign(state,'late','В','relay','controller');
  expect(old.status).toBe('failed');
  expect(old.finalSides?.find(side=>side.faction==='relay')?.tally.total).toBe(1);
  expect(()=>send(host,vote(old.id))).toThrow(/изменился/);
  send(guest,launch);
  send(guest,offer(host.id));
  const pending=state.factionProposals!.at(-1)!;
  send(host,{type:'start'});
  expect(state.world!.swaps).toBeUndefined();
  expect(state.factionProposals!.some(entry=>entry.status==='pending')).toBe(false);
  expect(()=>send(host,vote(pending.id))).toThrow();
  expect(()=>send(host,{type:'start'})).toThrow();
  expect(state.startedAt).toBe(1000);
});
