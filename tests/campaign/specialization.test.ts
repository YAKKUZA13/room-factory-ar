import { describe, expect, it } from 'vitest';
import { advanceCampaign, applyCampaignCommand, createCampaign, joinCampaign, warehouse } from '../../src/campaign/engine';
import { equipmentPurchasePrice, starterAssembly, starterObjective } from '../../src/campaign/factory';
import { factoryId, ROLES, type CampaignCommand, type CampaignState, type Player } from '../../src/campaign/model';
import { campaignLobby, suggestedRoles } from '../../src/campaign/lobby';
import { createSoloAccess } from '../../src/campaign/solo';
import { EQUIPMENT } from '../../src/campaign/content';

const start = Date.UTC(2026, 11, 12);

describe('campaign starter specialization', () => {
  it('requires players of all three roles to build the final station and enable its export', () => {
    const state = createCampaign();
    const team = ROLES.map(role => joinCampaign(state, role, role, 'foundry', role));
    joinCampaign(state, 'rival', 'Соперник', 'relay', 'battery', 'complete');
    const act = (player: Player, command: CampaignCommand) => applyCampaignCommand(state, player, command, start + state.minute * 1000);
    const advance = (minute: number) => advanceCampaign(state, start + minute * 1000, 1000);
    act(team[0]!, { type: 'start' });
    advance(45);
    for (const player of team) {
      const { role, factory } = player;
      const placement = starterAssembly(role);
      expect(factory.starterInventory.processor).toBe(1);
      expect(factory.buildings.some(building => building.recipe === role)).toBe(false);
      expect(player.produced[role]).toBeUndefined();
      expect(starterObjective(player)?.cell).toMatchObject({ x: placement.x, z: placement.z, level: placement.level });
      const credits = factory.credits;
      act(player, { type: 'edit', revision: player.revision, command: placement });
      expect(player.factory.credits).toBe(credits);
      expect(starterObjective(player)?.detail).toContain('включите отгрузку');
    }
    advance(65);
    for (const player of team) {
      expect(player.produced[player.role]).toBeUndefined();
      act(player, { type: 'port', building: player.factory.buildings.at(-1)!.id, enabled: true });
    }
    advance(120);
    for (const player of team) {
      expect(warehouse(state, factoryId(player.id)).stock[player.role]).toBeGreaterThan(0);
      expect(starterObjective(player)).toMatchObject({ complete: true });
    }
  });

  it('keeps the complete starter for tutorial, NPC and old simulation scenarios', () => {
    const full = createCampaign();
    const simulated = joinCampaign(full, 'simulated', 'Симуляция', 'relay', 'controller', 'complete');
    const legacy = createCampaign(false);
    const original = joinCampaign(legacy, 'legacy', 'Первый завод', 'foundry', 'airframe');
    for (const player of [simulated, original]) {
      const station = player.factory.buildings.find(building => building.recipe === player.role)!;
      expect(station).toBeDefined();
      expect(player.ports).toContain(station.id);
      expect(starterObjective(player)).toBeUndefined();
    }
  });

  it('charges only role-relevant new equipment at the specialization price', () => {
    const state = createCampaign();
    const mechanic = joinCampaign(state, 'mechanic', 'Цех', 'foundry', 'airframe');
    const buyer = joinCampaign(state, 'electric', 'Лаборатория', 'relay', 'controller');
    for (const player of [mechanic, buyer]) {
      const credits = player.factory.credits;
      applyCampaignCommand(state, player, { type: 'edit', revision: 0,
        command: { type: 'place', buildingType: 'processor', recipe: 'plate', rotation: 0, x: 2, z: 2, level: 4 } }, start);
      const building = player.factory.buildings.at(-1)!.id;
      applyCampaignCommand(state, player, { type: 'world', command: { action: 'factory', building, equipment: 'furnace', speed: 1 } }, start);
      expect(player.factory.credits).toBe(credits - equipmentPurchasePrice(player.role, 'furnace'));
    }
    expect(equipmentPurchasePrice('airframe', 'furnace')).toBe(60);
    expect(equipmentPurchasePrice('controller', 'furnace')).toBe(EQUIPMENT.furnace.cost);
    expect(equipmentPurchasePrice('battery', 'reactor')).toBe(68);
    expect(equipmentPurchasePrice('controller', 'testbench')).toBe(64);
  });
});

