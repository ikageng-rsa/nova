import 'dotenv/config';
import { createHash } from 'node:crypto';

export type HealthAction = 'warn' | 'reenable' | 'restart';

export interface Config {
  meetingUrl: string;
  botName: string;
  /** The name as configured, before sanitising for Teams. */
  botNameRequested: string;
  meetingSlug: string;
  /** Run as the HTTP join service instead of joining MEETING_URL once. */
  serve: boolean;
  service: { host: string; port: number; token: string; maxSessions: number };
  /** Where each session's result is POSTed when it ends. */
  sessionEnded: { url: string; token: string; timeoutMs: number; attempts: number; retryDelayMs: number };
  userAgent: string;
  /** headless (no window) | hidden (off-screen window) | visible. */
  browserMode: BrowserMode;
  headless: boolean;
  debug: boolean;
  snapshotOnly: boolean;
  /** Join, dump the chat DOM and send one test message. */
  chatDiscover: boolean;
  snapshotSeconds: number;
  /** Seconds in the meeting before leaving (0 = until it ends). */
  runSeconds: number;
  /** Leave after being alone this long (0 = never). */
  aloneTimeoutMs: number;
  lobbyTimeoutMs: number;
  joinTimeoutMs: number;
  /** How long the splash screen may load before one reload. */
  loadPatienceMs: number;
  /** How long after clicking Join before a second click. */
  connectPatienceMs: number;
  commitIdleMs: number;
  healthIdleMs: number;
  healthAction: HealthAction;
  spokenLanguage: string;
  /** Teams language code, e.g. en-gb. */
  spokenLanguageCode: string;
  joinExperience: 'web' | 'light';
  /** Turn off HTTP/2 and QUIC in Chromium. */
  disableHttp2: boolean;
  debugDir: string;
  outputDir: string;
  wake: {
    enabled: boolean;
    words: string[];
    variants: string[];
    maxDistance: number;
    requireStart: boolean;
    fillers: string[];
    maxLeadWords: number;
    followMs: number;
    emptyWaitMs: number;
    cooldownMs: number;
    contextLines: number;
    maxContextLines: number;
    allowSpeakers: string[];
  };
  handler: 'ack' | 'n8n';
  n8n: { url: string; token: string; timeoutMs: number };
  chatReplies: boolean;
  chatMinGapMs: number;
  chatOpenTimeoutMs: number;
}

function list(name: string, def: string[]): string[] {
  const v = process.env[name];
  if (v === undefined) return def;
  return v.split(',').map((s) => s.trim()).filter(Boolean);
}

/** HANDLER=ack|n8n; default is n8n when N8N_WEBHOOK_URL is set, otherwise ack. */
function resolveHandler(): 'ack' | 'n8n' {
  const h = (process.env.HANDLER ?? '').trim().toLowerCase();
  const hasUrl = !!(process.env.N8N_WEBHOOK_URL ?? '').trim();
  if (h === 'n8n') {
    if (!hasUrl) throw new Error('HANDLER=n8n needs N8N_WEBHOOK_URL');
    return 'n8n';
  }
  if (h === 'ack') return 'ack';
  if (h) throw new Error(`HANDLER must be ack|n8n, got "${h}"`);
  return hasUrl ? 'n8n' : 'ack';
}

function bool(name: string, def: boolean): boolean {
  const v = (process.env[name] ?? '').trim();
  if (!v) return def;
  return !/^(0|false|no|off)$/i.test(v);
}

// Matches the bundled Chromium version, the same in every browser mode.
export const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';

function num(name: string, def: number): number {
  const v = process.env[name];
  if (v === undefined || v.trim() === '') return def;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new Error(`${name} must be a non-negative number, got "${v}"`);
  return n;
}

/** Keeps only what Teams allows in guest names: letters, numbers, spaces and - ' . _ @ */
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

export type BrowserMode = 'headless' | 'hidden' | 'visible';
const BROWSER_MODES: BrowserMode[] = ['headless', 'hidden', 'visible'];

