/**
 * Plans and lenders that do not fit an account list live here.
 * The key is always lth:my-lending:overflow:v1:user:{uuid}, never the shared guest key.
 */

import type { FinancePlan, SavedLender } from '@/lib/my-lending/types';
import {
  ACCOUNT_OVERFLOW_KEY,
  isOpaqueAccountId,
  readAccountScopedItem,
  removeAccountScopedItem,
  writeAccountScopedItem,
} from '@/lib/my-lending/device-partition';

export type LendingOverflow = {
  plans: FinancePlan[];
  lenders: SavedLender[];
};

export function emptyLendingOverflow(): LendingOverflow {
  return { plans: [], lenders: [] };
}

function asPlans(value: unknown): FinancePlan[] {
  return Array.isArray(value) ? (value as FinancePlan[]) : [];
}

function asLenders(value: unknown): SavedLender[] {
  return Array.isArray(value) ? (value as SavedLender[]) : [];
}

export function loadAccountOverflow(accountId: string): LendingOverflow {
  if (typeof localStorage === 'undefined' || !isOpaqueAccountId(accountId)) return emptyLendingOverflow();
  try {
    const raw = readAccountScopedItem(ACCOUNT_OVERFLOW_KEY, accountId);
    if (!raw) return emptyLendingOverflow();
    const parsed = JSON.parse(raw) as Partial<LendingOverflow>;
    return { plans: asPlans(parsed.plans), lenders: asLenders(parsed.lenders) };
  } catch {
    return emptyLendingOverflow();
  }
}

export function saveAccountOverflow(accountId: string, next: LendingOverflow): void {
  if (!isOpaqueAccountId(accountId) || typeof localStorage === 'undefined') return;
  if (next.plans.length === 0 && next.lenders.length === 0) {
    removeAccountScopedItem(ACCOUNT_OVERFLOW_KEY, accountId);
    return;
  }
  writeAccountScopedItem(ACCOUNT_OVERFLOW_KEY, accountId, JSON.stringify(next));
}

export function pushAccountOverflow(
  accountId: string,
  patch: { plans?: FinancePlan[]; lenders?: SavedLender[] },
): void {
  const current = loadAccountOverflow(accountId);
  saveAccountOverflow(accountId, {
    plans: [...current.plans, ...(patch.plans ?? [])],
    lenders: [...current.lenders, ...(patch.lenders ?? [])],
  });
}
