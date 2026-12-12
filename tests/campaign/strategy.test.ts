import { describe, expect, it } from 'vitest';
import { PROJECTS, RESEARCH, STARTING_RESEARCH, type ProjectId } from '../../src/campaign/content';
import { advanceCampaign, applyCampaignCommand, campaignView, createCampaign, joinCampaign, warehouse } from '../../src/campaign/engine';
import { CYCLE_MINUTES, factoryId } from '../../src/campaign/model';
import { projectArt } from '../../src/campaign/project-art';
import { hasProject, projectSupply, projectWarehouse } from '../../src/campaign/projects';
import { researchPath } from '../../src/campaign/research-ui';
import { claimCycle, isCenter, isGoal, seasonProgress, seasonWinner } from '../../src/campaign/strategy';
import { seasonPanel } from '../../src/campaign/strategy-ui';
import { resolveWorldCycle } from '../../src/campaign/world';

function setup() {
  const state = createCampaign();
  const pilot = joinCampaign(state,'me','Участник','foundry','airframe');
  const other = joinCampaign(state,'rival','Соперник','relay','controller');
  const world = state.world!;
  applyCampaignCommand(state,pilot,{type:'start'},0);
  const goals = world.sectors.filter(isGoal);
  const view = ()=>campaignView(state,pilot,1);
  const set = (n:number, lift:boolean)=>{
    for (const [i,s] of goals.entries()) {
      s.owner = i<n ? 'foundry' : null;
      s.held = i<n ? 2 : 0;
    }
    world.projects.foundry.elevator = lift ? [0,1,2,3] : [];
  };
  return {state, world, pilot, other, goals, view, set};
}

