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
  matched: 'agent tell',
  ts: '2026-11-23T20:54:08.821Z',
  context: [
    { speaker: 'Kabelo Ndlovu', text: 'We should fix production.', ts: '2026-11-23T20:53:00.000Z' },
    { speaker: 'Nova', text: 'Kabelo said production needs a fix.', ts: '2026-11-23T20:53:30.000Z' },
  ],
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
    assert.match(message, /Sam Naidoo has just asked you out loud .*"what's on the agenda\?"/);
    assert.match(message, /Nova \(you, earlier chat reply\): Kabelo said production needs a fix\./);
    assert.match(message, /never refer to anyone with gendered pronouns/);
    assert.match(message, /no greeting and do not start with or add the asker's name/);
    assert.doesNotMatch(message, /Address the speaker by first name/);
    assert.deepEqual(rest, {
      meeting: 'test',
      speaker: 'Sam Naidoo',
      request: "what's on the agenda?",
      heard: 'agent tell',
      ts: '2026-11-23T20:54:08.821Z',
      context: [
        'Kabelo Ndlovu: We should fix production.',
        'Nova (you, earlier chat reply): Kabelo said production needs a fix.',
      ],
    });
    assert.equal(token, 'secret');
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

test('buildCheckInMessage: new lines, own lines labelled, playbook type, budget and the PASS rule', async () => {
  const { buildCheckInMessage } = await import('../src/handler');
  const ts = '2026-11-24T14:10:00Z';
  const msg = buildCheckInMessage(
    {
      minutesIn: 9,
      context: [{ speaker: 'Thandi', text: 'We have three sites.', ts }],
      newLines: [
        { speaker: 'Sipho', text: 'Mostly WhatsApp.', ts },
        { speaker: 'Nova', text: 'Who signs off?', ts },
      ],
      asked: ['Who signs off?'],
      noted: ['How many bookings a month?'],
      remaining: 2,
    },
    'Nova',
    'brs',
  );
  assert.match(msg, /Nobody has asked you anything: this is a routine check about 9 minutes in/);
  assert.match(msg, /Thandi: We have three sites\./);
  assert.match(msg, /Sipho: Mostly WhatsApp\.\nNova \(you, in chat\): Who signs off\?/);
  assert.match(msg, /write a BRS .* type "brs"/);
  assert.match(msg, /- Who signs off\?/);
  assert.match(msg, /at most 2 more/);
  assert.match(msg, /reply with exactly: PASS/);
  assert.match(msg, /meeting is still going/);
  assert.match(msg, /noted at earlier checks[\s\S]*- How many bookings a month\?/);
  assert.match(msg, /NOTE: <a question/);
  assert.match(msg, /ASK: <the one question/);
  const unknown = buildCheckInMessage({ minutesIn: 6, context: [], newLines: [{ speaker: 'A', text: 'x', ts }], asked: [], noted: [], remaining: 3 }, 'Nova');
  assert.match(unknown, /type "proposal" or "brs" accordingly/);
  assert.match(unknown, /not asked anything on your own yet/);
  assert.match(unknown, /no noted questions/);
});
