import { test } from 'node:test';
import assert from 'node:assert/strict';
import { UtteranceTracker, normalize, type CommittedLine, type CaptionItem } from '../src/captions';

const IDLE = 2500;

function setup() {
  const out: CommittedLine[] = [];
  const t = new UtteranceTracker({ idleMs: IDLE, onCommit: (l) => out.push(l) });
  return { t, out };
}
const item = (id: string, speaker: string, text: string): CaptionItem => ({ id, speaker, text });

test('normalize strips punctuation and case', () => {
  assert.equal(normalize('Testing, testing 1-2, TESTING.'), 'testing testing 12 testing');
  assert.equal(normalize("  I'm   here!! "), 'im here');
});

test('in-place rewrites of one node commit once, with the final text', () => {
  const { t, out } = setup();
  const sp = 'Sam Naidoo';
  t.update([item('c1', sp, 'Testing testing 1-2')], 0);
  t.update([item('c1', sp, 'Testing, testing 1-2, testing')], 1000);
  t.update([item('c1', sp, 'Testing, testing 1-2, testing, testing.')], 2000);
  t.tick(3000); // only 1 s since last change
  assert.equal(out.length, 0);
  t.tick(2000 + IDLE);
  assert.deepEqual(out.map((l) => l.text), ['Testing, testing 1-2, testing, testing.']);
  assert.equal(out[0].speaker, sp);
  assert.equal(out[0].ts, new Date(0).toISOString());
});

test('same speaker, new block: older stable line commits, newer stays open until idle', () => {
  const { t, out } = setup();
  const sp = 'A';
  t.update([item('c1', sp, 'This is.')], 0);
  t.update([item('c1', sp, 'This is.'), item('c2', sp, "I'm testing agent L")], 2000);
  assert.deepEqual(out.map((l) => l.text), ['This is.']);
  t.update([item('c1', sp, 'This is.'), item('c2', sp, "I'm testing agent L.")], 3000);
  t.tick(3000 + IDLE);
  assert.deepEqual(out.map((l) => l.text), ['This is.', "I'm testing agent L."]);
});

test('speaker change commits the previous speaker immediately', () => {
  const { t, out } = setup();
  t.update([item('c1', 'Alice', 'hello there')], 0);
  t.update([item('c1', 'Alice', 'hello there'), item('c2', 'Bob', 'hi')], 300);
  assert.deepEqual(out, [{ speaker: 'Alice', text: 'hello there', ts: new Date(0).toISOString() }]);
  t.flush();
  assert.deepEqual(out.map((l) => `${l.speaker}:${l.text}`), ['Alice:hello there', 'Bob:hi']);
});

test('punctuation-only rewrite after commit is not emitted again', () => {
  const { t, out } = setup();
  t.update([item('c1', 'A', 'good morning everyone')], 0);
  t.tick(IDLE);
  t.update([item('c1', 'A', 'Good morning, everyone.')], IDLE + 100);
  t.tick(IDLE * 3);
  assert.equal(out.length, 1);
});

test('extension after commit emits only the new words', () => {
  const { t, out } = setup();
  t.update([item('c1', 'A', 'we should ship')], 0);
  t.update([item('c1', 'A', 'we should ship'), item('c2', 'B', 'ok')], 100); // speaker change commits A early
  t.update([item('c1', 'A', 'we should ship it on Friday'), item('c2', 'B', 'ok')], 500);
  t.flush();
  assert.deepEqual(out.map((l) => `${l.speaker}:${l.text}`), ['A:we should ship', 'B:ok', 'A:it on Friday']);
});

test('dedupe: same text in a different node by the same speaker is skipped', () => {
  const { t, out } = setup();
  t.update([item('c1', 'A', 'Can you hear me?')], 0);
  t.tick(IDLE);
  t.update([item('c9', 'A', 'can you hear me')], IDLE + 10);
  t.flush();
  assert.equal(out.length, 1);
});

test('dedupe does not drop the same words from a different speaker', () => {
  const { t, out } = setup();
  t.update([item('c1', 'A', 'yes')], 0);
  t.update([item('c1', 'A', 'yes'), item('c2', 'B', 'yes')], 100);
  t.flush();
  assert.deepEqual(out.map((l) => l.speaker), ['A', 'B']);
});

test('missing speaker falls back to Unknown, and is upgraded if the name arrives later', () => {
  const { t, out } = setup();
  t.update([item('c1', '', 'first words')], 0);
  t.update([item('c2', '', 'second words here')], 10);
  t.update([item('c2', 'Bob', 'second words here')], 20);
  t.flush();
  assert.equal(out[0].speaker, 'Unknown');
  assert.equal(out[1].speaker, 'Bob');
});

test('node reused by the virtual list for unrelated text commits the old line', () => {
  const { t, out } = setup();
  t.update([item('c1', 'A', 'the quick brown fox jumps')], 0);
  t.update([item('c1', 'A', 'completely different sentence now')], 500);
  t.flush();
  assert.deepEqual(out.map((l) => l.text), ['the quick brown fox jumps', 'completely different sentence now']);
});

test('empty text is ignored', () => {
  const { t, out } = setup();
  t.update([item('c1', 'A', '   ')], 0);
  t.flush();
  assert.equal(out.length, 0);
});
