import type { FlightStop } from './flight';
import type { FactionProposal, FactionVoteCommand } from './governance';
import type { Contribution } from './contribution';
import { MATERIALS, type ProjectId, type TransportId } from './content';
import type { FactoryPolicy, World, WorldCommand } from './world-model';
import type { FactoryCommand, FactoryState, ItemType } from '../core/types';

export const FACTIONS = ['foundry', 'relay'] as const;
export const FACTION_PLAYER_LIMIT = 24;
export type Faction = typeof FACTIONS[number];
export const FACTION_NAMES: Record<Faction, string> = { foundry: 'Литейный союз', relay: 'Синдикат «Реле»' };
export const ROLES = ['airframe', 'battery', 'controller'] as const;
export type Role = typeof ROLES[number];
export type StarterBlueprint = 'incomplete' | 'complete';
export const GOODS = MATERIALS;
export type Good = typeof GOODS[number];
export const ROLE_NAMES: Record<Role, string> = { airframe: 'Механика', battery: 'Энергетика', controller: 'Электроника' };
export const CYCLE_MINUTES = 360;
export const CAMPAIGN_MINUTES = 72 * 60;
export const CARGO_CAPACITY = 32;
export const SUPPLY_LIMIT = 4;
export const SUPPLY = { airframe: 2, battery: 2, controller: 1 } as const;
export const ASSEMBLY = { airframe: 4, battery: 2, controller: 1 } as const;
export const MODULES = {
  structure: { name: 'Несущая ферма', inputs: { airframe: 12, battery: 2, controller: 2 } },
  power: { name: 'Энергоблок', inputs: { airframe: 4, battery: 12, controller: 2 } },
  communication: { name: 'Узел связи', inputs: { airframe: 4, battery: 4, controller: 8 } },
} as const;
export type Module = keyof typeof MODULES;

export type Inventory = Partial<Record<Good, number>>;
export interface Warehouse {
  id: string;
  label: string;
  faction: Faction;
  sector: number;
  plot?: number;
  park?: number;
  project?: ProjectId;
  projectModules?: number[];
  capacity: number;
  stock: Inventory;
  reservations?: Record<string, Inventory>;
}

export interface Player {
  id: string;
  name: string;
  faction: Faction;
  role: Role;
  factory: FactoryState;
  starterBlueprint?: StarterBlueprint;
  revision: number;
  lastActiveMinute?: number;
  received?: Inventory;
  /** Actual skipped simulation ticks, independent of the next owner heartbeat. */
  offline?: { skipped: number; through: number };
  commandReceipt?: { serial: number; id: string; digest: string };
  ports: string[];
  produced: Inventory;
  contribution?: Contribution;
  policy?: FactoryPolicy;
  /** Single checkpoint of the solo workshop's current objective, never a turn history. */
  rivalPlan?: { goal: string; deficit: number; since: number; reason?: string };
}

export interface Member {
  id: string;
  name: string;
  faction: Faction;
  role: Role;
}

export interface Contract {
  id: string;
  buyer: string;
  project?: ProjectId;
  faction: Faction;
  good: Good;
  quantity: number;
  accepted: number;
  price: number;
  deadline: number;
  to?: string;
  factionFunds?: boolean;
  supplier?: string;
  requestedSupplier?: string;
  collateral?: number;
  /** Local cooperative jobs only. Retained across reloads, including interrupted raw-material trips. */
  cooperative?: {
    status: string;
    lithium: number;
    freight: number;
    inputLimit?: number;
    shipped?: number;
    deliveryFee?: number;
    holdLot?: boolean;
  };
  municipal?: { cycle: number; introductory?: boolean; freightAllowance: number; freightSpent: number; released?: number; returned?: number };
}

export const PLAN_LIMIT = 6;
export interface SupplyLeg {
  drone: string;
  from: string;
  to: string;
  good: Good;
  quantity: number;
  contract: string | null;
}

export interface SupplyCommand {
  type: 'supply-plan';
  legs: SupplyLeg[];
  budget: number;
  deadline: number;
}

