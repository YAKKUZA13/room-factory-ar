import { describe, expect, it } from 'vitest';
import { advanceCampaign, applyCampaignCommand, createCampaign, joinCampaign, warehouse } from '../../src/campaign/engine';
import { equipmentPurchasePrice, starterAssembly, starterObjective } from '../../src/campaign/factory';
import { factoryId, ROLES, type CampaignCommand, type Player } from '../../src/campaign/model';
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
