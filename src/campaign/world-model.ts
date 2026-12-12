import type { RosterCommand, SwapOffer } from './interseason';
import type { RecipeId } from '../core/types';
import type { CampaignState, Faction, Inventory, Player } from './model';
import type { ProjectSite } from './projects';
import type { Front } from './front';
import type { SeasonReport } from './contribution';
import { continent, FULL_DURATION, STARTING_RESEARCH, type EquipmentId, type Material, type ProjectId, type ResearchId, type Sector, type TransportId } from './content';

export interface MachineSetup { equipment: EquipmentId; speed: number; heat: number; wear: number }
export interface FactorySalvage {
  cargo: Inventory;
  equipment: Partial<Record<EquipmentId, number[]>>;
}
export interface FactoryPolicy {
  machinery: Record<string, MachineSetup>;
  imports: string[];
  charge: number;
  salvage?: FactorySalvage;
  interruptible?: string[];
  flow?: { minute: number; taken: Inventory; sent: number }[];
  receipts?: { minute: number; vehicle: string; cargo: Inventory }[];
  outputLog?: { minute: number; units: number }[];
  status?: { supply: number; demand: number; cooling: number; brownout: boolean; shed?: string[] };
}
export interface Operation { faction: Faction; sector: number; strength: number }
export interface Order { id: string; member: string; faction: Faction; side: 'ask' | 'bid'; good: Material; price: number; amount: number; market?: string }
export interface Trade { good: Material; price: number; amount: number; minute: number; faction?: Faction; market?: string }
export interface Loan { player: string; amount: number; due: number }
export interface Insurance { player: string; contract: string; payout: number }
interface SupplyOrder { good: Material; quantity: number; price: number; hours: number; factionFunds: boolean }

export interface World {
  season: number;
  duration: number;
  sectors: Sector[];
  operations: Operation[];
  front?: Front;
  regionalLines: { sector: number; faction: Faction; recipe: RecipeId; warehouse?: string }[];
  projects: Record<Faction, Partial<Record<ProjectId, number[]>>>;
  projectSites?: Record<Faction, Partial<Record<ProjectId, ProjectSite>>>;
  expandedStorage?: Partial<Record<Faction, true>>;
  technologies: Record<Faction, ResearchId[]>;
  trials: { faction: Faction; technology: ResearchId; completion: number }[];
  orders: Order[];
  trades: Trade[];
  treasury: Record<Faction, number>;
  loans: Loan[];
  policies: Insurance[];
  achievements: Record<string, string[]>;
  seasonAwards?: Record<string, string[]>;
  swaps?: SwapOffer[];
  report?: SeasonReport;
  archive: { season: number; winner: Faction | null; duration: number; report?: SeasonReport;
    profiles?: Record<string, { faction: Faction; awards: string[] }> }[];
}
export type WorldCommand =
  | { action: 'operation'; sector: number }
  | { action: 'fortify'; sector: number }
  | { action: 'deploy-units'; from: string; sector: number; quantity: number }
  | { action: 'recover-units'; to: string; sector: number; quantity: number }
  | { action: 'mine'; sector: number; quantity: number }
  | { action: 'rail'; sector: number }
  | { action: 'regional-line'; sector: number; recipe: RecipeId }
  | { action: 'research'; technology: ResearchId }
  | { action: 'project'; project: ProjectId; module: number }
  | { action: 'project-site'; project: ProjectId; sector: number }
  | { action: 'assemble'; vehicle: TransportId }
  | { action: 'factory'; building: string; equipment: EquipmentId; speed: number }
  | { action: 'extract-cargo'; building: string; slot: 'input' | 'output'; item: Material }
  | { action: 'claim-salvage' }
  | { action: 'power-priority'; building: string; interruptible: boolean }
  | { action: 'repair'; building: string }
  | { action: 'import'; building: string; enabled: boolean }
  | { action: 'order'; side: Order['side']; good: Material; price: number; quantity: number; market?: string }
  | { action: 'cancel-order'; order: string }
  | { action: 'investment'; quantity: number }
  | { action: 'funding'; quantity: number }
  | { action: 'loan'; quantity: number }
  | { action: 'repay' }
  | { action: 'insurance' | 'reserve-contract'; contract: string }
  | { action: 'recall'; vehicle: string }
  | { action: 'rebase'; vehicle: string; to: string }
  | { action: 'municipal-order'; season: number; cycle: number }
  | ({ action: 'outpost-contract'; sector: number } & SupplyOrder)
  | ({ action: 'project-contract'; project: ProjectId } & SupplyOrder)
  | { action: 'next'; weeks: number }
  | RosterCommand;

export function createWorld(): World {
  return {
    season: 1, duration: FULL_DURATION, sectors: continent(), operations: [], regionalLines: [],
    projects: { foundry: {}, relay: {} },
    technologies: { foundry: [...STARTING_RESEARCH], relay: [...STARTING_RESEARCH] },
    trials: [], orders: [], trades: [], treasury: { foundry: 1600, relay: 1600 }, loans: [],
    policies: [], achievements: {}, archive: [],
  };
}

export function prepareWorld(state: CampaignState): void {
  if (state.world) return;
  state.world = createWorld();
  for (const warehouse of state.warehouses) {
    const home = state.world.sectors.find(sector => sector.kind === 'base' && sector.owner === warehouse.faction)!;
    warehouse.sector = warehouse.id.endsWith('-field')
      ? state.world.sectors.find(sector => sector.q === 0 && sector.r === 0)!.id
      : home.id;
    if (warehouse.id.endsWith('-hub')) warehouse.capacity = 2048;
    if (warehouse.id.endsWith('-field')) warehouse.capacity = 256;
  }
}

export function factoryPolicy(player: Player): FactoryPolicy {
  return player.policy ??= { machinery: {}, imports: [], charge: 0 };
}

export function recordAchievement(state: CampaignState, playerId: string, title: string): void {
  if (!state.world) return;
  const earned = state.world.achievements[playerId] ??= [];
  if (!earned.includes(title)) {
    earned.push(title);
    const awards = state.world.seasonAwards ??= {};
    (awards[playerId] ??= []).push(title);
  }
}

export const hasMaterials = (stock: Inventory, need: Inventory): boolean =>
  Object.entries(need).every(([good, count]) => (stock[good as Material] ?? 0) >= count);

export function transferMaterials(stock: Inventory, cargo: Inventory, sign: 1 | -1): void {
  for (const [good, count] of Object.entries(cargo) as [Material, number][]) {
    if (count) stock[good] = (stock[good] ?? 0) + sign * count;
  }
}
