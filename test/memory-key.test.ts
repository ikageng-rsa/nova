import { test } from 'node:test';
import assert from 'node:assert/strict';
import { meetingMemoryKey, shortHash } from '../src/session';

const URL_A = 'https://teams.microsoft.com/meet/222222222222222?p=sample0000';
const OUTLOOK_ID = '_60q30c1g60o30e1i60o4ac1g60rj8gpl88rj2c1h84s34h9g60s30c1g60o30c1g64ojee258l2k8ca16t1k8h1g64o30c1g60o30c1g60o30c1g60o32c1g60o30c1g60p3ehhj710jedpn8gr3ec1k70s3cd1m692j6h9l8go3ae9j74s0';

test('the same calendar meeting always gets the same memory key', () => {
  const a = meetingMemoryKey({ meetingUrl: URL_A, eventId: OUTLOOK_ID });
  const b = meetingMemoryKey({ meetingUrl: URL_A, eventId: OUTLOOK_ID });
  assert.equal(a, b);
  assert.match(a, /^chat-[0-9a-z]+$/);
  assert.ok(a.length <= 74, 'n8n agent session keys are capped at 74 characters');
});

test('different meetings, or occurrences of a recurring one, get different keys', () => {
  const a = meetingMemoryKey({ meetingUrl: URL_A, eventId: 'series_20261124T140000Z' });
  const b = meetingMemoryKey({ meetingUrl: URL_A, eventId: 'series_20261201T140000Z' });
  assert.notEqual(a, b);
});

test('without an event id the Teams meeting itself is the key (query string ignored)', () => {
  const a = meetingMemoryKey({ meetingUrl: URL_A });
  const b = meetingMemoryKey({ meetingUrl: 'https://teams.microsoft.com/meet/222222222222222?p=other' });
  const c = meetingMemoryKey({ meetingUrl: 'https://teams.microsoft.com/meet/111111111111111' });
  assert.equal(a, b);
  assert.notEqual(a, c);
});

test('shortHash matches the n8n document key for the same event', () => {
  const earlierEvent = '_60q30c1g60o30e1i60o4ac1g60rj8gpl88rj2c1h84s34h9g60s30c1g60o30c1g71330gpp6gpk8hhk6t148h1g64o30c1g60o30c1g60o30c1g60o32c1g60o30c1g6p1kaca68l2jcdhn6so3ac9k8914ce9m6gpjedi16go48h9p690g';
  assert.equal(shortHash(earlierEvent), '1z0kr2bb61w');
});
