import { applyCampaignCommand, CampaignError } from './engine';
import { starterAssembly } from './factory';
import { factoryId, type CampaignCommand, type CampaignState, type Player, type Warehouse } from './model';

export function runSoloCommand(state: CampaignState, player: Player, command: CampaignCommand): boolean {
  try {
    applyCampaignCommand(state, player, command, state.startedAt! + state.minute * 60_000);
    return true;
  } catch (error) {
    if (error instanceof CampaignError) return false;
    throw error;
  }
}

export function factoryStore(state: CampaignState, player: Player): Warehouse {
  return state.warehouses.find(store => store.id === factoryId(player.id))!;
}

export function resumeSoloFactory(state: CampaignState, player: Player): void {
  player.lastActiveMinute = state.minute;
  if (player.starterBlueprint !== 'incomplete') return;
  const command = starterAssembly(player.role);
  let station = player.factory.buildings.find(building => building.recipe === player.role);
  if (!station && runSoloCommand(state, player, { type: 'edit', revision: player.revision, command })) {
    station = player.factory.buildings.find(building => building.recipe === player.role);
  }
  if (station && !player.ports.includes(station.id)) {
    runSoloCommand(state, player, { type: 'port', building: station.id, enabled: true });
  }
}
