import assert from 'node:assert/strict';
import test from 'node:test';
import { presentLendingAccountActivity, countFromResult } from './account-activity';
import { firstExportReadError } from './account-data';
import { accountFlightApplies, captureAccountFlight, cloudTableAbsent, cloudWriteDecision, workspaceEligibleForCloud } from './account-upload';
import { clearAccountPartition } from './device-partition';

const ACCOUNT_A = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_B = '22222222-2222-4222-8222-222222222222';

const memory = new Map<string, string>();
const session = new Map<string, string>();

function storageArea(target: Map<string, string>) {
  return {
    getItem: (key: string) => (target.has(key) ? target.get(key)! : null),
    setItem: (key: string, value: string) => {
      target.set(key, String(value));
    },
    removeItem: (key: string) => {
      target.delete(key);
    },
    clear: () => target.clear(),
    key: (index: number) => [...target.keys()][index] ?? null,
    get length() {
      return target.size;
    },
  };
}

Object.assign(globalThis, {
  window: new EventTarget(),
  localStorage: storageArea(memory),
  sessionStorage: storageArea(session),
});

type Store = typeof import('./storage');
type Tab = typeof import('./account-tab');

let store: Store;
let tab: Tab;

test.before(async () => {
  store = await import('./storage');
  tab = await import('./account-tab');
});

function reset() {
  memory.clear();
  session.clear();
  store.setMyLendingStorageIdentity(null);
  tab.markIdentityCheckFinished();
}

test.beforeEach(reset);

test('sign-out while a save is in flight does not copy A onto the guest key', () => {
  tab.handleLendingAuthIdentity(ACCOUNT_A);
  store.createPlan({ label: 'A inflight' });
  const held = store.loadState();
  tab.handleLendingAuthIdentity(null);
  const saved = store.saveState(held);
  assert.deepEqual(saved, { ok: false, error: 'account_mismatch' });
  assert.equal(memory.get('lth:my-lending:v1')?.includes('A inflight') ?? false, false);
  assert.equal(memory.get(`lth:my-lending:v1:user:${ACCOUNT_A}`)?.includes('A inflight'), true);
});

test('late sign-in after sign-out does not restore A', () => {
  tab.handleLendingAuthIdentity(ACCOUNT_A);
  store.createPlan({ label: 'A late' });
  const started = captureAccountFlight();
  tab.handleLendingAuthIdentity(null);
  assert.equal(accountFlightApplies(started), false);
  if (accountFlightApplies(started)) tab.handleLendingAuthIdentity(ACCOUNT_A);
  assert.equal(store.loadState().plans.some((plan) => plan.label === 'A late'), false);
  assert.equal(session.get('lth-active-account-partition') ?? null, null);
});

test('loan estimate reopen is partitioned by account', () => {
  tab.handleLendingAuthIdentity(ACCOUNT_A);
  store.stageLeWorkspaceReopen({ type: 'loan-estimate', inputs: { account: 'A' } });
  tab.handleLendingAuthIdentity(ACCOUNT_B);
  assert.equal(store.consumeLeWorkspaceReopen(), null);
  store.stageLeWorkspaceReopen({ type: 'loan-estimate', inputs: { account: 'B' } });
  tab.handleLendingAuthIdentity(ACCOUNT_A);
  const reopened = store.consumeLeWorkspaceReopen();
  assert.equal(reopened?.type, 'loan-estimate');
  if (reopened?.type === 'loan-estimate') assert.equal(reopened.inputs.account, 'A');
  tab.handleLendingAuthIdentity(ACCOUNT_B);
  const b = store.consumeLeWorkspaceReopen();
  if (b?.type === 'loan-estimate') assert.equal(b.inputs.account, 'B');
});

test('export and delete decisions stay on the signed-in account', () => {
  assert.deepEqual(cloudWriteDecision(null, ACCOUNT_A), { ok: false, error: 'Sign in required' });
  assert.deepEqual(cloudWriteDecision(ACCOUNT_A, ACCOUNT_B), { ok: false, error: 'account_mismatch' });
  assert.deepEqual(cloudWriteDecision(ACCOUNT_A, ACCOUNT_A), { ok: true });
  assert.equal(workspaceEligibleForCloud('guest', ACCOUNT_A), false);
  assert.equal(workspaceEligibleForCloud(ACCOUNT_A, ACCOUNT_A), true);
  const absent = firstExportReadError([
    { label: 'workspace', error: { code: 'PGRST205', message: 'schema cache hidcrbexurginnuqgipx' } },
  ]);
  assert.equal(absent, null);
  const failed = firstExportReadError([
    { label: 'workspace', error: { code: '42501', message: 'secret host hidcrbexurginnuqgipx' } },
  ]);
  assert.equal(failed?.message, 'export_read_failed');
  assert.equal(failed?.message.includes('hidcrbexurginnuqgipx'), false);
  assert.equal(cloudTableAbsent({ code: '42P01', message: 'relation does not exist' }), true);
});

test('failed activity counts are unavailable and never zero', () => {
  const metrics = presentLendingAccountActivity({
    plans: null,
    lenders: 0,
    loanEstimates: 1.5,
    comparisons: -1,
  });
  const plans = metrics.find((metric) => metric.id === 'plans');
  const lenders = metrics.find((metric) => metric.id === 'lenders');
  const estimates = metrics.find((metric) => metric.id === 'loanEstimates');
  assert.equal(plans?.status, 'unavailable');
  assert.equal(lenders?.status, 'counted');
  if (lenders?.status === 'counted') assert.equal(lenders.value, 0);
  assert.equal(estimates?.status, 'unavailable');
  assert.equal(countFromResult({ error: new Error('hidden'), count: 0 }), null);
});

test('local export contains the signed-in account and delete removes only that key', () => {
  tab.handleLendingAuthIdentity(ACCOUNT_A);
  store.createPlan({ label: 'Export A' });
  const exported = JSON.stringify({ local: store.loadState() });
  assert.equal(exported.includes('Export A'), true);
  tab.handleLendingAuthIdentity(null);
  tab.handleLendingAuthIdentity(ACCOUNT_B);
  store.createPlan({ label: 'Export B' });
  const exportedB = JSON.stringify({ local: store.loadState() });
  assert.equal(exportedB.includes('Export A'), false);
  clearAccountPartition(globalThis.localStorage, ACCOUNT_A);
  assert.equal(memory.has(`lth:my-lending:v1:user:${ACCOUNT_A}`), false);
  assert.equal(store.loadState().plans.some((plan) => plan.label === 'Export B'), true);
});
