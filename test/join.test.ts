import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseParticipantCount } from '../src/join';

test('participant badge parses plain numbers (observed values "2" and "3")', () => {
  assert.equal(parseParticipantCount('1'), 1);
  assert.equal(parseParticipantCount('3'), 3);
  assert.equal(parseParticipantCount(' 12 '), 12);
});

test('anything that is not a plain number is unreadable (never treated as alone)', () => {
  assert.equal(parseParticipantCount(''), null);
  assert.equal(parseParticipantCount(null), null);
  assert.equal(parseParticipantCount('99+'), null);
  assert.equal(parseParticipantCount('People'), null);
});
