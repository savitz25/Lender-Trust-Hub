import assert from 'node:assert/strict';
import test from 'node:test';

const ACCOUNT_A = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_B = '22222222-2222-4222-8222-222222222222';

const memory = new Map<string, string>();
const session = new Map<string, string>();
const writes: string[] = [];

function storageArea(target: Map<string, string>, record: boolean) {
  return {
    getItem: (key: string) => (target.has(key) ? target.get(key)! : null),
    setItem: (key: string, value: string) => {
      if (record) writes.push(`set:${key}`);
      target.set(key, String(value));
    },
    removeItem: (key: string) => {
      if (record) writes.push(`remove:${key}`);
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
  localStorage: storageArea(memory, true),
  sessionStorage: storageArea(session, false),
});

type Store = typeof import('./storage');
type Tab = typeof import('./account-tab');
type Partition = typeof import('./device-partition');
type Upload = typeof import('./account-upload');

let store: Store;
let tab: Tab;
let partition: Partition;
let upload: Upload;

test.before(async () => {
  store = await import('./storage');
  tab = await import('./account-tab');
  partition = await import('./device-partition');
  upload = await import('./account-upload');
});

function reset() {
  memory.clear();
  session.clear();
  writes.length = 0;
  store.setMyLendingStorageIdentity(null);
  tab.markIdentityCheckFinished();
}

test.beforeEach(reset);

function labels(): string[] {
  return store.loadState().plans.map((plan) => plan.label);
}

test('sign-out hides account research and keeps guest research', () => {
  tab.handleLendingAuthIdentity(null);
  const guest = store.createPlan({ label: 'Guest only' });
  tab.handleLendingAuthIdentity(ACCOUNT_A);
  assert.equal(labels().includes('Guest only'), true);
  assert.equal(memory.has('lth:my-lending:v1'), false);
  store.createPlan({ label: 'Account only' });
  tab.handleLendingAuthIdentity(null);
  assert.deepEqual(labels(), []);
  assert.equal(memory.get(`lth:my-lending:v1:user:${ACCOUNT_A}`)?.includes('Account only'), true);
  assert.equal(memory.get(`lth:my-lending:v1:user:${ACCOUNT_A}`)?.includes(guest.label), true);
  assert.equal(memory.has('lth:my-lending:v1'), false);
});

test('account B on the same browser sees none of account A', () => {
  tab.handleLendingAuthIdentity(ACCOUNT_A);
  store.createPlan({ label: 'A private plan' });
  tab.handleLendingAuthIdentity(null);
  tab.handleLendingAuthIdentity(ACCOUNT_B);
  assert.equal(labels().includes('A private plan'), false);
  assert.equal(memory.get(`lth:my-lending:v1:user:${ACCOUNT_B}`)?.includes('A private plan') ?? false, false);
  assert.equal(memory.get(`lth:my-lending:v1:user:${ACCOUNT_A}`)?.includes('A private plan'), true);
});

test('guest research claimed by A is not imported by B', () => {
  tab.handleLendingAuthIdentity(null);
  store.createPlan({ label: 'Guest claim' });
  tab.handleLendingAuthIdentity(ACCOUNT_A);
  assert.equal(labels().includes('Guest claim'), true);
  tab.handleLendingAuthIdentity(null);
  tab.handleLendingAuthIdentity(ACCOUNT_B);
  assert.equal(labels().includes('Guest claim'), false);
  assert.equal(memory.has('lth:my-lending:v1'), false);
});

test('unlabelled older research stays on the device and is not uploaded', () => {
  const pushed: string[] = [];
  store.registerMyLendingCloudPush((_userId, state) => {
    pushed.push(JSON.stringify(state));
  });
  memory.set(
    'lth:my-lending:v1',
    JSON.stringify({
      version: 3,
      activePlanId: 'legacy-1',
      plans: [
        {
          id: 'legacy-1',
          label: 'Legacy unlabelled',
          loanFocus: [],
          status: 'active',
          createdAt: 't',
          updatedAt: 't',
          savedLenderIds: [],
        },
      ],
      savedLenders: [],
    }),
  );
  tab.handleLendingAuthIdentity(ACCOUNT_B);
  assert.equal(labels().includes('Legacy unlabelled'), false);
  assert.equal(memory.get('lth:my-lending:v1')?.includes('Legacy unlabelled'), true);
  assert.equal(upload.workspaceEligibleForCloud(undefined, ACCOUNT_B), false);
  assert.equal(pushed.some((body) => body.includes('Legacy unlabelled')), false);
  store.registerMyLendingCloudPush(null);
});

test('claim writes the account copy before removing the guest key', () => {
  tab.handleLendingAuthIdentity(null);
  store.createPlan({ label: 'Move me' });
  writes.length = 0;
  tab.handleLendingAuthIdentity(ACCOUNT_A);
  const accountWrite = writes.findIndex((entry) => entry === `set:lth:my-lending:v1:user:${ACCOUNT_A}`);
  const guestRemove = writes.findIndex((entry) => entry === 'remove:lth:my-lending:v1');
  assert.equal(accountWrite >= 0, true);
  assert.equal(guestRemove >= 0, true);
  assert.equal(accountWrite < guestRemove, true);
});

test('overflow stays on the account key', () => {
  tab.handleLendingAuthIdentity(ACCOUNT_A);
  for (let i = 0; i < 20; i += 1) store.createPlan({ label: `A ${i}` });
  tab.handleLendingAuthIdentity(null);
  store.createPlan({ label: 'Guest extra' });
  tab.handleLendingAuthIdentity(ACCOUNT_A);
  const overflowKey = `lth:my-lending:overflow:v1:user:${ACCOUNT_A}`;
  assert.equal(memory.get(overflowKey)?.includes('Guest extra'), true);
  assert.equal(memory.has('lth:my-lending:overflow:v1'), false);
  assert.equal(memory.get('lth:my-lending:v1') ?? '', '');
  assert.equal(memory.get(`lth:my-lending:v1:user:${ACCOUNT_A}`)?.includes('Guest extra') ?? false, false);
});

test('email is rejected as a partition id', () => {
  assert.throws(() => partition.accountStorageKey('person@example.com'), /partition_rejected/);
  tab.handleLendingAuthIdentity(ACCOUNT_A);
  store.createPlan({ label: 'Kept for A' });
  tab.handleLendingAuthIdentity('person@example.com');
  assert.equal(partition.activeAccountPartition(), null);
  assert.equal(labels().includes('Kept for A'), false);
  assert.equal(memory.get(`lth:my-lending:v1:user:${ACCOUNT_A}`)?.includes('Kept for A'), true);
});

test('release cookie hides the account partition in the other tab', () => {
  tab.handleLendingAuthIdentity(ACCOUNT_A);
  store.createPlan({ label: 'A tab plan' });
  tab.rememberReleasedAccount(ACCOUNT_A);
  let cleared = false;
  assert.equal(
    tab.applyServerAccountPlanRelease('lth-account-plan-release=1', () => {
      cleared = true;
    }),
    true,
  );
  assert.equal(cleared, true);
  assert.equal(tab.releasedAccountMatchesActive(), true);
  tab.handleLendingAuthIdentity(null);
  assert.equal(partition.activeAccountPartition(), null);
  assert.equal(labels().includes('A tab plan'), false);
  assert.equal(
    tab.applyServerAccountPlanRelease('', () => {
      cleared = false;
    }),
    false,
  );
});

test('delete clears only that account partition', () => {
  memory.set(
    'lth:my-lending:v1',
    JSON.stringify({
      version: 3,
      activePlanId: 'guest-1',
      plans: [
        {
          id: 'guest-1',
          label: 'Guest stays',
          loanFocus: [],
          status: 'active',
          createdAt: 't',
          updatedAt: 't',
          savedLenderIds: [],
        },
      ],
      savedLenders: [],
    }),
  );
  tab.handleLendingAuthIdentity(ACCOUNT_A);
  store.createPlan({ label: 'Delete me' });
  tab.handleLendingAuthIdentity(ACCOUNT_B);
  store.createPlan({ label: 'B stays' });
  partition.clearAccountPartition(globalThis.localStorage, ACCOUNT_A);
  tab.handleLendingAuthIdentity(ACCOUNT_A);
  assert.equal(labels().includes('Delete me'), false);
  tab.handleLendingAuthIdentity(ACCOUNT_B);
  assert.equal(labels().includes('B stays'), true);
  tab.handleLendingAuthIdentity(null);
  assert.equal(memory.get('lth:my-lending:v1')?.includes('Guest stays'), true);
});

test('signed-in unsave does not strip guest or unlabelled rows', () => {
  memory.set(
    'lth:my-lending:v1',
    JSON.stringify({
      version: 3,
      activePlanId: 'legacy-1',
      plans: [
        {
          id: 'legacy-1',
          label: 'Leave unlabelled',
          loanFocus: [],
          status: 'active',
          createdAt: 't',
          updatedAt: 't',
          savedLenderIds: [],
        },
      ],
      savedLenders: [],
    }),
  );
  tab.handleLendingAuthIdentity(ACCOUNT_A);
  store.createPlan({ label: 'A plan' });
  const removed = store.archivePlan('missing');
  void removed;
  assert.equal(memory.get('lth:my-lending:v1')?.includes('Leave unlabelled'), true);
  assert.equal(memory.get(`lth:my-lending:v1:user:${ACCOUNT_A}`)?.includes('Leave unlabelled') ?? false, false);
});
