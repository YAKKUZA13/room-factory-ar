// Isolate control and income over one season. No player trades, construction,
// logistics or spending. These are stress inputs, not a forecast of play.
import assert from 'node:assert/strict';
import { createServer } from 'vite';

const app = await createServer({ configFile:false, server:{ middlewareMode:true, watch:null, ws:false }, logLevel:'error' });
try {
  const load = name => app.ssrLoadModule('/src/campaign/'+name+'.ts');
  const {createCampaign} = await load('engine');
  const {resolveWorldCycle} = await load('world');
  const {updateFrontMinute} = await load('front');
  const {isCenter,seasonProgress,TERRITORY_INCOME} = await load('strategy');
  const {CYCLE_MINUTES} = await load('model');
  const cycles = 21*1440/CYCLE_MINUTES;
  const retention = [0,1,2,3].map(period=>{
    const state = createCampaign();
    const world = state.world;
    const goal = world.sectors.find(isCenter);
    goal.owner='foundry';
    goal.held=0;
    world.front = {marches:[],sectors:{}};
    let eligibleCycles = 0, first = null;
    for(let i=1;i<=cycles;i++){
      state.minute = i*CYCLE_MINUTES-1;
      if(period && i%period===0) world.front.sectors[goal.id]={units:{foundry:1,relay:1}};
      updateFrontMinute(state);
      state.minute++;
      resolveWorldCycle(state);
      assert.equal(goal.owner,'foundry');
      if(seasonProgress(state,'foundry').goals.find(g=>g.sector===goal).counted){
        eligibleCycles++;
        first ??= i;
      }
    }
    return {period,eligibleCycles,first};
  });
  const treasury = [0,1,4,8].map(extra=>{
    const state = createCampaign();
    const world = state.world;
    for (const s of world.sectors.filter(s=>!s.owner).slice(0,extra)) s.owner='foundry';
    const samples = [];
    for(let i=1;i<=cycles;i++){
      state.minute=i*CYCLE_MINUTES;
      resolveWorldCycle(state);
      const day=state.minute/1440;
      const {foundry,relay}=world.treasury;
      assert.equal(foundry-relay,i*extra*TERRITORY_INCOME);
      if([1,7,14,21].includes(day)) samples.push({day,foundry,relay,gap:foundry-relay});
    }
    return {extra,samples};
  });
  console.log(JSON.stringify({cycles,retention,treasury},null,2));
} finally { await app.close(); }
