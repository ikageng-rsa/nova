import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MeetingListener, parseCheckInReply, type CheckIn, type ListenOptions } from '../src/listen';

const OPTS: ListenOptions = { enabled: true, firstAfterMs: 300_000, intervalMs: 90_000, pauseMs: 5_000, maxQuestions: 3, minGapMs: 180_000, contextLines: 5 };
const T0 = 1_000_000;
const sec = (s: number) => T0 + s * 1000;
const line = (s: number, text = `line at ${s}`) => ({ speaker: 'A', text, ts: new Date(sec(s)).toISOString() });

function setup(replies: Array<string | null | Error>, opts: Partial<ListenOptions> = {}) {
  const calls: CheckIn[] = [];
  const posted: string[] = [];
  const l = new MeetingListener({ ...OPTS, ...opts }, T0, async (c) => {
    calls.push(c);
    const r = replies.shift() ?? 'PASS';
    if (r instanceof Error) throw r;
    return r;
  }, (q) => posted.push(q));
  return { l, calls, posted };
}

test('replies: PASS or nothing is quiet; NOTE lines are kept; at most one ASK, cleaned of Markdown', () => {
  for (const quiet of ['PASS', ' pass. ', 'Pass - nothing missing', '', null, '"PASS"', 'Nothing to add here.']) {
    assert.deepEqual(parseCheckInReply(quiet), { ask: null, notes: [] }, String(quiet));
  }
  assert.deepEqual(parseCheckInReply('NOTE: Who signs off?\nNOTE: What is the budget?'), { ask: null, notes: ['Who signs off?', 'What is the budget?'] });
  assert.deepEqual(parseCheckInReply('NOTE: What is the budget?\nASK: **Who** signs off?\nASK: A second ask'), { ask: 'Who signs off?', notes: ['What is the budget?'] });
  assert.deepEqual(parseCheckInReply('- note: lowercase works'), { ask: null, notes: ['lowercase works'] });
  assert.deepEqual(parseCheckInReply('Who approves the budget?'), { ask: 'Who approves the budget?', notes: [] });
});

test('noted questions are carried to the next check-in and replaced by what Nova returns', async () => {
  const { l, calls, posted } = setup(['NOTE: Who signs off?\nNOTE: What volumes?', 'NOTE: Who signs off?', 'ASK: Who signs off?']);
  l.onLine(line(300), sec(300));
  await l.tick(sec(310));
  assert.deepEqual(l.noted, ['Who signs off?', 'What volumes?']);
  assert.equal(posted.length, 0, 'noted, not asked');
  l.onLine(line(400, 'About 600 bookings a month'), sec(400));
  await l.tick(sec(410));
  assert.deepEqual(calls[1].noted, ['Who signs off?', 'What volumes?']);
  assert.deepEqual(l.noted, ['Who signs off?'], 'answered one dropped');
  l.onLine(line(500), sec(500));
  await l.tick(sec(510));
  assert.deepEqual(posted, ['Who signs off?']);
  assert.deepEqual(l.noted, []);
});

test('no check-ins in the first five minutes, while someone is speaking, or with nothing new', async () => {
  const { l, calls } = setup([]);
  l.onLine(line(60), sec(60));
  await l.tick(sec(120));
  assert.equal(l.blockedBecause(sec(120)), 'too early in the meeting');
  l.onLine(line(301), sec(301));
  assert.equal(l.blockedBecause(sec(303)), 'someone is speaking');
  await l.tick(sec(303));
  assert.equal(calls.length, 0);
  await l.tick(sec(310));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].newLines.length, 2, 'everything since the start');
  assert.equal(l.blockedBecause(sec(500)), 'nothing new');
});

test('check-ins are at least the interval apart and only send what is new, with context', async () => {
  const { l, calls } = setup([]);
  for (let s = 0; s <= 300; s += 30) l.onLine(line(s), sec(s));
  await l.tick(sec(310));
  l.onLine(line(320), sec(320));
  await l.tick(sec(330));
  assert.equal(calls.length, 1, 'too soon for a second check-in');
  await l.tick(sec(401));
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].newLines.map((x) => x.text), ['line at 320']);
  assert.equal(calls[1].context.length, 5);
  assert.equal(l.stats.passes, 2);
});

test('a question is posted, remembered, and spaced out; the budget stops further check-ins', async () => {
  const { l, calls, posted } = setup(['ASK: Who signs off on the budget?', 'ASK: Is there a deadline?', 'ASK: What systems stay?', 'ASK: Never asked']);
  let s = 300;
  const step = async (gap: number) => {
    s += gap;
    l.onLine(line(s), sec(s));
    await l.tick(sec(s + 6));
  };
  await step(1);
  assert.deepEqual(posted, ['Who signs off on the budget?']);
  await step(100);
  assert.equal(posted.length, 1, 'within the 3-minute gap after a question');
  await step(100);
  assert.equal(posted.length, 2);
  assert.deepEqual(calls.at(-1)!.asked, ['Who signs off on the budget?']);
  assert.equal(calls.at(-1)!.remaining, 2);
  await step(200);
  assert.equal(posted.length, 3);
  await step(200);
  assert.equal(l.blockedBecause(sec(s + 6)), 'question budget used');
  assert.equal(calls.length, 3);
});

test("Nova's own lines are context, not a reason to check in; holding pauses check-ins", async () => {
  const { l, calls } = setup([]);
  l.onLine(line(300), sec(300));
  await l.tick(sec(310));
  l.addOwnLine({ speaker: 'Nova', text: 'An answer', ts: new Date(sec(320)).toISOString() });
  assert.equal(l.blockedBecause(sec(500)), 'nothing new');
  l.onLine(line(510), sec(510));
  const release = l.hold();
  assert.equal(l.blockedBecause(sec(520)), 'answering a request');
  release();
  await l.tick(sec(520));
  assert.equal(calls.length, 2);
});

test('a failed check-in is counted and does not stop later ones', async () => {
  const { l, calls } = setup([new Error('n8n down')]);
  l.onLine(line(300), sec(300));
  await l.tick(sec(310));
  assert.equal(l.stats.errors, 1);
  l.onLine(line(410), sec(410));
  await l.tick(sec(420));
  assert.equal(calls.length, 2);
});

test('off means never', async () => {
  const { l, calls } = setup([], { enabled: false });
  l.onLine(line(400), sec(400));
  await l.tick(sec(500));
  assert.equal(calls.length, 0);
});
