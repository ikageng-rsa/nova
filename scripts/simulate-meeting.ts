import { readFileSync } from 'node:fs';
import { loadConfig } from '../src/config';
import { N8nHandler } from '../src/handler';
import { WakeListener, type WakeRequest } from '../src/wake';
import { MeetingListener, parseCheckInReply } from '../src/listen';
import { meetingMemoryKey, reportSessionEnded, type SessionResult, type TranscriptLine } from '../src/session';

interface ScriptLine { at: number; speaker: string; text: string }
interface MeetingScript { meetingUrl: string; eventId?: string; joinedAt: string; sessionId?: string; documentType?: string; lines: ScriptLine[] }

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--'));
if (!file) throw new Error('usage: npx tsx scripts/simulate-meeting.ts <script.json> [--listen] [--test] [--no-report]');
const script = JSON.parse(readFileSync(file, 'utf8')) as MeetingScript;
const cfg = loadConfig(['--serve']);
const meta = { meetingUrl: script.meetingUrl, eventId: script.eventId };
const memoryKey = args.includes('--fresh') ? meetingMemoryKey({ ...meta, eventId: `${meta.eventId ?? meta.meetingUrl}#sim-${Date.now()}` }) : meetingMemoryKey(meta);
const handler = new N8nHandler({ url: cfg.n8n.url, token: cfg.n8n.token, timeoutMs: cfg.n8n.timeoutMs, meeting: memoryKey, botName: cfg.botName });
const t0 = Date.parse(script.joinedAt);
const at = (sec: number) => new Date(t0 + sec * 1000).toISOString();
const clock = (ms: number) => {
  const s = Math.round((ms - t0) / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

const transcript: TranscriptLine[] = [];
const pending: WakeRequest[] = [];
const listener = new WakeListener({ ...cfg.wake, onRequest: (r) => pending.push(r) });

let simNow = t0;
const checkLog: string[] = [];
const novaLine = (text: string, ms: number): TranscriptLine => ({ speaker: cfg.botName, text, ts: new Date(ms).toISOString(), source: 'chat' });
const listening = args.includes('--listen')
  ? new MeetingListener(
      { ...cfg.listen, enabled: true },
      t0,
      async (c) => {
        const started = Date.now();
        const raw = await handler.checkIn(c, script.documentType);
        const d = parseCheckInReply(raw);
        const what = d.ask ? `ASKS: ${d.ask}` : d.notes.length ? 'quiet, noting:' : 'quiet (PASS)';
        const msg = `  [${clock(simNow)} check-in, ${((Date.now() - started) / 1000).toFixed(1)}s] Nova ${what}${d.notes.map((n) => `\n      note: ${n}`).join('')}`;
        console.log(msg);
        checkLog.push(msg.trim());
        return raw;
      },
      (q) => {
        const line = novaLine(q, simNow + 5000);
        transcript.push(line);
        listener.addContext(line);
        listening?.addOwnLine(line);
      },
    )
  : null;

async function answer(now: number): Promise<void> {
  listener.tick(now);
  while (pending.length) {
    const req = pending.shift()!;
    const started = Date.now();
    process.stdout.write(`\n  ${req.speaker} asks Nova: "${req.request}"\n`);
    const reply = await handler.handle(req).catch((e: Error & { userNote?: string }) => e.userNote ?? `(failed: ${e.message})`);
    const secs = (Date.now() - started) / 1000;
    console.log(`  Nova (${secs.toFixed(1)}s): ${reply}\n`);
    if (!reply) continue;
    const line = novaLine(reply, Date.parse(req.ts) + Math.round(secs + 3) * 1000);
    transcript.push(line);
    listener.addContext(line);
    listening?.addOwnLine(line);
  }
}

console.log(`Simulating ${script.lines.length} lines; meeting memory key ${memoryKey}${listening ? `; listening on (${script.documentType ?? 'document type not given'})` : ''}`);
let prev = t0;
for (const l of script.lines) {
  const now = t0 + l.at * 1000;
  await answer(now);
  if (listening && now - prev > cfg.listen.pauseMs + 1000) {
    simNow = prev + cfg.listen.pauseMs + 1000;
    await listening.tick(simNow);
  }
  const line = { speaker: l.speaker, text: l.text, ts: at(l.at) };
  console.log(`[${clock(now)}] ${l.speaker}: ${l.text}`);
  transcript.push(line);
  listener.onLine(line, now);
  listening?.onLine(line, now);
  prev = now;
}
const end = script.lines.at(-1)!.at + 60;
await answer(t0 + end * 1000);
if (listening) {
  simNow = prev + cfg.listen.pauseMs + 1000;
  await listening.tick(simNow);
  const s = listening.stats;
  console.log(`\nListening: ${s.checks} check-ins, ${s.passes} quiet, ${s.questions} question(s) asked, ${s.errors} failed; still noted: ${listening.noted.length ? listening.noted.join(' | ') : 'none'}`);
}
transcript.sort((a, b) => a.ts.localeCompare(b.ts));

const result: SessionResult = {
  sessionId: script.sessionId ?? `sim-${Date.now().toString(36)}`,
  eventId: script.eventId,
  meetingUrl: script.meetingUrl,
  botName: cfg.botName,
  joined: true,
  endReason: 'ALONE',
  startedAt: at(-50),
  joinedAt: script.joinedAt,
  endedAt: at(end),
  transcript,
  wakeRequests: transcript.filter((l) => l.source === 'chat').length,
} as SessionResult;

if (args.includes('--no-report')) {
  console.log(`\nDone (${transcript.length} lines); report not sent.`);
} else {
  const url = args.includes('--test') ? cfg.sessionEnded.url.replace('/webhook/', '/webhook-test/') : cfg.sessionEnded.url;
  const sent = await reportSessionEnded(result, { ...cfg.sessionEnded, url, attempts: 1 }, cfg.outputDir);
  console.log(`\nSession report ${sent ? 'sent to' : 'NOT sent to'} ${url} (${transcript.length} lines)`);
}
