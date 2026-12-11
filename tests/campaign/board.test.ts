import { describe, expect, it } from 'vitest';
import { boardReadMarker, factionBoardTasks, unreadBoardEvents } from '../../src/campaign/board';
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
