import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectWake, levenshtein, WakeListener, type WakeConfig, type WakeRequest } from '../src/wake';
import type { CommittedLine } from '../src/captions';

const cfg: WakeConfig = {
  words: ['agentel'],
  variants: ['agent l', 'agent el', 'agent tell', 'agent hell', 'agentil', 'jentel', 'gentel'],
  maxDistance: 1,
  requireStart: true,
  fillers: ['hey', 'hi', 'ok', 'okay', 'so', 'um', 'uh'],
  maxLeadWords: 1,
};

test('levenshtein basics', () => {
  assert.equal(levenshtein('agentel', 'agentel'), 0);
  assert.equal(levenshtein('agentl', 'agentel'), 1);
  assert.equal(levenshtein('agent', 'agentel'), 2);
});

test('triggers on the wake word and a known mis-hearing', () => {
  assert.deepEqual(detectWake("Agentel, what's on the agenda?", cfg), { matched: 'Agentel', rest: "what's on the agenda?" });
  assert.deepEqual(detectWake("Agent L what's on the agenda?", cfg), { matched: 'Agent L', rest: "what's on the agenda?" });
  assert.deepEqual(detectWake('Hey Agentel, summarise the call.', cfg), { matched: 'Agentel', rest: 'summarise the call.' });
  assert.deepEqual(detectWake('Agent tell, who spoke last?', cfg), { matched: 'Agent tell', rest: 'who spoke last?' });
  assert.deepEqual(detectWake('Agentil. Take a note.', cfg), { matched: 'Agentil', rest: 'Take a note.' });
});

test('captions of "Hey Agentel ..."', () => {
  assert.deepEqual(detectWake('Hey, agent. Tell do you have any other questions before we close off?', cfg), {
    matched: 'agent. Tell',
    rest: 'do you have any other questions before we close off?',
  });
  assert.deepEqual(detectWake('Hey agent tell.', cfg), { matched: 'agent tell', rest: '' });
  assert.deepEqual(detectWake('Very agental. Do you have any other questions before we close off?', cfg), {
    matched: 'agental',
    rest: 'Do you have any other questions before we close off?',
  });
  assert.equal(detectWake('But hey, get rude.', cfg), null);
});

test('captions with the wake word mid-line, at the end of a question, and "Jentel"', () => {
  assert.deepEqual(detectWake('If this thing will work. Hey, agent, tell how are you this morning?', cfg), {
    matched: 'agent, tell',
    rest: 'how are you this morning?',
  });
  assert.deepEqual(detectWake('Shall we begin agentel?', cfg), { matched: 'agentel', rest: 'Shall we begin?' });
  assert.deepEqual(detectWake('Shall we begin, Agentel?', cfg), { matched: 'Agentel', rest: 'Shall we begin?' });
  assert.deepEqual(detectWake('Hey, Jentel, shall we begin?', cfg), { matched: 'Jentel', rest: 'shall we begin?' });
  assert.deepEqual(detectWake('Hey, agent. Tell shall we begin?', cfg), { matched: 'agent. Tell', rest: 'shall we begin?' });
});

test('mid-line and end-of-question rules keep rejecting mentions', () => {
  assert.equal(detectWake("I'm testing agent L.", cfg), null);
  assert.equal(detectWake('That is done. I was testing agent L earlier.', cfg), null);
  assert.deepEqual(detectWake('Agentel?', cfg), { matched: 'Agentel', rest: '' });
  assert.equal(detectWake('We tested it. Then agents took over.', cfg), null);
});

test('Nova: short wake word must match exactly', () => {
  const nova: WakeConfig = { ...cfg, words: ['nova'], variants: [] };
  assert.deepEqual(detectWake('Hey Nova, summarise the last five minutes.', nova), {
    matched: 'Nova',
    rest: 'summarise the last five minutes.',
  });
  assert.deepEqual(detectWake('Nova what is on the agenda?', nova), { matched: 'Nova', rest: 'what is on the agenda?' });
  assert.deepEqual(detectWake('Shall we begin, Nova?', nova), { matched: 'Nova', rest: 'Shall we begin?' });
  assert.deepEqual(detectWake('That works. Nova, take a note.', nova), { matched: 'Nova', rest: 'take a note.' });
  assert.equal(detectWake('Now, a quick update from the team.', nova), null);
  assert.equal(detectWake('Novo Nordisk called.', nova), null);
  assert.equal(detectWake('Nora, can you share your screen?', nova), null);
  assert.equal(detectWake('We moved it to the Nova Scotia office.', nova), null);
});

