// Plays a scripted meeting through the wake listener and handler; every wake is a real agent call.
// usage: tsx scripts/simulate-meeting.ts [--dry] [script.json]
//   --dry  show where Nova would be called without calling it
import { readFileSync } from 'node:fs';
import { loadConfig } from '../src/config';
import { N8nHandler } from '../src/handler';
import { WakeListener, type WakeRequest } from '../src/wake';
import type { CommittedLine } from '../src/captions';

/** [speaker, words, seconds since the previous line]; "Nova" lines are earlier chat replies. */
type Line = [string, string, number?];

const DEFAULT: Line[] = [
  ['Thabo Nkosi', "Thanks for making time. We run four physio clinics and bookings are still done over WhatsApp.", 4],
  ['Lerato Dlamini', 'Our admin team spends most mornings confirming appointments by hand.', 5],
  ['Nova', 'How many bookings do the four clinics handle in a typical month?', 6],
  ['Lerato Dlamini', 'About six hundred and twenty across all four, and roughly fifteen percent are no-shows.', 8],
  ['Thabo Nkosi', 'Does that answer your question, Nova?', 4],
  ['Lerato Dlamini', 'We also want reminders to go out the day before.', 9],
  ['Thabo Nkosi', 'Good. Nova will send the notes after this, so we can move on to budget.', 6],
  ['Lerato Dlamini', 'We set aside around three hundred thousand rand for this.', 7],
  ['Thabo Nkosi', 'Noah, can you summarise the main problem we have described so far?', 5],
  ['Thabo Nkosi', 'Nova?', 12],
];

const dry = process.argv.includes('--dry');
const file = process.argv.slice(2).find((a) => !a.startsWith('--'));
const script: Line[] = file ? JSON.parse(readFileSync(file, 'utf8')) : DEFAULT;
const cfg = loadConfig([]);
if (!dry && cfg.handler !== 'n8n') throw new Error('set N8N_WEBHOOK_URL: this script talks to the real agent');
const meeting = `sim-${Date.now().toString(36)}`; // a fresh agent memory per run
const handler = new N8nHandler({ url: cfg.n8n.url, token: cfg.n8n.token, timeoutMs: cfg.n8n.timeoutMs, meeting, botName: cfg.botName });

const queue: WakeRequest[] = [];
const listener = new WakeListener({ ...cfg.wake, onRequest: (r) => queue.push(r) });
let now = Date.now();
const clock = () => new Date(now).toISOString().slice(11, 19);
let calls = 0;

async function answer(): Promise<void> {
  while (queue.length) {
    const req = queue.shift()!;
    calls++;
    const t = Date.now();
    process.stdout.write(`           ... Nova called (heard "${req.matched}")`);
    try {
      const reply = dry ? null : await handler.handle(req);
      if (dry) {
        const first = req.context[0] ? `${req.context[0].speaker}: ${req.context[0].text.slice(0, 50)}` : '-';
        process.stdout.write(` [dry] said: "${req.utterance}", context ${req.context.length} lines (${req.contextSince}, ${req.omitted} omitted) from "${first}"`);
      }
      console.log(` ${((Date.now() - t) / 1000).toFixed(1)}s`);
      if (reply) {
        console.log(`${clock()}  Nova (chat): ${reply}`);
        listener.addContext({ speaker: cfg.botName, text: reply, ts: new Date(now).toISOString() });
      } else console.log(`${clock()}  (Nova stays silent)`);
    } catch (e) {
      console.log(` FAILED: ${(e as Error).message}`);
    }
  }
}

console.log(`meeting ${meeting}\n`);
for (const [speaker, text, gap = 5] of script) {
  for (let t = 0; t < gap * 1000; t += 500) {
    now += 500;
    listener.tick(now);
    await answer();
  }
  const line: CommittedLine = { speaker, text, ts: new Date(now).toISOString() };
  if (speaker === cfg.botName) {
    console.log(`${clock()}  Nova (chat, earlier): ${text}`);
    listener.addContext(line);
  } else {
    console.log(`${clock()}  ${speaker}: ${text}`);
    listener.onLine(line, now);
  }
}
now += 30_000;
listener.tick(now);
await answer();
console.log(`\n${calls} agent call(s)`);
