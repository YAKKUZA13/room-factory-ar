import { factoryPolicy } from '../../src/campaign/world-model';
import { factoryIssues, returnPoint, returnRows } from '../../src/campaign/return-summary';
import { describe, expect, it } from 'vitest';
import { storageKey, boardReadMarker, factionBoardTasks, unreadBoardEvents } from '../../src/campaign/board';
import { neighbors } from '../../src/campaign/content';
import { campaignView, createCampaign, joinCampaign, warehouse } from '../../src/campaign/engine';
import { factoryId, operationWarehouse, type Contract } from '../../src/campaign/model';

function fixture() {
  const state = createCampaign();
  const player = joinCampaign(state, 'board-owner', 'Механик', 'foundry', 'airframe');
  state.startedAt = 100;
  state.minute = 20;
  return { player, state, view: () => campaignView(state, player, 60_000) };
}

describe('faction board', () => {
  it('combines open business with the position and accessible drone stock of a contested sector', () => {
    const { state, player, view } = fixture();
    const world = state.world!;
    const source = warehouse(state, factoryId(player.id));
    const home = world.sectors[source.sector]!;
    const target = world.sectors.find(sector => sector.owner === null && neighbors(sector, home) === 1)!;
    world.operations.push({ faction: player.faction, sector: target.id, strength: 0 });
    world.front = { sectors: { [target.id]: { units: { foundry: 2, relay: 1 } } },
      marches: [{ from: home.id, sector: target.id, faction: player.faction, quantity: 3, departed: 20, arrives: 40 }] };
    state.warehouses.push({
      id: operationWarehouse(player.faction, target.id), sector: target.id, label: 'Плацдарм', faction: player.faction,
      capacity: 20, stock: { drone: 6 },
    });
    const contract: Contract = { id: 'К-1', buyer: player.id, faction: player.faction, good: 'steel', deadline: 120, price: 8, quantity: 3, accepted: 0 };
    state.contracts.push(contract, { ...contract, id: 'К-2', deadline: state.minute }, { ...contract, id: 'К-3', accepted: 3 });
    source.stock.drone = 4;
    source.reservations = { 'К-1': { steel: 3 }, shipment: { drone: 2 } };
    world.orders.push(
      { id: 'Б-1', member: player.id, faction: 'foundry', good: 'sensor', side: 'bid', amount: 5, price: 8 },
      { id: 'Б-2', member: player.id, faction: 'foundry', good: 'sensor', side: 'bid', amount: 3, price: 10 },
      { id: 'Б-3', member: player.id, faction: 'foundry', good: 'sensor', side: 'ask', amount: 2, price: 12 },
      { id: 'Б-4', member: 'opponent', faction: 'relay', good: 'sensor', side: 'bid', amount: 40, price: 90 },
    );
    const tasks = factionBoardTasks(view());
    expect(tasks.contracts.map(entry => entry.contract.id)).toEqual(['К-1']);
    expect(tasks.contracts[0]?.status).toBe('Зарезервировано 3 ед. · ждёт рейса');
    expect(tasks.bids).toEqual([{ good: 'sensor', amount: 8, lowest: 8, highest: 10 }]);
    expect(tasks.operations).toMatchObject([{ sector: { id: target.id }, status: 'Сектор оспаривается',
      alliedUnits: 2, rivalUnits: 1, incoming: 3, available: 4 }]);
  });

  it('keeps new events in the same game minute unread, including repeated messages', () => {
    const { state, view } = fixture();
    const visible = { minute: 20, faction: 'foundry', message: 'Груз принят' } as const;
    state.events.push({ minute: 19, faction: null, message: 'Кампания идёт' }, visible);
    const marker = boardReadMarker(view());
    state.events.push(visible, { minute: 20, faction: 'relay', message: 'Прибыла тайная поставка' },
      { minute: 20, faction: null, message: 'Открыт новый сектор' });
    expect(unreadBoardEvents(view(), marker)).toEqual([visible, { minute: 20, faction: null, message: 'Открыт новый сектор' }]);
  });
});

describe('return summary',()=>{
  it('scopes read positions by season, profile, faction and campaign mode',()=>{
    const {view}=fixture();
    const snapshot=view();
    const keys=new Set([storageKey(snapshot,'solo'),storageKey(snapshot,'multiplayer')]);
    snapshot.player.id='another';
    keys.add(storageKey(snapshot,'multiplayer'));
    snapshot.player.faction='relay';
    keys.add(storageKey(snapshot,'multiplayer'));
    snapshot.world!.season++;
    keys.add(storageKey(snapshot,'multiplayer'));
    expect(keys.size).toBe(5);
  });

  it('distinguishes pause, grid loss, raw material and capacity, without counting reserves twice',()=>{
    const {player,state,view}=fixture();
    const factory=warehouse(state,factoryId(player.id));
    const baseline=returnPoint(view());
    expect(returnRows(view(),baseline)).toEqual([]);
    player.factory.isPaused=true;
    expect(factoryIssues(view())[0]?.label).toContain('паузе');
    player.factory.isPaused=false;
    factoryPolicy(player).status={supply:1,demand:2,brownout:true,cooling:0};
    expect(factoryIssues(view())[0]?.label).toContain('мощности');
    factoryPolicy(player).status!.brownout=false;
    factory.stock={steel:factory.capacity-4};
    factory.reservations={booked:{steel:4}};
    const rows=returnRows(view(),baseline);
    expect(rows[0]?.label).toContain('Склад заполнен');
    expect(rows[0]?.label).toContain(factory.capacity+'/'+factory.capacity);
    expect(rows.find(row=>row.href==='#production/stock')?.label).toContain('В резерве 4');
    const read=boardReadMarker(view());
    expect(unreadBoardEvents(view(),read)).toEqual([]);
    state.minute+=360;
    expect(returnRows(view(),read.point!)).toEqual([]);
    state.events.push({minute:state.minute,faction:'foundry',message:'Событие'});
    const newer=boardReadMarker(view());
    state.minute--;
    expect(unreadBoardEvents(view(),newer)).toHaveLength(0);
  });

  it('does not present a previously read ballot again until it becomes urgent',()=>{
    const {state,view}=fixture();
    state.factionProposals=[{id:'ballot',author:'ally',faction:'foundry',status:'pending',votes:[],createdMinute:5,expiresMinute:365,
      season:1,command:{type:'world',command:{action:'funding',quantity:45}}}];
    const seen=returnPoint(view());
    state.minute=304;
    expect(returnRows(view(),seen)).toHaveLength(0);
    state.minute=305;
    expect(returnRows(view(),seen)[0]).toMatchObject({urgent:true,href:'#votes/ballot'});
    expect(returnRows(view(),returnPoint(view()))).toHaveLength(0);
  });
});