test('one lead-in word is allowed, two are not', () => {
  assert.notEqual(detectWake('So Agentel, recap please', cfg), null);
  assert.notEqual(detectWake('Right, Agentel, recap please', cfg), null);
  assert.equal(detectWake('Right now Agentel recap please', cfg), null);
  assert.equal(detectWake('Right, Agentel', { ...cfg, maxLeadWords: 0 }), null);
});

test('does not trigger mid-sentence or on near words ', () => {
  assert.equal(detectWake("I'm testing agent L", cfg), null);
  assert.equal(detectWake("I'm testing agent L.", cfg), null);
  assert.equal(detectWake('just put agents in this thing then GGG is not working', cfg), null);
  assert.equal(detectWake('Agent Smith said no.', cfg), null);
  assert.equal(detectWake('Agents are everywhere.', cfg), null);
  assert.equal(detectWake('Urgent, tell me later.', cfg), null);
  assert.equal(detectWake('', cfg), null);
});

test('mid-sentence matching works when requireStart is off', () => {
  const loose = { ...cfg, requireStart: false };
  assert.deepEqual(detectWake("I'm testing agent L now", loose), { matched: 'agent L', rest: 'now' });
});

test('wake word alone gives an empty request', () => {
  assert.deepEqual(detectWake('Agentel.', cfg), { matched: 'Agentel', rest: '' });
});

// Listener

function listener(extra: Partial<ConstructorParameters<typeof WakeListener>[0]> = {}) {
  const out: WakeRequest[] = [];
  const l = new WakeListener({
    ...cfg,
    followMs: 4000,
    emptyWaitMs: 8000,
    cooldownMs: 5000,
    contextLines: 3,
    maxContextLines: 10,
    allowSpeakers: [],
    onRequest: (r) => out.push(r),
    ...extra,
  });
  return { l, out };
}
const line = (speaker: string, text: string, ts = '2026-11-23T19:00:00.000Z'): CommittedLine => ({ speaker, text, ts });

test('request is emitted after the speaker stops', () => {
  const { l, out } = listener();
  l.onLine(line('A', "Agentel, what's on the agenda?"), 0);
  l.tick(3000);
  assert.equal(out.length, 0);
  l.tick(4100);
  assert.equal(out.length, 1);
  assert.equal(out[0].request, "what's on the agenda?");
  assert.equal(out[0].speaker, 'A');
});

test('follow-on lines from the same speaker join the request (pause-split lines)', () => {
  const { l, out } = listener();
  l.onLine(line('A', 'Agentel, summarise'), 0);
  l.onLine(line('A', 'the last five minutes'), 3000);
  l.tick(7500);
  assert.equal(out[0].request, 'summarise the last five minutes');
});

test('another speaker ends the request immediately', () => {
  const { l, out } = listener();
  l.onLine(line('A', 'Agentel, take a note'), 0);
  l.onLine(line('B', 'yes please'), 500);
  assert.equal(out.length, 1);
  assert.equal(out[0].request, 'take a note');
});

test('wake word alone waits for the next line', () => {
  const { l, out } = listener();
  l.onLine(line('A', 'Agentel.'), 0);
  l.onLine(line('A', 'What did Kabelo say about production?'), 6000);
  l.tick(11000);
  assert.equal(out[0].request, 'What did Kabelo say about production?');
});

test('wake word alone with nothing after is still sent: "Nova?" after a misheard question', () => {
  const { l, out } = listener();
  l.onLine(line('A', 'Noah, can you summarise what I just said?'), 0);
  l.onLine(line('A', 'Agentel?'), 20_000);
  l.tick(29_000);
  assert.equal(out.length, 1);
  assert.equal(out[0].request, '');
  assert.equal(out[0].utterance, 'Agentel?');
  assert.deepEqual(out[0].context.map((c) => c.text), ['Noah, can you summarise what I just said?']);
});

test('the whole utterance is sent, wherever the name is', () => {
  const loose = listener({ requireStart: false });
  loose.l.onLine(line('A', 'Does that answer your question, Agentel?'), 0);
  loose.l.onLine(line('B', 'I think so'), 500);
  assert.equal(loose.out.length, 1);
  assert.equal(loose.out[0].utterance, 'Does that answer your question, Agentel?');
  loose.l.onLine(line('C', 'So Agentel will send the notes after'), 10_000);
  loose.l.onLine(line('C', 'and then we meet Friday.'), 12_000);
  loose.l.flush();
  assert.equal(loose.out[1].utterance, 'So Agentel will send the notes after and then we meet Friday.');
});

test('context holds the lines before the wake word', () => {
  const { l, out } = listener();
  l.onLine(line('B', 'one'), 0);
  l.onLine(line('B', 'two'), 10);
  l.onLine(line('A', 'Agentel, recap'), 20);
  l.flush();
  assert.deepEqual(out[0].context.map((c) => c.text), ['one', 'two']);
});

