import { CYCLE_MINUTES, factoryId, type CampaignState, type Contract, type Player, type Role } from './model';

const cycleBudget = 384;
const freightAllowance = 24;
const roleTerms: Record<Role, { quantity: number; price: number }> = {
  airframe: { quantity: 4, price: 18 },
  battery: { quantity: 2, price: 32 },
  controller: { quantity: 4, price: 18 },
};

type LocalMarket = Pick<CampaignState, 'minute' | 'world' | 'startedAt' | 'ended' | 'warehouses' | 'contracts'>;

export function municipalOffer(state: LocalMarket, player: Pick<Player, 'id' | 'faction' | 'role'>) {
  const good = player.role;
  const { price, quantity } = roleTerms[good];
  const cycle = Math.floor(state.minute / CYCLE_MINUTES);
  const deadline = Math.min(state.world?.duration ?? 0, (cycle + 1) * CYCLE_MINUTES);
  const orders = state.contracts.filter(contract => contract.faction === player.faction && contract.municipal?.cycle === cycle);
  const remaining = cycleBudget - orders.reduce((spent, order) => spent + order.quantity * order.price + order.municipal!.freightAllowance, 0);
  const cost = quantity * price + freightAllowance;
  const supply = state.warehouses.find(store => store.id === factoryId(player.id) && store.faction === player.faction)?.stock[good] ?? 0;
  const claimed = orders.some(contract => contract.supplier === player.id);
  const active = !!state.world && state.startedAt !== null && !state.ended && state.minute < deadline;
  return { good, cycle, quantity, price, freightAllowance, deadline, remaining, cost, supply, claimed, active };
}

export function municipalFreightBalance(terms: NonNullable<Contract['municipal']>): number {
  return terms.freightAllowance - terms.freightSpent;
}