describe('recruitment and commissioning', () => {
  it('counts roles and open plots, permits late recruits, rejects a full side and closes at season end', () => {
    const state = createCampaign();
    expect(campaignLobby(state).teams.foundry).toMatchObject({ members: 0, free: 24 });
    expect(suggestedRoles(campaignLobby(state).teams.relay.roles)).toEqual([]);
    const host = joinCampaign(state, 'host', 'Хост', 'relay', 'airframe');
    expect(suggestedRoles(campaignLobby(state).teams.relay.roles)).toEqual(['battery', 'controller']);
    expect(() => applyCampaignCommand(state, host, { type: 'start' }, start)).toThrow('каждой фракции');
    const other = joinCampaign(state, 'second', 'Второй', 'foundry', 'controller');
    expect(() => applyCampaignCommand(state, other, { type: 'start' }, start)).toThrow('организатору');
    applyCampaignCommand(state, host, { type: 'start' }, start);
    advanceCampaign(state, start + 5000, 1000);
    expect(campaignLobby(state).started).toBe(true);
    for (let i = 1; i < 24; i++) joinCampaign(state, 'u' + i, 'Завод ' + i, 'relay', 'controller');
    expect(campaignLobby(state).teams.relay).toMatchObject({ members: 24, free: 0 });
    expect(() => joinCampaign(state, 'extra', 'Лишний', 'relay', 'battery')).toThrow('заняты');
    for (const sector of state.world!.sectors) if (sector.owner === 'foundry') sector.owner = 'relay';
    expect(campaignLobby(state).teams.foundry.free).toBe(0);
    expect(() => joinCampaign(state, 'extra', 'Лишний', 'foundry', 'battery')).toThrow('участков');
    state.ended = true;
    expect(campaignLobby(state).ended).toBe(true);
    expect(campaignLobby(createCampaign(false)).teams.relay.free).toBe(4);
  });

  it('recognizes a working assembly one tile beyond the recommended station', () => {
    const state = createCampaign();
    const player = joinCampaign(state, 'p', 'Монтаж', 'relay', 'controller');
    joinCampaign(state, 'second', 'Второй', 'foundry', 'controller');
    const act = (command: CampaignCommand) => applyCampaignCommand(state, player, command, start);
    act({ type: 'start' });
    act({ type: 'edit', revision: 0, command: { type: 'place', buildingType: 'conveyor', x: 6, z: 3, level: 1, rotation: 0 } });
    act({ type: 'edit', revision: 1, command: { ...starterAssembly('controller'), z: 4 } });
    const station = player.factory.buildings.at(-1)!;
    expect(starterObjective(player)).toMatchObject({ station: station.id, cell: { x: 6, z: 4, level: 1 } });
    act({ type: 'port', building: station.id, enabled: true });
    advanceCampaign(state, start + 60000, 1000);
    expect(warehouse(state, factoryId(player.id)).stock.controller).toBeGreaterThan(0);
    expect(starterObjective(player)?.complete).toBe(true);
    delete player.starterBlueprint;
    expect(starterObjective(player)).toBeUndefined();
  });

  it.each(ROLES)('keeps solo %s unfinished through reload while AI factories run', async role => {
    let save: string | null = null;
    let now = start;
    const open = () => createSoloAccess({ getItem: () => save, setItem: (_, data) => { save = data; } }, () => now, 1000);
    const campaign = open();
    await campaign.read();
    await campaign.specialization!.change(role);
    await campaign.send({ type: 'start' });
    now += 30000;
    const view = await open().read();
    expect(view.player.ports).toEqual([]);
    expect(view.player.produced).toEqual({});
    const placed = await campaign.send({ type: 'edit', revision: view.player.revision, command: starterAssembly(role) });
    now += 15000;
    expect((await campaign.read()).player.produced).toEqual({});
    await campaign.send({ type: 'port', building: placed.player.factory.buildings.at(-1)!.id, enabled: true });
    now += 45000;
    expect((await open().read()).player.produced[role]).toBeGreaterThan(0);
    // Suppliers may already have reserved or sold their stock.
    const state = JSON.parse(save!) as CampaignState;
    const supplier = state.players.find(member => member.role === role && member.id.startsWith('solo-supplier-'))!;
    expect(supplier.produced[role]).toBeGreaterThan(0);
  });
});
