import { describe, expect, it } from 'vitest';
import { advanceDrone, applyCampaignCommand, campaignView, createCampaign, joinCampaign, warehouse } from '../../src/campaign/engine';
import { flightEndpoints } from '../../src/campaign/flight';
import { journey, renderMinute, trackingLinks } from '../../src/campaign/journey';
import { factoryId } from '../../src/campaign/model';
import { markerSlot } from '../../src/campaign/map-vehicles';

function fixture() {
  const state = createCampaign();
  const pilot = joinCampaign(state,'test','Тест','foundry','airframe');
  state.startedAt = 1000;
  const drone = state.drones[0]!;
  const from = warehouse(state,factoryId(pilot.id));
  const hub = warehouse(state,drone.home);
  from.stock.airframe = 10;
  applyCampaignCommand(state,pilot,{type:'world',command:{action:'municipal-order',season:1,cycle:0}},1000);
  const contract = state.contracts[0]!.id;
  applyCampaignCommand(state,pilot,{type:'route',drone:drone.id,from:from.id,to:hub.id,cargo:{airframe:4},
    contract,repeat:false,batteryBelow:null},1000);
  const step = (minute:number) => {
    state.minute = minute;
    advanceDrone(state,drone);
  };
  const view = () => campaignView(state,pilot,1000);
  return {state,drone,from,hub,contract,step,view,pilot};
}

describe('confirmed map progress',()=>{
  it('limits interpolation to one tick, freezes paused or reduced motion views',()=>{
    const clock = {minute:4,minuteMs:1000,startedAt:1000,ended:false};
    expect(renderMinute(clock,5500,false)).toBe(4.5);
    expect(renderMinute(clock,99000,false)).toBe(5);
    expect(renderMinute(clock,900,false)).toBe(4);
    expect(renderMinute(clock,5500,true)).toBe(4);
    expect(renderMinute({...clock,ended:true},5500,false)).toBe(4);
  });

  it('never promotes an empty approach by clock alone and switches legs on the pickup tick',()=>{
    const {view,drone,from,hub,step} = fixture();
    const pickup = drone.pickupAt!;
    expect(flightEndpoints(drone,pickup+1)).toMatchObject({from:hub.id,to:from.id,progress:1});
    expect(journey(view(),drone)).toMatchObject({amount:0,reserved:'Силовая рама × 4'});
    step(pickup);
    expect(flightEndpoints(drone,pickup)).toMatchObject({from:from.id,to:hub.id,progress:0});
    expect(journey(view(),drone)).toMatchObject({amount:4,loading:true,reserved:''});
  });

  it('keeps a blocked load at its destination, then tracks the receipt until service finishes',()=>{
    const {view,drone,hub,step,contract} = fixture();
    step(drone.pickupAt!);
    const stock = hub.stock;
    hub.stock = {ore:hub.capacity};
    step(drone.until);
    expect(flightEndpoints(drone,drone.until+15)).toMatchObject({from:hub.id,to:hub.id,progress:1});
    expect(journey(view(),drone)).toMatchObject({waiting:true,amount:4,accepted:''});
    hub.stock = stock;
    step(drone.until+1);
    expect(drone.route).toBeNull();
    expect(journey(view(),drone)).toMatchObject({amount:0,unloading:true,receipt:{contract,warehouse:hub.id,cargo:{airframe:4}}});
    expect(trackingLinks(view(),contract)).toContain(encodeURIComponent(drone.id));
    step(drone.until);
    expect(trackingLinks(view(),contract)).toContain('Отследить');
    step(drone.until);
    expect(trackingLinks(view(),contract)).toBe('');
  });

  it('distinguishes an unpaid recall from delivery, clearing the receipt on a new flight',()=>{
    const {state,pilot,view,drone,step,contract,from} = fixture();
    step(drone.pickupAt!);
    step(state.minute+2);
    applyCampaignCommand(state,pilot,{type:'world',command:{action:'recall',vehicle:drone.id}},1000);
    expect(journey(view(),drone)).toMatchObject({status:'Возвращается к отправителю',loading:false,accepted:''});
    step(drone.until);
    expect(drone.lastUnload).toMatchObject({contract,returning:true,warehouse:from.id});
    expect(state.contracts[0]!.accepted).toBe(0);
    step(drone.until);
    step(drone.until);
    applyCampaignCommand(state,pilot,{type:'route',drone:drone.id,from:from.id,to:drone.home,cargo:{airframe:4},
      contract,repeat:false,batteryBelow:null},1000);
    expect(drone.lastUnload).toBeUndefined();
  });

  it('separates a fleet sharing one location at both scales',()=>{
    for (const large of [true,false]) {
      const occupied: {x:number;y:number}[] = [];
      for(let i=0;i<24;i++) markerSlot({x:0,y:0},occupied,large);
      expect(new Set(occupied.map(p => p.x+'/'+p.y)).size).toBe(24);
    }
  });
});
