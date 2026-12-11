import { neighbors, type Sector } from './content';
import { canWithdrawCargo, parkIsOpen } from './factory-sites';
import { check, publish } from './market';
import { CYCLE_MINUTES, FACTIONS, warehouseLoad, type CampaignState, type Faction, type Player, type Warehouse } from './model';

export const FRONT_TRAVEL_MINUTES = 20;
export const FRONT_BATCH_LIMIT = 32;

export interface FrontSector {
  units: Partial<Record<Faction, number>>;
  claim?: { faction: Faction; since: number };
  interrupted?: boolean;
}

export interface FrontMarch {
  faction: Faction;
  sector: number;
  from: number;
  quantity: number;
  departed: number;
  arrives: number;
}

export interface Front {
  sectors: Partial<Record<number, FrontSector>>;
  marches: FrontMarch[];
}

type FrontState = Pick<CampaignState, 'world' | 'warehouses'>;
type Operator = Pick<Player, 'id' | 'faction'>;

function ownsStore(state: FrontState, player: Operator, store: Warehouse): boolean {
  return store.faction === player.faction && canWithdrawCargo(store, player.id)
    && (store.park === undefined || parkIsOpen(state, store, player.faction));
}

export function frontDeploymentSources(state: FrontState, player: Operator, sector: number): Warehouse[] {
  const sectors = state.world?.sectors;
  const target = sectors?.[sector];
  if (!sectors || !target || target.kind === 'base' && target.owner !== player.faction) return [];
  return state.warehouses.filter(store => {
    const from = sectors[store.sector];
    return from?.owner === player.faction && neighbors(from, target) <= 1
      && ownsStore(state, player, store) && (store.stock.drone ?? 0) > 0;
  });
}

export function frontRecoveryStores(state: FrontState, player: Operator, sector: number): Warehouse[] {
  if (state.world?.sectors[sector]?.owner !== player.faction) return [];
  return state.warehouses.filter(store => store.sector === sector && ownsStore(state, player, store) && warehouseLoad(store) < store.capacity);
}

export function deployUnits(state: CampaignState, player: Player, from: string, sector: number, quantity: number): void {
  const store = frontDeploymentSources(state, player, sector).find(entry => entry.id === from);
  check(store, 'Для отправки нужен доступный склад с готовой техникой в своём или соседнем подконтрольном секторе.');
  check(Number.isInteger(quantity) && quantity > 0 && quantity <= FRONT_BATCH_LIMIT && (store.stock.drone ?? 0) >= quantity,
    'На складе не хватает готовой техники для этого отряда.');
  const front = state.world!.front ??= { sectors: {}, marches: [] };
  store.stock.drone! -= quantity;
  front.marches.push({ faction: player.faction, from: store.sector, sector, quantity,
    departed: state.minute, arrives: state.minute + FRONT_TRAVEL_MINUTES });
  publish(state, `Отряд отправлен · ${state.world!.sectors[sector]!.name} · ${quantity} ед.`, player.faction);
}

export function recoverUnits(state: CampaignState, player: Player, to: string, sector: number, quantity: number): void {
  const store = frontRecoveryStores(state, player, sector).find(entry => entry.id === to);
  const position = state.world?.front?.sectors[sector];
  check(store && position, 'Для возврата техники выберите доступный склад в подконтрольном секторе.');
  check(Number.isInteger(quantity) && quantity > 0 && quantity <= FRONT_BATCH_LIMIT
    && (position.units[player.faction] ?? 0) >= quantity && warehouseLoad(store) + quantity <= store.capacity,
  'Проверьте численность отряда и свободное место на складе.');
  position.units[player.faction]! -= quantity;
  store.stock.drone = (store.stock.drone ?? 0) + quantity;
  refreshClaims(state);
}

function refreshClaims(state: CampaignState): void {
  const world = state.world!;
  if (!world.front) return;
  for (const [id, position] of Object.entries(world.front.sectors)) {
    if (!position) continue;
    const sector = world.sectors[Number(id)]!;
    const present = FACTIONS.filter(faction => (position.units[faction] ?? 0) > 0);
    if (sector.owner && present.some(faction => faction !== sector.owner)) {
      position.interrupted = true;
      sector.held = 0;
    }
    const faction = present.length === 1 ? present[0] : undefined;
    const canClaim = faction && faction !== sector.owner && sector.kind !== 'base'
      && world.sectors.some(other => other.owner === faction && neighbors(other, sector) === 1);
    if (!faction || !canClaim) delete position.claim;
    else if (position.claim?.faction !== faction) position.claim = { faction, since: state.minute };
    if (!present.length && !position.interrupted) delete world.front.sectors[sector.id];
  }
}

export function updateFrontMinute(state: CampaignState): void {
  const world = state.world!;
  if (!world.front) return;
  const front = world.front;
  front.marches = front.marches.filter(march => {
    if (march.arrives > state.minute) return true;
    const position = front.sectors[march.sector] ??= { units: {} };
    position.units[march.faction] = (position.units[march.faction] ?? 0) + march.quantity;
    publish(state, `Отряд прибыл · ${world.sectors[march.sector]!.name} · ${march.quantity} ед.`, march.faction);
    return false;
  });
  refreshClaims(state);
}

export function resolveFrontCycle(state: CampaignState): { sector: Sector; faction: Faction }[] {
  const world = state.world!;
  const front = world.front;
  const captures: { sector: Sector; faction: Faction }[] = [];
  for (const sector of world.sectors) {
    if (sector.kind === 'base') continue;
    const position = front?.sectors[sector.id];
    if (position) {
      const { foundry = 0, relay = 0 } = position.units;
      const losses = Math.min(foundry, relay);
      if (losses) {
        position.units.foundry = foundry - losses;
        position.units.relay = relay - losses;
        publish(state, `${sector.name}: столкновение · каждая сторона потеряла ${losses} ед. техники.`);
      }
      if (position.claim && state.minute - position.claim.since >= CYCLE_MINUTES) {
        captures.push({ sector, faction: position.claim.faction });
      }
    }
    const occupiedByEnemy = sector.owner && FACTIONS.some(faction => faction !== sector.owner && (position?.units[faction] ?? 0) > 0);
    sector.held = sector.owner && !occupiedByEnemy && !position?.interrupted ? sector.held + 1 : 0;
    if (position) delete position.interrupted;
  }
  for (const { sector, faction } of captures) {
    sector.owner = faction;
    sector.held = 1;
  }
  refreshClaims(state);
  return captures;
}
