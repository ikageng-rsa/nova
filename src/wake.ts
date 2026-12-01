import { normalize, type CommittedLine } from './captions';

export interface WakeConfig {
  /** Wake words, compared with spaces removed. */
  words: string[];
  /** Known mis-hearings, matched exactly after normalising. */
  variants: string[];
  /** Max edit distance from a wake word; words under 6 letters must match exactly. */
  maxDistance: number;
  /** Only trigger when the wake word starts a sentence. */
  requireStart: boolean;
  /** Words allowed before the wake word, e.g. "hey". */
  fillers: string[];
  /** With requireStart, how many other words may come before the wake word. */
  maxLeadWords: number;
}

export interface WakeHit {
  /** The words that matched, as spoken. */
  matched: string;
  /** Everything after the wake word, with leading punctuation trimmed. */
  rest: string;
}

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}

const MAX_WINDOW = 3;
/** Wake words shorter than this must match exactly (no typo tolerance). */
const SHORT_WORD = 6;

const endsSentence = (tok: string) => /[.!?]["')\]]*$/.test(tok);

/** Finds the wake word in a caption line (as 1-3 words, closest match first), or null. */
export function detectWake(text: string, cfg: WakeConfig): WakeHit | null {
  const raw = text.trim().split(/\s+/).filter(Boolean);
  const norm = raw.map((t) => normalize(t));
  const variants = new Set(cfg.variants.map((v) => normalize(v)));
  const words = cfg.words.map((w) => normalize(w).replace(/ /g, ''));
  const fillers = new Set(cfg.fillers.map((f) => normalize(f)));

  /** Best wake-word window starting at s, or null. */
  const matchAt = (s: number, maxLen = MAX_WINDOW): { len: number; dist: number } | null => {
    let best: { len: number; dist: number } | null = null;
    for (let len = 1; len <= maxLen && s + len <= norm.length; len++) {
      const slice = norm.slice(s, s + len).filter(Boolean);
      if (!slice.length) continue;
      const spaced = slice.join(' ');
      const joined = slice.join('');
      let dist = variants.has(spaced) ? 0 : Infinity;
      for (const w of words) {
        const allowed = w.length < SHORT_WORD ? 0 : cfg.maxDistance;
        if (Math.abs(joined.length - w.length) > allowed) continue;
        const d = levenshtein(joined, w);
        if (d <= allowed) dist = Math.min(dist, d);
      }
      if (dist !== Infinity && (!best || dist < best.dist || (dist === best.dist && len > best.len))) {
        best = { len, dist };
      }
    }
    return best;
  };
  const clean = (s: string) => s.replace(/^[^\p{L}\p{N}]+/u, '').trim();
  const hitAt = (s: number, len: number): WakeHit => ({
    matched: raw.slice(s, s + len).join(' ').replace(/[^\p{L}\p{N}]+$/u, ''),
    rest: clean(raw.slice(s + len).join(' ')),
  });

  if (!cfg.requireStart) {
    for (let s = 0; s < norm.length; s++) {
      const m = matchAt(s);
      if (m) return hitAt(s, m.len);
    }
    return null;
  }

  const sentenceStarts = [0];
  for (let i = 0; i < raw.length - 1; i++) if (endsSentence(raw[i])) sentenceStarts.push(i + 1);

  // Wake word opening a sentence
  for (const start of sentenceStarts) {
    let lead = 0;
    for (let i = start; i < norm.length; i++) {
      if (norm[i] === '' || fillers.has(norm[i])) continue;
      const m = matchAt(i);
      if (m) return hitAt(i, m.len);
      if (++lead > cfg.maxLeadWords) break;
      if (endsSentence(raw[i])) break;
    }
  }

  // Wake word closing a question: "Shall we begin, Nova?"
  const bounds = [...sentenceStarts, raw.length];
  for (let k = 0; k < bounds.length - 1; k++) {
    const from = bounds[k];
    const to = bounds[k + 1];
    if (!/\?["')\]]*$/.test(raw[to - 1] ?? '')) continue;
    for (let len = 1; len <= MAX_WINDOW && to - len > from; len++) {
      const s = to - len;
      const m = matchAt(s, len);
      if (m && m.len === len) {
        const before = raw.slice(from, s).join(' ').replace(/[,;:\s]+$/u, '');
        if (normalize(before)) {
          return {
            matched: raw.slice(s, to).join(' ').replace(/[^\p{L}\p{N}]+$/u, ''),
            rest: clean(`${before}? ${raw.slice(to).join(' ')}`),
          };
        }
      }
    }
  }
  return null;
}

export interface WakeRequest {
  speaker: string;
  /** The text after the wake word, across follow-on lines. */
  request: string;
  /** Everything the speaker said, wake word included. */
  utterance: string;
  matched: string;
  /** ISO time of the wake line. */
  ts: string;
  /** Lines since the previous request, oldest first, within contextLines..maxContextLines. */
  context: CommittedLine[];
  /** "start" for the first request in the meeting, otherwise "previous". */
  contextSince: 'start' | 'previous';
  /** Older lines left out by maxContextLines. */
  omitted: number;
}

export interface ListenerOptions extends WakeConfig {
  /** Same-speaker lines within this window join the request. */
  followMs: number;
  /** Wait after a bare "Nova" for the next line. */
  emptyWaitMs: number;
  /** Ignore another wake from the same speaker within this window. */
  cooldownMs: number;
  contextLines: number;
  maxContextLines: number;
  /** Speakers allowed to wake (empty = anyone). */
  allowSpeakers: string[];
  onRequest: (req: WakeRequest) => void;
  onDebug?: (msg: string) => void;
}

interface Pending {
  speaker: string;
  matched: string;
  ts: string;
  parts: string[];
  said: string[];
  lastAt: number;
  context: CommittedLine[];
  contextSince: 'start' | 'previous';
  omitted: number;
}

const HISTORY_LINES = 1000;

export class WakeListener {
  private pending: Pending | null = null;
  private history: CommittedLine[] = [];
  private lastWake = new Map<string, number>();
  private heard = 0;
  private heardAtLastRequest = 0;
  private requestsSent = 0;

  constructor(private readonly opts: ListenerOptions) {}

  /** Feed every committed caption line, in order. */
  onLine(line: CommittedLine, now: number): void {
    const p = this.pending;
    if (p) {
      if (line.speaker === p.speaker && now - p.lastAt <= (p.parts.length ? this.opts.followMs : this.opts.emptyWaitMs)) {
        p.parts.push(line.text);
        p.said.push(line.text);
        p.lastAt = now;
        this.remember(line);
        return;
      }
      this.finish(now);
    }

    const hit = this.allowed(line.speaker) ? detectWake(line.text, this.opts) : null;
    if (hit) {
      const last = this.lastWake.get(line.speaker) ?? -Infinity;
      if (now - last < this.opts.cooldownMs) {
        this.debug(`wake from ${line.speaker} ignored (cooldown)`);
      } else {
        this.lastWake.set(line.speaker, now);
        this.debug(`wake "${hit.matched}" from ${line.speaker}: "${hit.rest}"`);
        const since = this.heard - this.heardAtLastRequest;
        const take = Math.min(Math.max(since, this.opts.contextLines), this.opts.maxContextLines);
        this.pending = {
          speaker: line.speaker,
          matched: hit.matched,
          ts: line.ts,
          parts: hit.rest ? [hit.rest] : [],
          said: [line.text],
          lastAt: now,
          context: take > 0 ? this.history.slice(-take) : [],
          contextSince: this.requestsSent ? 'previous' : 'start',
          omitted: Math.max(0, since - this.opts.maxContextLines),
        };
      }
    }
    this.remember(line);
  }

  /** Call regularly; emits the request once the speaker has stopped. */
  tick(now: number): void {
    const p = this.pending;
    if (!p) return;
    const wait = p.parts.length ? this.opts.followMs : this.opts.emptyWaitMs;
    if (now - p.lastAt > wait) this.finish(now);
  }

  /** Adds a line to the context without wake detection, e.g. the bot's own reply. */
  addContext(line: CommittedLine): void {
    this.remember(line);
  }

  /** Emit anything pending (shutdown). */
  flush(): void {
    if (this.pending) this.finish(Date.now());
  }

  private finish(_now: number): void {
    const p = this.pending;
    this.pending = null;
    if (!p) return;
    const request = p.parts.join(' ').replace(/\s+/g, ' ').trim();
    const utterance = p.said.join(' ').replace(/\s+/g, ' ').trim();
    if (!request) this.debug(`wake from ${p.speaker} with no request; sending the bare call`);
    this.heardAtLastRequest = this.heard;
    this.requestsSent++;
    this.opts.onRequest({
      speaker: p.speaker,
      request,
      utterance,
      matched: p.matched,
      ts: p.ts,
      context: p.context,
      contextSince: p.contextSince,
      omitted: p.omitted,
    });
  }

  private allowed(speaker: string): boolean {
    const list = this.opts.allowSpeakers;
    return !list.length || list.some((s) => s.toLowerCase() === speaker.toLowerCase());
  }

  private remember(line: CommittedLine): void {
    this.history.push(line);
    this.heard++;
    if (this.history.length > HISTORY_LINES) this.history.shift();
  }

  private debug(msg: string): void {
    this.opts.onDebug?.(msg);
  }
}