describe('season strategy',()=>{
  it.each([[0,false,false],[2,true,false],[3,false,false],[0,true,false],[3,true,true]] as const)(
    'matches a private snapshot and the cycle result with %i goals and elevator=%s',(n,lift,win)=>{
      const {state,goals,view,set} = setup();
      expect(goals).toHaveLength(5);
      set(n,lift);
      expect(seasonProgress(view(),'foundry')).toMatchObject({held:n,eligible:win});
      expect(seasonPanel(view())).toContain(n+'/3');
      state.minute=CYCLE_MINUTES;
      resolveWorldCycle(state);
      expect(state.winner).toBe(win ? 'foundry' : null);
      expect(state.ended).toBe(win);
    });

  it('counts the center once but also allows three other sites, and resolves a draw on expiry',()=>{
    const {state,world,goals,view,set} = setup();
    set(3,true);
    const center = goals.find(isCenter)!;
    expect(center.material).toBe('lithium');
    center.owner=null;
    for (const s of goals.filter(g=>!isCenter(g)).slice(0,3)) Object.assign(s,{owner:'foundry',held:2});
    expect(seasonWinner(state)).toBe('foundry');
    set(2,true);
    state.minute=world.duration-1;
    advanceCampaign(state,world.duration,1);
    expect(state.ended).toBe(true);
    expect(state.winner).toBeNull();
    expect(seasonPanel(view())).toContain('Ничья');
    expect(claimCycle(20)).toBe(720);
    expect(claimCycle(360)).toBe(720);
  });

  it('resets the streak immediately and requires two clean cycles even after a tie clears',()=>{
    const {state,world,goals,view,set} = setup();
    set(3,true);
    const target = goals[0]!;
    state.minute=358;
    world.front={sectors:{[target.id]:{units:{foundry:1}}},marches:[
      {faction:'relay',from:0,sector:target.id,departed:339,arrives:359,quantity:1},
    ]};
    advanceCampaign(state,359,1);
    expect(target.held).toBe(0);
    expect(seasonProgress(view(),'foundry').held).toBe(2);
    advanceCampaign(state,360,1);
    expect(target.held).toBe(0);
    expect(state.ended).toBe(false);
    state.minute=719;
    advanceCampaign(state,720,1);
    expect(target.held).toBe(1);
    state.minute=1079;
    advanceCampaign(state,1080,1);
    expect(state.winner).toBe('foundry');
    expect(seasonProgress(view(),'foundry').eligible).toBe(true);
  });

  it('compares both eligible sides on extended maps without a faction tie-break',()=>{
    const {state,world,goals,set} = setup();
    set(3,true);
    for(const s of goals.slice(3)) Object.assign(s,{owner:'relay',held:2});
    world.projects.relay.elevator=[0,1,2,3];
    world.sectors.push({...goals[3]!,id:world.sectors.length});
    expect(seasonWinner(state)).toBeNull();
    world.sectors.push({...goals[3]!,id:world.sectors.length});
    expect(seasonWinner(state)).toBe('relay');
  });

  it('transfers a working lift before scoring and hides research and project data of rivals',()=>{
    const {state,world,other,pilot,view,set} = setup();
    set(3,false);
    const site = world.sectors.find(s=>s.q===-3 && s.r===0)!;
    const adjacent = world.sectors.find(s=>s.q===-2 && s.r===0)!;
    adjacent.owner='relay';
    world.technologies.foundry.push('orbital-assembly');
    world.trials.push({technology:'rail',completion:999,faction:'foundry'});
    applyCampaignCommand(state,pilot,{type:'world',command:{action:'project-site',project:'elevator',sector:site.id}},0);
    const store = projectWarehouse(state,'foundry','elevator')!;
    store.projectModules=[0,1,2,3];
    store.stock.ore=9;
    const rival = campaignView(state,other,1);
    expect(rival.world!.projects.foundry).toEqual({});
    expect(rival.world!.projectSites?.foundry).toEqual({});
    expect(rival.world!.technologies.foundry).toEqual(STARTING_RESEARCH);
    expect(rival.world!.trials).toHaveLength(0);
    expect(rival.world!.treasury.foundry).toBe(0);
    expect(rival.warehouses.some(w=>w.id===store.id)).toBe(false);
    expect(seasonProgress(view(),'foundry').eligible).toBe(true);
    world.front={sectors:{[site.id]:{units:{relay:1},claim:{faction:'relay',since:0}}},marches:[]};
    state.minute=359;
    advanceCampaign(state,360,1);
    expect(store.faction).toBe('relay');
    expect(store.stock.ore).toBe(9);
    expect(seasonProgress(view(),'foundry')).toMatchObject({eligible:false,installed:0});
    expect(state.ended).toBe(false);
    expect(seasonProgress(state,'relay').installed).toBe(0);
  });

  it('does not count the same order as both incoming and missing',()=>{
    const {state,world,pilot,view} = setup();
    world.technologies.foundry.push('mobile-plants');
    const sector = world.sectors.find(s=>s.owner==='foundry')!;
    applyCampaignCommand(state,pilot,{type:'world',command:{action:'project-site',project:'mobile',sector:sector.id}},0);
    const store = projectWarehouse(state,'foundry','mobile')!;
    store.stock.steel = 3;
    const source = warehouse(state,factoryId(pilot.id));
    const d = state.drones[0]!;
    state.contracts.push({id:'job',project:'mobile',to:store.id,faction:'foundry',buyer:pilot.id,good:'steel',quantity:12,price:8,deadline:60,accepted:3});
    d.route={from:source.id,to:store.id,contract:'job',cargo:{steel:7},operator:pilot.id,repeat:false,batteryBelow:null};
    d.phase='pickup';
    source.reservations={[d.id]:{steel:7}};
    const check = () => projectSupply(view(),store,'steel',22);
    expect(check()).toMatchObject({available:3,reserved:7,loaded:0,ordered:9,missing:10});
    d.phase='outbound';
    d.cargo={steel:7};
    expect(check()).toMatchObject({reserved:0,loaded:7,missing:10});
    d.route.contract=null;
    expect(check().missing).toBe(3);
  });

  it.each(Object.keys(PROJECTS) as ProjectId[])('shows only installed layers on the %s site, even in reverse order', project=>{
    const {state,world,pilot,view} = setup();
    const [,tech,modules] = PROJECTS[project];
    world.technologies.foundry.push(tech);
    const sector = world.sectors.find(s=>s.owner==='foundry' && s.kind==='base')!;
    applyCampaignCommand(state,pilot,{type:'world',command:{action:'project-site',project,sector:sector.id}},0);
    const site = projectWarehouse(state,'foundry',project)!;
    for (let index=modules.length-1;index>=0;index--) {
      expect(hasProject(view(),'foundry',project)).toBe(false);
      site.stock={...modules[index]};
      applyCampaignCommand(state,pilot,{type:'world',command:{action:'project',project,module:index}},0);
      const art = projectArt(project,site.projectModules!);
      const layers = [...art.matchAll(/data-installed="(true|false)"/g)].map(match=>match[1]==='true');
      expect(layers).toEqual(modules.map((_,i)=>i>=index));
      expect(Object.values(site.stock).every(count=>count===0)).toBe(true);
    }
    expect(hasProject(view(),'foundry',project)).toBe(true);
  });

  it('lists every project prerequisite once and before its dependents',()=>{
    for (const [,id] of Object.values(PROJECTS)) {
      const path=researchPath(id);
      expect(path.at(-1)).toBe(id);
      expect(new Set(path).size).toBe(path.length);
      for(const [index,tech] of path.entries()) for(const p of RESEARCH[tech][1])
        expect(path.slice(0,index)).toContain(p);
    }
  });
});
