import assert from 'node:assert/strict';
import test from 'node:test';
import { dashboardDataChoice } from './dashboard-viewer';

const ACCOUNT_A = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_B = '22222222-2222-4222-8222-222222222222';

test('dashboard shows a payload only for the signed-in account', () => {
  const choice = dashboardDataChoice({
    dataUserId: ACCOUNT_A,
    userId: ACCOUNT_B,
    initialDataUserId: ACCOUNT_A,
    previousUserId: ACCOUNT_A,
    retryToken: 4,
  });
  assert.equal(choice.showUserId, null);
  assert.equal(choice.skipFetch, false);
  assert.equal(choice.clearSelection, true);
  const owned = dashboardDataChoice({
    dataUserId: ACCOUNT_B,
    userId: ACCOUNT_B,
    initialDataUserId: ACCOUNT_A,
    previousUserId: ACCOUNT_B,
  });
  assert.equal(owned.showUserId, ACCOUNT_B);
  assert.equal(owned.skipFetch, true);
  assert.equal(owned.clearSelection, false);
});
