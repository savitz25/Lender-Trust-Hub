/**
 * Move a guest-labelled workspace into one account.
 * Account rows win. Rows past the device caps are returned for the overflow key.
 * The caller writes the account copy before it removes the guest key.
 */

import type { FinancePlan, MyLendingState, SavedLender } from '@/lib/my-lending/types';

const MAX_PLANS = 20;
const MAX_SAVED_LENDERS = 50;

export type GuestClaimResult = {
  claimed: boolean;
  kept: MyLendingState;
  overflowPlans: FinancePlan[];
  overflowLenders: SavedLender[];
};

function mergeById<T extends { id: string }>(
  primary: readonly T[],
  extra: readonly T[],
  cap: number,
): { kept: T[]; overflow: T[] } {
  const kept: T[] = [];
  const overflow: T[] = [];
  const seen = new Set<string>();
  for (const row of [...primary, ...extra]) {
    if (!row.id || seen.has(row.id)) continue;
    seen.add(row.id);
    if (kept.length < cap) kept.push(row);
    else overflow.push(row);
  }
  return { kept, overflow };
}

export function planGuestClaim(
  account: MyLendingState,
  guest: MyLendingState,
  accountId: string,
): GuestClaimResult {
  if (guest.owner !== 'guest') {
    return { claimed: false, kept: account, overflowPlans: [], overflowLenders: [] };
  }
  const plans = mergeById(account.plans, guest.plans, MAX_PLANS);
  const lenders = mergeById(account.savedLenders, guest.savedLenders, MAX_SAVED_LENDERS);
  const keptIds = new Set(plans.kept.map((plan) => plan.id));
  const activePlanId =
    (account.activePlanId && keptIds.has(account.activePlanId) && account.activePlanId) ||
    (guest.activePlanId && keptIds.has(guest.activePlanId) && guest.activePlanId) ||
    plans.kept.find((plan) => plan.status !== 'archived')?.id ||
    null;
  return {
    claimed: true,
    kept: {
      version: 3,
      activePlanId,
      plans: plans.kept,
      savedLenders: lenders.kept,
      owner: accountId,
    },
    overflowPlans: plans.overflow,
    overflowLenders: lenders.overflow,
  };
}
