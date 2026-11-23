import { normalize, type CommittedLine } from './captions';

export interface WakeConfig {
  words: string[];
  variants: string[];
  maxDistance: number;
  requireStart: boolean;
  fillers: string[];
  maxLeadWords: number;
}

export interface WakeHit {
  matched: string;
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

export function detectWake(text: string, cfg: WakeConfig): WakeHit | null {
  const raw = text.trim().split(/\s+/).filter(Boolean);
  const norm = raw.map((t) => normalize(t));
  const variants = new Set(cfg.variants.map((v) => normalize(v)));
  const words = cfg.words.map((w) => normalize(w).replace(/ /g, ''));
  const fillers = new Set(cfg.fillers.map((f) => normalize(f)));

  let starts: number[];
  if (cfg.requireStart) {
    starts = [];
    let lead = 0;
    for (let i = 0; i < norm.length; i++) {
      if (norm[i] === '' || fillers.has(norm[i])) continue;
      starts.push(i);
      if (++lead > cfg.maxLeadWords) break;
    }
  } else {
    starts = norm.map((_, i) => i);
  }

  for (const s of starts) {
    let best: { len: number; dist: number } | null = null;
    for (let len = 1; len <= MAX_WINDOW && s + len <= norm.length; len++) {
      const slice = norm.slice(s, s + len).filter(Boolean);
      if (!slice.length) continue;
      const spaced = slice.join(' ');
      const joined = slice.join('');
      let dist = variants.has(spaced) ? 0 : Infinity;
      for (const w of words) {
        if (Math.abs(joined.length - w.length) > cfg.maxDistance) continue;
        dist = Math.min(dist, levenshtein(joined, w));
      }
      if (dist <= cfg.maxDistance && (!best || dist < best.dist || (dist === best.dist && len > best.len))) {
        best = { len, dist };
      }
    }
    if (best) {
      const matched = raw.slice(s, s + best.len).join(' ').replace(/[^\p{L}\p{N}]+$/u, '');
      const rest = raw
        .slice(s + best.len)
        .join(' ')
        .replace(/^[^\p{L}\p{N}]+/u, '')
        .trim();
      return { matched, rest };
    }
  }
  return null;
}

export interface WakeRequest {
  speaker: string;
  request: string;
  matched: string;
  ts: string;
  context: CommittedLine[];
}

export interface ListenerOptions extends WakeConfig {
  followMs: number;
  emptyWaitMs: number;
  cooldownMs: number;
  contextLines: number;
  allowSpeakers: string[];
  onRequest: (req: WakeRequest) => void;
  onDebug?: (msg: string) => void;
}

interface Pending {
  speaker: string;
  matched: string;
  ts: string;
  parts: string[];
  lastAt: number;
  context: CommittedLine[];
}

export class WakeListener {
  private pending: Pending | null = null;
  private history: CommittedLine[] = [];
  private lastWake = new Map<string, number>();

  constructor(private readonly opts: ListenerOptions) {}

  onLine(line: CommittedLine, now: number): void {
    const p = this.pending;
    if (p) {
      if (line.speaker === p.speaker && now - p.lastAt <= (p.parts.length ? this.opts.followMs : this.opts.emptyWaitMs)) {
        p.parts.push(line.text);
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
        this.pending = {
          speaker: line.speaker,
          matched: hit.matched,
          ts: line.ts,
          parts: hit.rest ? [hit.rest] : [],
          lastAt: now,
          context: this.history.slice(-this.opts.contextLines),
        };
      }
    }
    this.remember(line);
  }

  tick(now: number): void {
    const p = this.pending;
    if (!p) return;
    const wait = p.parts.length ? this.opts.followMs : this.opts.emptyWaitMs;
    if (now - p.lastAt > wait) this.finish(now);
  }

  flush(): void {
    if (this.pending) this.finish(Date.now());
  }

  private finish(_now: number): void {
    const p = this.pending;
    this.pending = null;
    if (!p) return;
    const request = p.parts.join(' ').replace(/\s+/g, ' ').trim();
    if (!request) {
      this.debug(`wake from ${p.speaker} had no request; dropped`);
      return;
    }
    this.opts.onRequest({ speaker: p.speaker, request, matched: p.matched, ts: p.ts, context: p.context });
  }

  private allowed(speaker: string): boolean {
    const list = this.opts.allowSpeakers;
    return !list.length || list.some((s) => s.toLowerCase() === speaker.toLowerCase());
  }

  private remember(line: CommittedLine): void {
    this.history.push(line);
    if (this.history.length > 200) this.history.shift();
  }

  private debug(msg: string): void {
    this.opts.onDebug?.(msg);
  }
}
