export type ActivityMetric =
  | { id: string; label: string; status: 'counted'; value: number }
  | { id: string; label: string; status: 'unavailable'; reason: string };

export type LendingAccountCounts = {
  plans: number | null;
  lenders: number | null;
  loanEstimates: number | null;
  comparisons: number | null;
};

const UNAVAILABLE =
  'This count is hidden because the account read did not succeed. It is not zero.';

export function presentLendingAccountActivity(counts: LendingAccountCounts | null): ActivityMetric[] {
  const source = counts ?? {
    plans: null,
    lenders: null,
    loanEstimates: null,
    comparisons: null,
  };
  return [
    metric('plans', 'Finance plans in this Lending account', source.plans),
    metric('lenders', 'Saved lenders in this Lending account', source.lenders),
    metric('loanEstimates', 'Saved Loan Estimates in this Lending account', source.loanEstimates),
    metric('comparisons', 'Saved comparisons in this Lending account', source.comparisons),
    {
      id: 'device',
      label: 'Research stored on this device',
      status: 'unavailable',
      reason: 'Guest research stays on this device. It is not added to the account numbers.',
    },
  ];
}

function metric(id: string, label: string, value: number | null): ActivityMetric {
  if (value == null || !Number.isInteger(value) || value < 0) {
    return { id, label, status: 'unavailable', reason: UNAVAILABLE };
  }
  return { id, label, status: 'counted', value };
}

export function countFromResult(input: {
  error?: unknown;
  count?: number | null;
  data?: unknown[] | null;
}): number | null {
  if (input.error) return null;
  if (typeof input.count === 'number' && Number.isInteger(input.count) && input.count >= 0) {
    return input.count;
  }
  if (Array.isArray(input.data)) return input.data.length;
  return null;
}

export function countsFromWorkspace(payload: unknown): LendingAccountCounts | null {
  if (!payload || typeof payload !== 'object') return null;
  const state = payload as {
    plans?: Array<{ savedLoanEstimates?: unknown[]; savedLeComparisons?: unknown[] }>;
    savedLenders?: unknown[];
  };
  if (!Array.isArray(state.plans) || !Array.isArray(state.savedLenders)) return null;
  let loanEstimates = 0;
  let comparisons = 0;
  for (const plan of state.plans) {
    loanEstimates += Array.isArray(plan.savedLoanEstimates) ? plan.savedLoanEstimates.length : 0;
    comparisons += Array.isArray(plan.savedLeComparisons) ? plan.savedLeComparisons.length : 0;
  }
  return {
    plans: state.plans.length,
    lenders: state.savedLenders.length,
    loanEstimates,
    comparisons,
  };
}
