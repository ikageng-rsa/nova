import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createJoinServer, parseJoinBody, type SessionLike } from '../src/server';
import { reportSessionEnded, type MeetingMeta, type SessionInfo, type SessionResult } from '../src/session';

const quiet = { info() {}, warn() {} };
const LINK = 'https://teams.microsoft.com/meet/123?p=abc';

class FakeSession implements SessionLike {
  static n = 0;
  readonly id = `s${++FakeSession.n}`;
  stopped: string | null = null;
  private release: () => void = () => {};
  constructor(readonly meta: MeetingMeta) {}
  info(): SessionInfo {
    return { sessionId: this.id, status: this.stopped ? 'ended' : 'in_meeting', meeting: this.meta, startedAt: 'now', lines: 0 };
  }
  stop(why: string) {
    this.stopped = why;
    this.release();
  }
  async run(): Promise<SessionResult> {
    await new Promise<void>((r) => (this.release = r));
    return {
      sessionId: this.id,
      eventId: this.meta.eventId,
      meetingUrl: this.meta.meetingUrl,
      botName: 'Nova',
      joined: true,
      endReason: 'STOP',
      startedAt: '2026-11-24T08:00:00.000Z',
      endedAt: '2026-11-24T09:00:00.000Z',
      transcript: [{ speaker: 'A', text: 'hello', ts: '2026-11-24T08:01:00.000Z' }],
      wakeRequests: 0,
    };
  }
}

async function startService(opts: Partial<Parameters<typeof createJoinServer>[0]> = {}) {
  const created: FakeSession[] = [];
  const ended: SessionResult[] = [];
  const svc = createJoinServer({
    token: '',
    maxSessions: 2,
    createSession: (meta) => {
      const s = new FakeSession(meta);
      created.push(s);
      return s;
    },
    onEnded: async (r) => void ended.push(r),
    log: quiet,
    ...opts,
  });
  await new Promise<void>((ok) => svc.server.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${(svc.server.address() as AddressInfo).port}`;
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const close = async () => {
    await svc.stopAll('test end');
    await new Promise<void>((ok) => svc.server.close(() => ok()));
  };
  return { svc, call, close, created, ended };
}

test('parseJoinBody keeps only meetingUrl and eventId, and validates the link', () => {
  assert.deepEqual(parseJoinBody({ meetingUrl: LINK, eventId: 'evt-1', subject: 'ignored', attendees: [{}] }), {
    meetingUrl: LINK,
    eventId: 'evt-1',
  });
  assert.equal(parseJoinBody({}), 'meetingUrl is required');
  assert.match(parseJoinBody({ meetingUrl: 'https://evil.example.com/meet/1' }) as string, /Teams link/);
  assert.match(parseJoinBody({ meetingUrl: 'http://teams.microsoft.com/meet/1' }) as string, /Teams link/);
  assert.deepEqual(parseJoinBody({ meetingUrl: 'https://teams.live.com/meet/9' }), { meetingUrl: 'https://teams.live.com/meet/9', eventId: undefined });
});

test('POST /join starts a session; the same event is not joined twice; leave ends it and reports', async () => {
  const t = await startService();
  try {
    const first = await t.call('POST', '/join', { meetingUrl: LINK, eventId: 'evt-1' });
    assert.equal(first.status, 202);
    const again = await t.call('POST', '/join', { meetingUrl: 'https://teams.microsoft.com/meet/999', eventId: 'evt-1' });
    assert.deepEqual(again, { status: 200, body: { sessionId: first.body.sessionId, existing: true } });
    assert.equal(t.created.length, 1);

    const list = await t.call('GET', '/sessions');
    assert.equal((list.body.active as unknown[]).length, 1);

    const leave = await t.call('POST', `/sessions/${first.body.sessionId}/leave`);
    assert.equal(leave.status, 202);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(t.created[0].stopped, 'leave requested over HTTP');
    assert.equal(t.ended.length, 1);
    assert.equal(t.ended[0].eventId, 'evt-1');
    const after = await t.call('GET', '/sessions');
    assert.equal((after.body.active as unknown[]).length, 0);
    assert.equal((after.body.recent as unknown[]).length, 1);
  } finally {
    await t.close();
  }
});

test('MAX_SESSIONS is enforced', async () => {
  const t = await startService({ maxSessions: 1 });
  try {
    assert.equal((await t.call('POST', '/join', { meetingUrl: LINK })).status, 202);
    const busy = await t.call('POST', '/join', { meetingUrl: 'https://teams.microsoft.com/meet/456' });
    assert.equal(busy.status, 429);
  } finally {
    await t.close();
  }
});

test('token is required when set; /health stays open', async () => {
  const t = await startService({ token: 's3cret' });
  try {
    assert.equal((await t.call('GET', '/health')).status, 200);
    assert.equal((await t.call('POST', '/join', { meetingUrl: LINK })).status, 401);
    assert.equal((await t.call('POST', '/join', { meetingUrl: LINK }, { authorization: 'Bearer s3cret' })).status, 202);
    assert.equal((await t.call('GET', '/sessions', undefined, { 'x-bot-token': 's3cret' })).status, 200);
  } finally {
    await t.close();
  }
});

test('POST /render-docx returns the rendered file', async () => {
  const t = await startService({
    renderDocx: async (md, meta) => Buffer.from(`DOCX:${meta.title}:${meta.version ?? '-'}:${md}`),
  });
  try {
    const port = (t.svc.server.address() as AddressInfo).port;
    const res = await fetch(`http://127.0.0.1:${port}/render-docx`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'BRS: Acme', markdown: '# Hi', version: '1.0.0' }),
    });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /wordprocessingml/);
    assert.match(res.headers.get('content-disposition') ?? '', /filename="BRS Acme\.docx"/);
    assert.equal(await res.text(), 'DOCX:BRS: Acme:1.0.0:# Hi');
    assert.equal((await t.call('POST', '/render-docx', { title: 'x' })).status, 400);
  } finally {
    await t.close();
  }
});