export function loadConfig(argv: string[] = process.argv.slice(2)): Config {
  const flags = new Set(argv);
  const known = ['--headless', '--debug', '--snapshot-only', '--chat-discover', '--serve', '--help'];
  for (const f of flags) if (!known.includes(f)) throw new Error(`Unknown flag ${f}. Known: ${known.join(' ')}`);
  if (flags.has('--help')) {
    console.log(
      'Usage:\n  npm start -- [--headless] [--debug] [--snapshot-only] [--chat-discover]   join MEETING_URL once\n' +
        '  npm run serve -- [--headless] [--debug]                                  run the join service (POST /join)\n' +
        'Settings come from .env (see .env.example).',
    );
    process.exit(0);
  }
  const serve = flags.has('--serve');

  const meetingUrl = (process.env.MEETING_URL ?? '').trim();
  if (!meetingUrl && !serve) throw new Error('MEETING_URL is not set. Copy .env.example to .env and paste the meeting link.');
  if (meetingUrl) {
    try {
      new URL(meetingUrl);
    } catch {
      throw new Error('MEETING_URL is not a valid URL.');
    }
  }

  const healthAction = (process.env.HEALTH_ACTION ?? 'warn').trim() as HealthAction;
  if (!['warn', 'reenable', 'restart'].includes(healthAction)) {
    throw new Error(`HEALTH_ACTION must be warn|reenable|restart, got "${healthAction}"`);
  }

  const browserMode = (flags.has('--headless') ? 'headless' : (process.env.BROWSER_MODE ?? '').trim().toLowerCase() || 'headless') as BrowserMode;
  if (!BROWSER_MODES.includes(browserMode)) throw new Error(`BROWSER_MODE must be ${BROWSER_MODES.join('|')}, got "${browserMode}"`);

  const name = (process.env.MEETING_NAME ?? '').trim();
  const botNameRequested = (process.env.BOT_NAME ?? '').trim() || 'Nova';
  const botName = sanitizeDisplayName(botNameRequested);
  if (!botName) throw new Error(`BOT_NAME "${botNameRequested}" has no characters Teams allows`);
  return {
    meetingUrl,
    botName,
    botNameRequested,
    meetingSlug: name ? slugify(name) : meetingUrl ? deriveSlug(meetingUrl) : 'meeting',
    serve,
    service: {
      host: (process.env.SERVICE_HOST ?? '').trim() || '127.0.0.1',
      port: num('SERVICE_PORT', 7777),
      token: (process.env.SERVICE_TOKEN ?? '').trim(),
      maxSessions: Math.max(1, num('MAX_SESSIONS', 2)),
    },
    sessionEnded: {
      url: (process.env.N8N_SESSION_ENDED_URL ?? '').trim(),
      token: (process.env.N8N_WEBHOOK_TOKEN ?? '').trim(),
      timeoutMs: num('N8N_SESSION_ENDED_TIMEOUT_S', 30) * 1000,
      attempts: Math.max(1, num('N8N_SESSION_ENDED_ATTEMPTS', 3)),
      retryDelayMs: num('N8N_SESSION_ENDED_RETRY_S', 10) * 1000,
    },
    userAgent: (process.env.USER_AGENT ?? '').trim() || DEFAULT_USER_AGENT,
    browserMode,
    headless: browserMode === 'headless',
    debug: flags.has('--debug'),
    snapshotOnly: flags.has('--snapshot-only'),
    chatDiscover: flags.has('--chat-discover'),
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
    wake: {
      enabled: bool('WAKE_ENABLED', true),
      words: list('WAKE_WORDS', ['nova']),
      variants: list('WAKE_VARIANTS', []),
      maxDistance: num('WAKE_MAX_DISTANCE', 1),
      requireStart: bool('WAKE_REQUIRE_START', false),
      fillers: list('WAKE_FILLERS', ['hey', 'hi', 'ok', 'okay', 'so', 'um', 'uh']),
      maxLeadWords: num('WAKE_MAX_LEAD_WORDS', 1),
      followMs: num('WAKE_FOLLOW_MS', 4000),
      emptyWaitMs: num('WAKE_EMPTY_WAIT_MS', 15000),
      cooldownMs: num('WAKE_COOLDOWN_MS', 5000),
      contextLines: num('WAKE_CONTEXT_LINES', 20),
      maxContextLines: Math.max(1, num('WAKE_MAX_CONTEXT_LINES', 150)),
      allowSpeakers: list('WAKE_ALLOW_SPEAKERS', []),
    },
    handler: resolveHandler(),
    n8n: {
      url: (process.env.N8N_WEBHOOK_URL ?? '').trim(),
      token: (process.env.N8N_WEBHOOK_TOKEN ?? '').trim(),
      timeoutMs: num('N8N_TIMEOUT_S', 60) * 1000,
    },
    chatReplies: bool('CHAT_REPLIES', true),
    chatMinGapMs: num('CHAT_MIN_GAP_MS', 3000),
    chatOpenTimeoutMs: num('CHAT_OPEN_TIMEOUT_S', 60) * 1000,
  };
}
