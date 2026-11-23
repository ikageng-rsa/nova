import 'dotenv/config';
import { createHash } from 'node:crypto';

export type HealthAction = 'warn' | 'reenable' | 'restart';

export interface Config {
  meetingUrl: string;
  botName: string;
  botNameRequested: string;
  meetingSlug: string;
  userAgent: string;
  headless: boolean;
  debug: boolean;
  snapshotOnly: boolean;
  snapshotSeconds: number;
  runSeconds: number;
  aloneTimeoutMs: number;
  lobbyTimeoutMs: number;
  joinTimeoutMs: number;
  loadPatienceMs: number;
  connectPatienceMs: number;
  commitIdleMs: number;
  healthIdleMs: number;
  healthAction: HealthAction;
  spokenLanguage: string;
  spokenLanguageCode: string;
  joinExperience: 'web' | 'light';
  disableHttp2: boolean;
  debugDir: string;
  outputDir: string;
}

export const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';

function num(name: string, def: number): number {
  const v = process.env[name];
  if (v === undefined || v.trim() === '') return def;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new Error(`${name} must be a non-negative number, got "${v}"`);
  return n;
}

export function sanitizeDisplayName(name: string): string {
  return name
    .replace(/\s*\(([^)]*)\)\s*/gu, ' - $1 ')
    .replace(/[^\p{L}\p{N} \-'._@]/gu, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s-]+|[\s-]+$/g, '')
    .trim();
}

export function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'meeting';
}

function deriveSlug(url: string): string {
  return 'meeting-' + createHash('sha1').update(url).digest('hex').slice(0, 8);
}

export function loadConfig(argv: string[] = process.argv.slice(2)): Config {
  const flags = new Set(argv);
  const known = ['--headless', '--debug', '--snapshot-only', '--help'];
  for (const f of flags) if (!known.includes(f)) throw new Error(`Unknown flag ${f}. Known: ${known.join(' ')}`);
  if (flags.has('--help')) {
    console.log('Usage: npm start -- [--headless] [--debug] [--snapshot-only]\nSettings come from .env (see .env.example).');
    process.exit(0);
  }

  const meetingUrl = (process.env.MEETING_URL ?? '').trim();
  if (!meetingUrl) throw new Error('MEETING_URL is not set. Copy .env.example to .env and paste the meeting link.');
  try {
    new URL(meetingUrl);
  } catch {
    throw new Error('MEETING_URL is not a valid URL.');
  }

  const healthAction = (process.env.HEALTH_ACTION ?? 'warn').trim() as HealthAction;
  if (!['warn', 'reenable', 'restart'].includes(healthAction)) {
    throw new Error(`HEALTH_ACTION must be warn|reenable|restart, got "${healthAction}"`);
  }

  const name = (process.env.MEETING_NAME ?? '').trim();
  const botNameRequested = (process.env.BOT_NAME ?? '').trim() || 'Agentel';
  const botName = sanitizeDisplayName(botNameRequested);
  if (!botName) throw new Error(`BOT_NAME "${botNameRequested}" has no characters Teams allows`);
  return {
    meetingUrl,
    botName,
    botNameRequested,
    meetingSlug: name ? slugify(name) : deriveSlug(meetingUrl),
    userAgent: (process.env.USER_AGENT ?? '').trim() || DEFAULT_USER_AGENT,
    headless: flags.has('--headless'),
    debug: flags.has('--debug'),
    snapshotOnly: flags.has('--snapshot-only'),
    snapshotSeconds: num('SNAPSHOT_SECONDS', 300),
    runSeconds: num('RUN_SECONDS', 0),
    aloneTimeoutMs: num('ALONE_TIMEOUT_S', 60) * 1000,
    lobbyTimeoutMs: num('LOBBY_TIMEOUT_S', 600) * 1000,
    joinTimeoutMs: num('JOIN_TIMEOUT_S', 300) * 1000,
    loadPatienceMs: num('LOAD_PATIENCE_S', 120) * 1000,
    connectPatienceMs: num('CONNECT_PATIENCE_S', 60) * 1000,
    commitIdleMs: num('COMMIT_IDLE_MS', 2500),
    healthIdleMs: num('HEALTH_IDLE_S', 120) * 1000,
    healthAction,
    spokenLanguage: (process.env.SPOKEN_LANGUAGE ?? '').trim() || 'English (United Kingdom)',
    spokenLanguageCode: ((process.env.SPOKEN_LANGUAGE_CODE ?? '').trim() || 'en-gb').toLowerCase(),
    joinExperience: (process.env.JOIN_EXPERIENCE ?? '').trim() === 'light' ? 'light' : 'web',
    disableHttp2: !/^(0|false|no)$/i.test((process.env.DISABLE_HTTP2 ?? '').trim()),
    debugDir: 'debug',
    outputDir: 'output',
  };
}
