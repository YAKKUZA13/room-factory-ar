import { describe, expect, it } from 'vitest';
import { TRANSPORT, type TransportId } from '../../src/campaign/content';
import { applyCampaignCommand, campaignView, createCampaign, joinCampaign, warehouse, CampaignError } from '../../src/campaign/engine';
import { applyGovernedCampaignCommand } from '../../src/campaign/governance';
import { fleetCard, fleetReceipt } from '../../src/campaign/fleet-ui';
import { vehicleStatus, vehicleLabel } from '../../src/campaign/vehicle-labels';
import { factoryId, hubId, type CampaignCommand, type Drone } from '../../src/campaign/model';
import { transportMode } from '../../src/campaign/transport';
import { fleetLibrary, vehicleIcon, vehiclePaths } from '../../src/render/transport-art';

const keys = Object.keys(TRANSPORT) as TransportId[];

describe('fleet plates', () => {
  it('covers the entire catalog with distinct vector geometry and marker paths', () => {
    const library = fleetLibrary();
    const drawings = [...library.matchAll(/<symbol [^>]+>(.*?)<\/symbol>/gs)].map(m => m[1]);
    expect(keys).toHaveLength(11);
    expect(new Set(drawings).size).toBe(keys.length);
    expect(new Set(Object.values(vehiclePaths)).size).toBe(keys.length);
    expect(library).not.toMatch(/NaN|Infinity|<canvas/);
    for(const id of keys) {
      expect(library).toContain('id="fleet-art-'+id+'"');
      expect(vehicleIcon(id)).toContain('data-silhouette="'+id+'"');
    }
  });

  it('keeps a legacy unit ID intact while identifying Cargo-01 as unit 01 of model Cargo-02', () => {
    const state = createCampaign(false);
    const player = joinCampaign(state,'local','Завод','foundry','airframe');
    const view = campaignView(state,player,1000);
    const unit: Drone = JSON.parse(JSON.stringify(view.drones[0]));
    expect(unit.vehicle).toBeUndefined();
    expect(vehicleLabel(unit)).toBe('Cargo-02 №01');
    expect(fleetCard(view,unit)).toContain('Борт №01');
    expect(unit.id).toBe('Cargo-01');
  });

  it.each(keys)('%s shows actual load, free space and maintenance without offering a trip', vehicle => {
    const state = createCampaign();
    const player = joinCampaign(state,'me','Мой завод','foundry','airframe');
    state.startedAt = 100;
    const view = campaignView(state,player,1000);
    const unit = { ...view.drones[0]!,vehicle };
    const [name,capacity,,range] = TRANSPORT[vehicle];
    const idle = fleetCard(view,unit);
    for(const item of [name,range+' сект.','Без груза','Назначить рейс','Свободно · '+capacity,'href="#fleet-art-'+vehicle+'"'])
      expect(idle).toContain(item);
    const loaded = fleetCard(view,{ ...unit,phase:'outbound',cargo:{ ore:3 } });
    expect(loaded).toContain('Руда × 3');
    expect(loaded).toContain('Свободно · '+(capacity-3));
    const service = fleetCard(view,{ ...unit,phase:'maintenance',until:9 });
    expect(service).toContain('На обслуживании · 9 мин');
    expect(service).not.toContain('Назначить рейс');
    const mode = ['service','crawler','tanker'].includes(vehicle) ? 'ground' : vehicle === 'train' ? 'rail' : 'air';
    expect(transportMode(unit)).toBe(mode);
    expect(vehicleStatus({...unit,phase:'pickup'})).toContain({ground:'Едет',rail:'Следует',air:'Летит'}[mode]);
  });

  it('links the exact idle unit only after three votes and preserves that link across reloads', () => {
    const state = createCampaign();
    for(let i=0;i<4;i++) joinCampaign(state,'p'+i,'Завод '+i,'foundry','airframe');
    joinCampaign(state,'other','Соперник','relay','controller');
    const apply = (index:number, cmd:CampaignCommand) => applyGovernedCampaignCommand(state,state.players[index]!,cmd,1000,applyCampaignCommand,CampaignError);
    apply(0,{type:'start'});
    const home = factoryId('p0');
    warehouse(state,home).stock.drone=1;
    apply(0,{type:'commission',source:'factory'});
    const proposal = state.factionProposals!.at(-1)!.id;
    const vote = {type:'vote', proposal, approve:true} as const;
    apply(1,vote);
    const read = () => campaignView(state,state.players[0]!,1000);
    expect(fleetReceipt(read())).toContain('на голосовании');
    expect(warehouse(state,home).stock.drone).toBe(1);
    apply(2,vote);
    const unit = state.drones.at(-1)!;
    expect(unit).toMatchObject({vehicle:'cargo',home,phase:'idle',route:null,cargo:{}});
    expect(unit.flight).toBeUndefined();
    expect(warehouse(state,home).stock.drone ?? 0).toBe(0);
    state.drones.push({...unit,id:'Cargo-02 №9999',home:hubId('foundry')});
    apply(2,vote);
    expect(fleetReceipt(JSON.parse(JSON.stringify(read())))).toContain('data-id="'+unit.id+'"');
    expect(campaignView(state,state.players[4]!,1000).factionProposals).toEqual([]);
  });
});
