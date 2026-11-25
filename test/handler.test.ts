import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { N8nHandler, parseReply, type N8nPayload } from '../src/handler';
import type { WakeRequest } from '../src/wake';

test('parseReply accepts the shapes n8n can return', () => {
  assert.equal(parseReply('{"reply":"Hi there"}'), 'Hi there');
  assert.equal(parseReply('[{"reply":"From items"}]'), 'From items');
  assert.equal(parseReply('{"output":"Agent node output"}'), 'Agent node output');
  assert.equal(parseReply('plain text answer'), 'plain text answer');
  assert.equal(parseReply(''), '');
  assert.equal(parseReply('{"reply":""}'), '');
});

const req: WakeRequest = {
  speaker: 'Sam Naidoo',
  request: "what's on the agenda?",
  utterance: "Agent tell, what's on the agenda?",
  matched: 'agent tell',
  ts: '2026-11-23T20:54:08.821Z',
  context: [
    { speaker: 'Kabelo Ndlovu', text: 'We should fix production.', ts: '2026-11-23T20:53:00.000Z' },
    { speaker: 'Nova', text: 'Kabelo said production needs a fix.', ts: '2026-11-23T20:53:30.000Z' },
  ],
  contextSince: 'start',
  omitted: 0,
};

async function withServer(handler: (body: N8nPayload, raw: IncomingMessage) => [number, string, number?]) {
  const server = createServer((r, res) => {
    let data = '';
    r.on('data', (c) => (data += c));
    r.on('end', () => {
      const [status, body, delay] = handler(JSON.parse(data), r);
      setTimeout(() => res.writeHead(status, { 'content-type': 'application/json' }).end(body), delay ?? 0);
    });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/webhook/agentel`;
  return { url, close: () => new Promise<void>((ok) => server.close(() => ok())) };
}

test('N8nHandler posts the payload and returns the reply', async () => {
  let seen: N8nPayload | null = null;
  let token: string | undefined;
  const s = await withServer((body, raw) => {
    seen = body;
    token = raw.headers['x-bot-token'] as string | undefined;
    return [200, '{"reply":"Item 1 is the production fix."}'];
  });
  try {
    const h = new N8nHandler({ url: s.url, token: 'secret', timeoutMs: 5000, meeting: 'test', botName: 'Nova' });
    assert.equal(await h.handle(req), 'Item 1 is the production fix.');
    const { message, ...rest } = seen as unknown as N8nPayload;
    assert.match(message, /Sam Naidoo said: "Agent tell, what's on the agenda\?"/);
    assert.match(message, /may or may not be addressed to you/);
    assert.match(message, /If they only said your name .*misheard \(for example as "Noah"\)/);
    assert.match(message, /\{"reply": false, "message": ""\} if it was not meant for you/);
    assert.match(message, /Nova \(you, earlier chat reply\): Kabelo said production needs a fix\./);
    assert.match(message, /never refer to anyone with gendered pronouns/);
    assert.match(message, /no greeting, and do not start with or add the asker's name/);
    assert.doesNotMatch(message, /Address the speaker by first name/);
    assert.deepEqual(rest, {
      meeting: 'test',
      speaker: 'Sam Naidoo',
      request: "what's on the agenda?",
      said: "Agent tell, what's on the agenda?",
      heard: 'agent tell',
      ts: '2026-11-23T20:54:08.821Z',
      context: [
        'Kabelo Ndlovu: We should fix production.',
        'Nova (you, earlier chat reply): Kabelo said production needs a fix.',
      ],
      contextSince: 'start',
      omitted: 0,
    });
    assert.match(message, /Meeting transcript so far, from live captions/);
    assert.doesNotMatch(message, /were too many to include/);
    assert.equal(token, 'secret');
  } finally {
    await s.close();
  }
});

test('later requests say the transcript runs from the previous request, and what the cap left out', async () => {
  const { buildAgentMessage } = await import('../src/handler');
  const base = { meeting: 'm', speaker: 'A', request: 'and now?', said: 'Nova, and now?', heard: 'Nova', ts: 't', context: ['B: hi'] };
  const later = buildAgentMessage({ ...base, contextSince: 'previous', omitted: 0 });
  assert.match(later, /since your previous request in this meeting.*earlier parts of the meeting are in this conversation above/);
  assert.doesNotMatch(later, /too many to include/);
  const capped = buildAgentMessage({ ...base, contextSince: 'previous', omitted: 42 });
  assert.match(capped, /\(42 earlier lines since your previous request were too many to include; you have not seen them\.\)/);
});

test('parseAgentReply: the structured decision, the same JSON inside text or fences, and plain text', async () => {
  const { parseAgentReply } = await import('../src/handler');
  assert.deepEqual(parseAgentReply('{"reply":true,"message":"Yes, that covers it."}'), { reply: true, message: 'Yes, that covers it.' });
  assert.deepEqual(parseAgentReply('{"reply":false,"message":""}'), { reply: false, message: '' });
  assert.deepEqual(parseAgentReply('[{"reply":false,"message":""}]'), { reply: false, message: '' });
  assert.deepEqual(parseAgentReply('{"reply":true,"message":"  "}'), { reply: false, message: '' });
  assert.deepEqual(parseAgentReply('{"output":"```json\\n{\\"reply\\": false, \\"message\\": \\"\\"}\\n```"}'), { reply: false, message: '' });
  assert.deepEqual(parseAgentReply('{"output":"{\\"reply\\": true, \\"message\\": \\"Done.\\"}"}'), { reply: true, message: 'Done.' });
  assert.deepEqual(parseAgentReply('{"reply":"Item 1 is the fix."}'), { reply: true, message: 'Item 1 is the fix.' });
  assert.deepEqual(parseAgentReply('plain answer'), { reply: true, message: 'plain answer' });
  assert.deepEqual(parseAgentReply(''), { reply: false, message: '' });
});

test('N8nHandler posts nothing when Nova decides the mention was not for it', async () => {
  const s = await withServer(() => [200, '{"reply":false,"message":""}']);
  try {
    const h = new N8nHandler({ url: s.url, token: '', timeoutMs: 5000, meeting: 'test', botName: 'Nova' });
    assert.equal(await h.handle({ ...req, request: 'will send the notes', utterance: 'So Nova will send the notes' }), null);
  } finally {
    await s.close();
  }
});

test('N8nHandler failures carry a note for the chat', async () => {
  const s = await withServer(() => [500, '{"message":"boom"}']);
  try {
    const h = new N8nHandler({ url: s.url, token: '', timeoutMs: 5000, meeting: 'test', botName: 'Nova' });
    await assert.rejects(h.handle(req), (e: Error & { userNote?: string }) => {
      assert.match(e.message, /HTTP 500/);
      assert.match(e.userNote ?? '', /couldn't get an answer/);
      return true;
    });
  } finally {
    await s.close();
  }
});

test('N8nHandler times out', async () => {
  const s = await withServer(() => [200, '{"reply":"late"}', 1500]);
  try {
    const h = new N8nHandler({ url: s.url, token: '', timeoutMs: 300, meeting: 'test', botName: 'Nova' });
    await assert.rejects(h.handle(req), /no answer within 0.3s/);
  } finally {
    await s.close();
  }
});

test('toPlainChat strips Markdown that Teams chat would show literally', async () => {
  const { toPlainChat } = await import('../src/handler');
  assert.equal(
    toPlainChat('- **Current process (Sipho):** members book by WhatsApp.\n- **Volume:** about 620 bookings.'),
    '- Current process (Sipho): members book by WhatsApp.\n- Volume: about 620 bookings.',
  );
  assert.equal(toPlainChat('## Summary\n* one\n+ two\n1. three'), 'Summary\n- one\n- two\n1. three');
  assert.equal(toPlainChat('Use `Sage` and __Yoco__, see [the brief](https://example.com/b).'), 'Use Sage and Yoco, see the brief (https://example.com/b).');
  assert.equal(toPlainChat('It is *really* needed.'), 'It is really needed.');
  assert.equal(toPlainChat('2 * 3 = 6, file_name_here, 15% no-shows, R250k-R400k.'), '2 * 3 = 6, file_name_here, 15% no-shows, R250k-R400k.');
  assert.equal(toPlainChat('Plain sentence.'), 'Plain sentence.');
});
