// Offline check: run the wake detector over a captured transcript (.jsonl) and list triggers.
// usage: tsx scripts/check-wake.ts <transcript.jsonl> [--loose]
import { readFileSync } from 'node:fs';
import { loadConfig } from '../src/config';
import { detectWake } from '../src/wake';

const [file, flag] = process.argv.slice(2);
if (!file) throw new Error('pass a transcript .jsonl');
process.env.MEETING_URL ||= 'https://teams.microsoft.com/meet/0';
const cfg = loadConfig([]).wake;
if (flag === '--loose') cfg.requireStart = false;

const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
let hits = 0;
for (const l of lines) {
  const h = detectWake(l.text, cfg);
  if (h) {
    hits++;
    console.log(`TRIGGER ${l.speaker}: heard "${h.matched}" -> request "${h.rest}"   [${l.text}]`);
  }
}
console.log(`${hits} trigger(s) in ${lines.length} lines (requireStart=${cfg.requireStart})`);
