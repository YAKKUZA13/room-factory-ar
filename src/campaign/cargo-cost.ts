import { BUILDING_SPECS } from '../core/constants';
import { isRecipe, RECIPES, recipeInputs } from '../core/recipes';
import type { RecipeId } from '../core/types';
import { CARGO_COMPONENTS, TRANSPORT, getResearch, type ResearchId } from './content';
import { vehicleBallot } from './governance';
import { cargoSize, factoryId, hubId, type CampaignView, type Good, type Inventory, type Warehouse } from './model';
import { departureBlock, estimateTrip, hasRoom } from './transport';

export type CargoPath = 'hub' | 'factory';
export const cargoBills = { hub: CARGO_COMPONENTS, factory: { drone: 1 } } as const;

function missing(bill: Inventory, stock: Inventory) {
  const result: Inventory = {};
  for (const [good, count] of Object.entries(bill) as [Good, number][]) {
    const rest = count - (stock[good] ?? 0);
    if (rest > 0) result[good] = rest;
  }
  return result;
}

// Only the canonical tree and these two acyclic variants are priced. Repeated inputs
// draw down the same inventory, including when two branches need the same wire.
export function cargoChain(bill: Inventory, stock: Inventory = {}, compact = true) {
  const available = { ...stock };
  const raw: Inventory = {};
  const runs = new Map<RecipeId, number>();
  const research = new Set<ResearchId>();
  let seconds = 0;
  function consume(good: Good, count: number) {
    const used = Math.min(available[good] ?? 0, count);
    available[good] = (available[good] ?? 0) - used;
    count -= used;
    if (!count) return;
    const id = compact && good === 'radio' ? 'radio-analog' : compact && good === 'drone' ? 'drone-field' : good;
    if (!isRecipe(id) || RECIPES[id].output !== good) {
      raw[good] = (raw[good] ?? 0) + count;
      return;
    }
    const recipe = RECIPES[id];
    if (recipe.research) research.add(recipe.research as ResearchId);
    for (const [input, amount] of recipeInputs(recipe)) consume(input, amount * count);
    runs.set(id, (runs.get(id) ?? 0) + count);
    seconds += recipe.seconds * count;
  }
  for (const [good, count] of Object.entries(bill) as [Good, number][]) consume(good, count);
  return { raw, seconds, runs, research: [...research], stationCost: runs.size * BUILDING_SPECS.processor.cost };
}

function marketQuote(view: CampaignView, demand: Inventory) {
  const shortage = { ...demand };
  let price = 0;
  const asks = view.world!.orders.filter(order => order.faction === view.player.faction && !order.market
    && order.member !== view.player.id && order.side === 'ask').sort((a,b) => a.price - b.price);
  for (const ask of asks) {
    const needed = shortage[ask.good] ?? 0;
    if (!needed) continue;
    const amount = Math.min(ask.amount, needed);
    price += amount * ask.price;
    if (needed === amount) delete shortage[ask.good];
    else shortage[ask.good] = needed - amount;
  }
  return { price, shortage };
}

// Quote a future shipment after manufacture/purchase. Check the real route,
// fleet and funds without requiring the future cargo to already exist.
function shipment(view: CampaignView, from: Warehouse, to: Warehouse, cargo: Inventory) {
  if (!cargoSize(cargo)) return { fee: 0, minutes: 0, fuel: 0 };
  if (!hasRoom(to, cargo)) return null;
  const choices = view.drones.flatMap(drone => {
    if (drone.faction !== view.player.faction || drone.route || drone.phase !== 'idle'
      || vehicleBallot(view, drone.id, drone.faction) || TRANSPORT[drone.vehicle ?? 'cargo'][1] < cargoSize(cargo)) return [];
    const trip = estimateTrip(view, drone, from, to);
    if (departureBlock(view, drone, from, to, {}, view.player.factory.credits, null, drone.id, trip)) return [];
    return [{ fee:trip.fee, minutes:trip.minutes, fuel:trip.fuel }];
  });
  return choices.sort((a,b) => a.fee - b.fee || a.minutes - b.minutes)[0] ?? null;
}

export function cargoCost(view: CampaignView, path: CargoPath, compact = true) {
  const { faction, id } = view.player;
  const find = (key: string) => view.warehouses.find(store => store.id === key && store.faction === faction);
  const own = find(factoryId(id)), hub = find(hubId(faction));
  if (!view.world || !own || !hub) return null;
  const bill = cargoBills[path];
  const deficit = missing(bill, path === 'hub' ? hub.stock : own.stock);
  const full = cargoChain(bill, {}, compact);
  const work = cargoChain(path === 'hub' ? deficit : bill, own.stock, compact);
  const locked: ResearchId[] = [];
  function requireTech(tech: ResearchId) {
    if (locked.includes(tech) || view.world!.technologies[faction].includes(tech)) return;
    for (const dependency of getResearch(tech).requires) requireTech(dependency as ResearchId);
    locked.push(tech);
  }
  work.research.forEach(requireTech);
  const parts = path === 'hub' && cargoSize(deficit) ? marketQuote(view, deficit) : null;
  const purchases = missing(work.raw, hub.stock);
  const market = marketQuote(view, purchases);
  const inbound = shipment(view, hub, own, work.raw);
  const outbound = shipment(view, own, hub, path === 'hub' ? deficit : {});
  const freight = inbound && outbound ? inbound.fee + outbound.fee : null;
  const total = freight === null || cargoSize(market.shortage) ? null : market.price + freight;
  return { bill, deficit, full, work, locked, parts, purchases, market, inbound, outbound, freight, total };
}