export interface Route {
  planId?: string;
  from: string;
  to: string;
  cargo: Inventory;
  repeat: boolean;
  batteryBelow: number | null;
  contract: string | null;
  operator: string;
  backhaul?: Inventory;
  waitingSince?: number;
}

export interface Drone {
  id: string;
  faction: Faction;
  home: string;
  phase: 'idle' | 'pickup' | 'outbound' | 'blocked' | 'returning' | 'return-blocked' | 'repositioning' | 'charging' | 'maintenance';
  until: number;
  trips: number;
  vehicle?: TransportId;
  recalled?: boolean;
  inboundTo?: string;
  returningOrder?: string;
  emptyReturnOperator?: string;
  pendingHome?: string;
  flight?: FlightStop[];
  /** A bounded receipt survives a one-off route being cleared on acceptance. */
  lastUnload?: { minute: number; warehouse: string; cargo: Inventory; contract?: string; returning: boolean };
  pickupAt?: number;
  waitingFor?: string | null;
  cargo: Inventory;
  route: Route | null;
}

export interface Purchase {
  id: string;
  to: string;
  quantity: number;
  arrives: number;
  good?: Good;
}

export interface CycleReport {
  cycle: number;
  kits: Record<Faction, number>;
  owner: Faction | null;
}

export interface CampaignState {
  version: 1;
  world?: World;
  factionProposals?: FactionProposal[];
  sequence?: number;
  startedAt: number | null;
  minute: number;
  ended: boolean;
  winner: Faction | null;
  host: string | null;
  nextId: number;
  players: Player[];
  warehouses: Warehouse[];
  capturedPlants?: Record<string, Player>;
  drones: Drone[];
  contracts: Contract[];
  purchases: Purchase[];
  owner: Faction | null;
  streak: number;
  modules: Record<Faction, Module[]>;
  quota: Record<Faction, number>;
  cycles: CycleReport[];
  events: Array<{ minute: number; faction: Faction | null; message: string }>;
}

export interface CampaignView extends Omit<CampaignState, 'players' | 'nextId' | 'capturedPlants'> {
  players: Member[];
  player: Player;
  minuteMs: number;
  catchUpTo?: number;
  supplyNeeds?: { good: Good; quantity: number }[];
  rivalFactories: Partial<Record<number, number>>;
}

export type CampaignCommand =
  | { type: 'world'; command: WorldCommand }
  | FactionVoteCommand
  | SupplyCommand
  | { type: 'stop-plan'; proposal: string }
  | { type: 'start' }
  | { type: 'launch'; season: number }
  | { type: 'edit'; revision: number; command: FactoryCommand }
  | { type: 'port'; building: string; enabled: boolean }
  | { type: 'route'; drone: string; from: string; to: string; cargo: Inventory; repeat: boolean; batteryBelow: number | null; contract: string | null; backhaul?: Inventory }
  | { type: 'cancel-route'; drone: string }
  | { type: 'divert'; drone: string; to: string }
  | { type: 'contract'; good: Good; quantity: number; price: number; hours: number; supplier?: string }
  | { type: 'lithium'; quantity: number }
  | { type: 'commission'; source?: 'factory' | 'hub' }
  | { type: 'module'; module: Module };

export const hubId = (faction: Faction): string => `${faction}-hub`;
export const operationWarehouse = (faction: Faction, sector: number): string => `${faction}-sector-${sector}`;
export const fieldId = (faction: Faction): string => `${faction}-field`;
export const factoryId = (id: string): string => `factory-${id}`;

const goodsSet = new Set(GOODS);

export function isGood(item: unknown): item is Good {
  return typeof item === 'string' && goodsSet.has(item as Good);
}

export function cargoSize(stock: Inventory): number {
  return Object.values(stock).reduce((total, quantity) => total + quantity, 0);
}

export function warehouseLoad(store: Warehouse): number {
  return cargoSize(store.stock) + Object.values(store.reservations ?? {}).reduce((total, cargo) => total + cargoSize(cargo), 0);
}

export function isCampaignProduct(item: ItemType | undefined): item is Good {
  return item !== undefined && isGood(item);
}
