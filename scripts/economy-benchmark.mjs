// Two cycles, physical starter lines and real ballots. No injected stock, balances or accelerated production.
import assert from 'node:assert/strict';
import { createServer } from 'vite';

// --baseline replays the pre-RF-11 shared-pool rule without modifying the engine.
const baseline = process.argv.includes('--baseline');
const app = await createServer({ configFile: false, server: { middlewareMode: true, watch: null, ws: false }, logLevel: 'error' });
try {
  const load = name => app.ssrLoadModule('/src/campaign/' + name + '.ts');
  const { createCampaign, joinCampaign, advanceCampaign, applyCampaignCommand, CampaignError, warehouse } = await load('engine');
  const { applyGovernedCampaignCommand } = await load('governance');
  const { factoryId, hubId, FACTIONS, CYCLE_MINUTES } = await load('model');
  const { starterAssembly } = await load('factory');
  const { municipalOffer } = await load('municipal');
  const { freightPlan } = await load('transport');
  const start = Date.UTC(2026, 11, 12);
  const duration = CYCLE_MINUTES * 2;

  function run(size, market) {
    const state = createCampaign();
    const rows = new Map();
    const roles = market ? ['airframe','airframe','controller','airframe','battery'] : ['battery','controller','airframe'];
    const now = () => start + state.minute * 1000;
    const act = (player, cmd) => applyGovernedCampaignCommand(state, player, cmd, now(), applyCampaignCommand, CampaignError);
    const store = p => warehouse(state, factoryId(p.id));
    const allies = p => state.players.filter(a => a.faction === p.faction && a !== p);
    const trade = (p, side, good, price, quantity) => act(p, { type:'world', command:{ action:'order', side, good, price, quantity } });
    function join(i) {
      for (const [side, faction] of FACTIONS.entries()) {
        const id = faction + '-' + i;
        const p = joinCampaign(state, id, id, faction, roles[(i + side) % roles.length]);
        const opening = p.factory.credits;
        act(p, { type:'edit', revision:p.revision, command:starterAssembly(p.role) });
        act(p, { type:'port', building:p.factory.buildings.at(-1).id, enabled:true });
        rows.set(id, { id, role:p.role, joined:state.minute, visit:market && i % 2 ? 30 : 6,
          opening, setup:opening - p.factory.credits, payments:[], wait:{}, peakLocked:0, lockedMinutes:0, readyMinutes:0 });
      }
    }
    const late = market && size > 1;
    for (let i=0; i<size - Number(late); i++) join(i);
    act(state.players[0], { type:'start' });
    const paid = new Set();
    for (let t=0; t<=duration; t++) {
      advanceCampaign(state, start + t * 1000, 1000);
      if (late && t === 180) join(size - 1);
      for (const c of state.contracts) if (c.municipal && c.accepted && !paid.has(c.id)) {
        paid.add(c.id);
        rows.get(c.supplier).payments.push({ t, source:'municipal', income:c.accepted*c.price });
      }
      if (t === duration) break;
      // One funded central bid per cycle and buyer. Ask only against an existing ally bid.
      if (market && t % CYCLE_MINUTES === 30) for (let index=0; index<state.players.length; index++) {
        const p = state.players[index];
        const target = allies(p).find(a => a.role !== p.role) ?? allies(p)[0];
        if (target) trade(p, 'bid', target.role, target.role === 'battery' ? 34 : 20, 1);
      }
      for (let index=0; index<state.players.length; index++) {
        const p = state.players[index];
        const r = rows.get(p.id);
        const visit = (t-r.joined) % r.visit === 0;
        if (visit && market) {
          const bid = state.world.orders.find(o => o.faction === p.faction && o.member !== p.id && o.good === p.role && o.side === 'bid');
          if (bid && store(p).stock[p.role]) {
            const before = p.factory.credits;
            trade(p, 'ask', p.role, bid.price, 1);
            assert.equal(p.factory.credits-before, bid.price);
            r.payments.push({ t, source:'market', income:bid.price });
          }
        }
        const offer = municipalOffer(state, p);
        const { good, quantity, cycle, season } = offer;
        const status = baseline && offer.introductory && !offer.claimed ? 'budget' : offer.status;
        if (status === 'ready') r.readyMinutes++;
        let reason = status;
        if (offer.order) reason = offer.order.accepted ? 'cycleLimit' : 'transit';
        if (status === 'ready' && !visit) reason = 'away';
        if (status === 'ready' && visit) {
          const from = store(p), to = warehouse(state, hubId(p.faction));
          const cargo = { [good]:quantity };
          const fleet = state.drones.filter(d => d.faction === p.faction && d.phase === 'idle' && !d.route);
          const vehicle = fleet.find(d => !freightPlan(state,d,from,to,cargo,p.id,undefined,null,offer).reason);
          reason = fleet.length ? 'routeOrDeadline' : 'fleet';
          if (vehicle) {
            act(p, { type:'world', command:{ action:'municipal-order', season, cycle } });
            const contract = state.contracts.at(-1).id;
            act(p, { type:'route', from:from.id, to:to.id, cargo, drone:vehicle.id, contract, repeat:false, batteryBelow:null });
            const ballot = state.factionProposals.at(-1);
            for (const a of allies(p)) {
              if (state.factionProposals.at(-1).status !== 'pending') break;
              act(a, { type:'vote', proposal:ballot.id, approve:true });
            }
            assert.equal(state.factionProposals.at(-1).status,'executed');
            reason = 'transit';
          }
        }
        r.wait[reason] = (r.wait[reason] ?? 0) + 1;
        const locked = state.world.orders.filter(o => o.member === p.id && o.side === 'bid').reduce((n,o) => n + o.price*o.amount, 0);
        r.peakLocked = Math.max(locked, r.peakLocked);
        r.lockedMinutes += locked;
        r.locked = locked;
      }
    }
    const players = state.players.map(p => {
      const row = rows.get(p.id);
      const receipts = row.payments.reduce((n,x) => n+x.income,0);
      const net = p.factory.credits + row.locked - row.opening;
      const freight = state.contracts.filter(c => c.supplier === p.id).reduce((n,c) => n+c.municipal.freightSpent,0);
      const delays = row.payments.map(x => x.t-row.joined);
      const waitPct = Object.fromEntries(Object.entries(row.wait).map(([k,v]) => [k, +(v*100/(duration-row.joined)).toFixed(2)]));
      return { ...row, waitPct, first:delays[0] ?? null, second:delays[1] ?? null, produced:p.produced[p.role] ?? 0,
        stock:store(p).stock, receipts, freight, net, cash:p.factory.credits };
    });
    const count = key => players.filter(p => p[key] !== null).length;
    return { size, market, duration, first:count('first'), second:count('second'), players };
  }
  for (const size of [1,4,12,24]) for (const market of [false,true]) console.log(JSON.stringify(run(size,market)));
} finally {
  await app.close();
}
