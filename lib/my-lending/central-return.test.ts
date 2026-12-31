import assert from 'node:assert/strict';
import test from 'node:test';
import { myLendingPathWithReturn, safeCentralReturn } from './central-return';

test('Return to My TrustHub accepts only a safe mth_return', () => {
  const safe = 'https://www.asktrusthub.com/my/saved?token=secret#frag';
  assert.equal(safeCentralReturn(safe, 'production'), 'https://www.asktrusthub.com/my/saved');
  assert.equal(safeCentralReturn('https://www.asktrusthub.com/lenders', 'production'), null);
  assert.equal(safeCentralReturn('https://evil.example/my', 'production'), null);
  assert.equal(safeCentralReturn('http://localhost:3000/my', 'production'), null);
  assert.equal(safeCentralReturn('http://localhost:3000/my', 'development'), 'http://localhost:3000/my');
  assert.equal(safeCentralReturn('https://user:pass@www.asktrusthub.com/my', 'production'), null);
  assert.equal(myLendingPathWithReturn('https://asktrusthub.com/my', 'production'), '/my-lending?mth_return=https%3A%2F%2Fasktrusthub.com%2Fmy');
  assert.equal(myLendingPathWithReturn('https://evil.example/my', 'production'), '/my-lending');
});
