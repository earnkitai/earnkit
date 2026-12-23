import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleFromQuery, offerHandle } from './handle-query';

test('handleFromQuery reads @handles and x.com links', () => {
  assert.equal(handleFromQuery('@Maya_B'), 'Maya_B');
  assert.equal(handleFromQuery('https://x.com/Maya_B?s=20'), 'Maya_B');
  assert.equal(handleFromQuery('twitter.com/maya_b'), 'maya_b');
  assert.equal(handleFromQuery('  maya_b '), 'maya_b');
});

test('handleFromQuery rejects what is not a handle', () => {
  assert.equal(handleFromQuery('dev tools'), null);
  assert.equal(handleFromQuery('waytoolonghandle123'), null);
  assert.equal(handleFromQuery('@'), null);
  assert.equal(handleFromQuery(''), null);
});

test('offerHandle: topic word shows the row, exact match does not', () => {
  assert.deepEqual(offerHandle('crypto', [{ handle: 'a' }]), { handle: 'crypto', exact: false });
  assert.deepEqual(offerHandle('@MAYA', [{ handle: 'maya' }]), { handle: 'maya', exact: true });
  assert.equal(offerHandle('', []), null);
});