test('GET /playbooks/:type returns the playbook text, 404 when unknown, and needs the token', async () => {
  const t = await startService({ token: 'secret', playbook: (type) => (type === 'brs' ? '# Playbook: BRS' : null) });
  try {
    const port = (t.svc.server.address() as AddressInfo).port;
    const get = (path: string, headers: Record<string, string> = {}) => fetch(`http://127.0.0.1:${port}${path}`, { headers });
    const ok = await get('/playbooks/brs', { 'x-bot-token': 'secret' });
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get('content-type') ?? '', /text\/markdown/);
    assert.equal(await ok.text(), '# Playbook: BRS');
    assert.equal((await get('/playbooks/nope', { 'x-bot-token': 'secret' })).status, 404);
    assert.equal((await get('/playbooks/brs')).status, 401);
  } finally {
    await t.close();
  }
});

test('bad JSON and unknown routes get clean errors', async () => {
  const t = await startService();
  try {
    const port = (t.svc.server.address() as AddressInfo).port;
    const res = await fetch(`http://127.0.0.1:${port}/join`, { method: 'POST', body: '{not json' });
    assert.equal(res.status, 400);
    assert.equal((await t.call('GET', '/nope')).status, 404);
    assert.equal((await t.call('POST', '/sessions/zzz/leave')).status, 404);
  } finally {
    await t.close();
  }
});

test('reportSessionEnded posts the result and retries until n8n accepts', async () => {
  let calls = 0;
  let got: SessionResult | null = null;
  const n8n = createServer((req, res) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => {
      calls++;
      if (calls === 1) return res.writeHead(500).end('busy');
      got = JSON.parse(data);
      res.writeHead(200).end('{}');
    });
  });
  await new Promise<void>((ok) => n8n.listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${(n8n.address() as AddressInfo).port}/webhook/nova-session-ended`;
  try {
    const r: SessionResult = {
      sessionId: 'abc',
      eventId: 'evt-9',
      meetingUrl: LINK,
      botName: 'Nova',
      joined: true,
      endReason: 'ALONE',
      startedAt: '2026-11-24T08:00:00.000Z',
      endedAt: '2026-11-24T09:00:00.000Z',
      transcript: [{ speaker: 'Nova', text: 'Hi', ts: 'x', source: 'chat' }],
      wakeRequests: 1,
    };
    const ok = await reportSessionEnded(
      r,
      { url, token: '', timeoutMs: 5000, attempts: 3, retryDelayMs: 10 },
      'debug/test-output',
    );
    assert.equal(ok, true);
    assert.equal(calls, 2);
    assert.equal(got!.eventId, 'evt-9');
    assert.equal(got!.transcript[0].source, 'chat');
  } finally {
    await new Promise<void>((ok) => n8n.close(() => ok()));
  }
});

test('parseJoinBody accepts the listening switch and the document type', () => {
  assert.deepEqual(parseJoinBody({ meetingUrl: LINK, eventId: 'e', listen: true, documentType: 'BRS' }), { meetingUrl: LINK, eventId: 'e', listen: true, documentType: 'brs' });
  assert.deepEqual(parseJoinBody({ meetingUrl: LINK, listen: 'yes' }), { meetingUrl: LINK, eventId: undefined });
  assert.equal(typeof parseJoinBody({ meetingUrl: LINK, documentType: '../x' }), 'string');
});