test("the bot's own replies added with addContext appear in the next request's context", () => {
  const { l, out } = listener();
  l.onLine(line('A', 'Agentel, summarise'), 0);
  l.flush();
  l.addContext(line('Nova', 'So far: greetings only.'));
  l.addContext(line('Nova', 'Agentel here, ready.'));
  l.onLine(line('A', 'Agentel, expand on that'), 10_000);
  l.flush();
  assert.equal(out.length, 1 + 1);
  assert.deepEqual(out[1].context.map((c) => `${c.speaker}: ${c.text}`).slice(-2), [
    'Nova: So far: greetings only.',
    'Nova: Agentel here, ready.',
  ]);
});

test('each request carries everything since the previous request', () => {
  const { l, out } = listener(); // contextLines 3, maxContextLines 10
  for (let i = 1; i <= 5; i++) l.onLine(line('B', `early ${i}`), i);
  l.onLine(line('A', 'Agentel, recap so far'), 100);
  l.flush();
  assert.equal(out[0].contextSince, 'start');
  assert.deepEqual(out[0].context.map((c) => c.text), ['early 1', 'early 2', 'early 3', 'early 4', 'early 5']);
  for (let i = 1; i <= 8; i++) l.onLine(line('B', `middle ${i}`), 1000 + i);
  l.onLine(line('A', 'Agentel, and now?'), 20_000);
  l.flush();
  assert.equal(out[1].contextSince, 'previous');
  assert.equal(out[1].omitted, 0);
  assert.deepEqual(out[1].context.map((c) => c.text), Array.from({ length: 8 }, (_, i) => `middle ${i + 1}`));
});

test('at least contextLines go with every request, even right after the previous one', () => {
  const { l, out } = listener(); // contextLines 3
  l.onLine(line('B', 'one'), 0);
  l.onLine(line('B', 'two'), 10);
  l.onLine(line('A', 'Agentel, first'), 20);
  l.onLine(line('B', 'three'), 30);
  l.onLine(line('C', 'Agentel, second'), 40);
  l.flush();
  assert.deepEqual(out[1].context.map((c) => c.text), ['two', 'Agentel, first', 'three']);
});

test('a long stretch is capped at maxContextLines and says how much was left out', () => {
  const { l, out } = listener(); // maxContextLines 10
  for (let i = 1; i <= 25; i++) l.onLine(line('B', `line ${i}`), i);
  l.onLine(line('A', 'Agentel, what did we decide?'), 100);
  l.flush();
  assert.equal(out[0].context.length, 10);
  assert.equal(out[0].context[0].text, 'line 16');
  assert.equal(out[0].omitted, 15);
});

test('a mention Nova stays silent on still counts: the next request starts after it', () => {
  const { l, out } = listener({ requireStart: false, contextLines: 0 });
  l.onLine(line('B', 'before'), 0);
  l.onLine(line('A', 'So Agentel will send the notes'), 10);
  l.onLine(line('B', 'after'), 20);
  l.onLine(line('A', 'Agentel, summarise'), 10_000);
  l.flush();
  assert.equal(out.length, 2);
  assert.deepEqual(out[1].context.map((c) => c.text), ['after']);
});

test('a wake ignored by the cooldown does not move the starting point', () => {
  const { l, out } = listener({ contextLines: 0 });
  l.onLine(line('A', 'Agentel, first'), 0);
  l.onLine(line('B', 'x'), 100);
  l.onLine(line('A', 'Agentel, ignored'), 2000);
  l.onLine(line('B', 'y'), 3000);
  l.onLine(line('A', 'Agentel, second'), 10_000);
  l.flush();
  assert.deepEqual(out.map((r) => r.request), ['first', 'second']);
  assert.deepEqual(out[1].context.map((c) => c.text), ['x', 'Agentel, ignored', 'y']);
});

test('cooldown ignores a repeat wake from the same speaker', () => {
  const { l, out } = listener();
  l.onLine(line('A', 'Agentel, first'), 0);
  l.onLine(line('B', 'ok'), 100);
  l.onLine(line('A', 'Agentel, second'), 2000);
  l.flush();
  assert.deepEqual(out.map((r) => r.request), ['first']);
});

test('allow-list limits who can trigger', () => {
  const { l, out } = listener({ allowSpeakers: ['Sam Naidoo'] });
  l.onLine(line('Kabelo Ndlovu', 'Agentel, do this'), 0);
  l.onLine(line('Sam Naidoo', 'Agentel, do that'), 100);
  l.flush();
  assert.deepEqual(out.map((r) => r.request), ['do that']);
});
