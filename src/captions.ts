import { appendFileSync, mkdirSync } from 'node:fs';
import { join as pathJoin } from 'node:path';
import type { Page } from 'playwright';
import type { Config } from './config';
import { log } from './log';
import { selectors } from './selectors';

// Commit logic

export interface CaptionItem {
  /** Stable per caption DOM node (assigned in the page). */
  id: string;
  speaker: string;
  text: string;
}

export interface CommittedLine {
  speaker: string;
  text: string;
  /** ISO time the utterance was first seen. */
  ts: string;
}

/** Lowercase, strip punctuation/symbols, collapse whitespace. Used for dedupe only. */
export function normalize(s: string): string {
  return s
    .toLowerCase()
    .replace(/[\p{P}\p{S}]+/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const words = (n: string) => (n ? n.split(' ') : []);

/** True if `a`'s words are a prefix of `b`'s words. */
function isWordPrefix(a: string, b: string): boolean {
  const wa = words(a);
  const wb = words(b);
  if (wa.length > wb.length) return false;
  return wa.every((w, i) => w === wb[i]);
}

interface Utterance {
  id: string;
  speaker: string;
  text: string;
  firstSeen: number;
  lastChange: number;
  /** When a committed node is extended later, only words after this many are emitted. */
  skipWords: number;
}

export interface TrackerOptions {
  idleMs: number;
  onCommit: (line: CommittedLine) => void;
  /** How many recent commits to keep for dedupe. */
  dedupeWindow?: number;
  onDebug?: (msg: string) => void;
}

/**
 * Turns caption-list snapshots into committed lines: one per caption node, committed after
 * `idleMs` without change or when another block starts. Later extensions emit only the new
 * words, and repeats of a recent line by the same speaker are skipped.
 */
export class UtteranceTracker {
  private open = new Map<string, Utterance>();
  private committedById = new Map<string, string>();
  private recent: Array<{ speaker: string; norm: string }> = [];
  lastActivity = 0;

  constructor(private readonly opts: TrackerOptions) {}

  get openCount(): number {
    return this.open.size;
  }

  update(items: CaptionItem[], now: number): void {
    for (const raw of items) {
      const text = raw.text.replace(/\s+/g, ' ').trim();
      const speaker = raw.speaker.replace(/\s+/g, ' ').trim() || 'Unknown';
      if (!text) continue;
      const n = normalize(text);
      const u = this.open.get(raw.id);

      if (u) {
        if (u.text === text) {
          if (u.speaker === 'Unknown' && speaker !== 'Unknown') u.speaker = speaker;
          continue;
        }
        this.lastActivity = now;
        if (this.looksRecycled(normalize(u.text), n)) {
          this.debug(`node ${raw.id} reused: "${u.text}" -> "${text}"`);
          this.commit(u);
          this.startNew(raw.id, speaker, text, now, 0);
        } else {
          u.text = text;
          u.lastChange = now;
          if (speaker !== 'Unknown') u.speaker = speaker;
        }
        continue;
      }

      const prev = this.committedById.get(raw.id);
      if (prev !== undefined) {
        if (n === prev) continue; // unchanged (or punctuation-only change) after commit
        this.lastActivity = now;
        if (isWordPrefix(prev, n)) {
          this.debug(`node ${raw.id} extended after commit: +"${words(n).slice(words(prev).length).join(' ')}"`);
          this.startNew(raw.id, speaker, text, now, words(prev).length, false);
          continue;
        }
        if (isWordPrefix(n, prev)) continue; // shrank/rewrote to something already covered
        if (!this.looksRecycled(prev, n)) {
          this.startNew(raw.id, speaker, text, now, 0, false);
          continue;
        }
      }

      this.lastActivity = now;
      this.startNew(raw.id, speaker, text, now, 0);
    }
  }

  /** Commit utterances that have been stable for idleMs. */
  tick(now: number): void {
    const due = [...this.open.values()]
      .filter((u) => now - u.lastChange >= this.opts.idleMs)
      .sort((a, b) => a.firstSeen - b.firstSeen);
    for (const u of due) this.commit(u);
  }

  /** Commit everything still open (shutdown). */
  flush(): void {
    const all = [...this.open.values()].sort((a, b) => a.firstSeen - b.firstSeen);
    for (const u of all) this.commit(u);
  }

  private startNew(id: string, speaker: string, text: string, now: number, skipWords: number, newBlock = true): void {
    if (newBlock) {
      const settle = [...this.open.values()]
        .filter((o) => o.speaker !== speaker || now - o.lastChange >= this.opts.idleMs / 2)
        .sort((a, b) => a.firstSeen - b.firstSeen);
      for (const o of settle) this.commit(o);
    }
    this.open.set(id, { id, speaker, text, firstSeen: now, lastChange: now, skipWords });
  }

  /** Unrelated text in the same node: first two normalized words differ entirely. */
  private looksRecycled(oldN: string, newN: string): boolean {
    const a = words(oldN);
    const b = words(newN);
    if (a.length < 3 || b.length === 0) return false;
    if (isWordPrefix(oldN, newN) || isWordPrefix(newN, oldN)) return false;
    const head = (w: string[]) => w.slice(0, 2).join(' ');
    const shared = new Set(a);
    const overlap = b.filter((w) => shared.has(w)).length / Math.max(1, Math.min(a.length, b.length));
    return head(a) !== head(b) && overlap < 0.3;
  }

  private commit(u: Utterance): void {
    this.open.delete(u.id);
    const fullNorm = normalize(u.text);
    this.committedById.set(u.id, fullNorm);
    const emitText = u.skipWords ? u.text.split(/\s+/).slice(u.skipWords).join(' ') : u.text;
    const n = normalize(emitText);
    if (!n) return;
    for (const r of this.recent) {
      if (r.speaker !== u.speaker) continue;
      if (r.norm === n || isWordPrefix(n, r.norm)) {
        this.debug(`dedupe skipped "${emitText}"`);
        return;
      }
    }
    this.recent.push({ speaker: u.speaker, norm: n });
    if (this.recent.length > (this.opts.dedupeWindow ?? 50)) this.recent.shift();
    if (this.committedById.size > 2000) {
      const first = this.committedById.keys().next().value;
      if (first !== undefined) this.committedById.delete(first);
    }
    this.opts.onCommit({ speaker: u.speaker, text: emitText, ts: new Date(u.firstSeen).toISOString() });
  }

  private debug(msg: string): void {
    this.opts.onDebug?.(msg);
  }
}

// Output

export class JsonlWriter {
  readonly path: string;
  constructor(dir: string, slug: string) {
    mkdirSync(dir, { recursive: true });
    const d = new Date();
    const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    this.path = pathJoin(dir, `${date}-${slug}.jsonl`);
  }
  /** `source: "chat"` marks the bot's own chat replies; caption lines have no source. */
  write(line: CommittedLine & { source?: 'chat' }): void {
    appendFileSync(this.path, JSON.stringify(line) + '\n');
  }
}

// In-page observer

const BINDING = '__captionBatch';

/** Runs in the page (a string so no helpers get injected): one throttled snapshot per mutation burst. */
const PAGE_SCRIPT = String.raw`(opts) => {
  const g = window;
  if (g.__capState) { g.__capState.uninstall(); }
  const st = { observer: null, attached: null, ids: new WeakMap(), next: 1, timer: null, interval: null };
  const q = (root, list) => { for (const s of list) { const el = root.querySelector(s); if (el) return el; } return null; };
  const qa = (root, list) => { for (const s of list) { const els = root.querySelectorAll(s); if (els.length) return Array.from(els); } return []; };
  const idOf = (el) => { let id = st.ids.get(el); if (!id) { id = 'c' + (st.next++); st.ids.set(el, id); } return id; };
  const collect = (root) => qa(root, opts.text).map((t) => {
    let speaker = '';
    for (let a = t.parentElement; a && a !== root.parentElement; a = a.parentElement) {
      const s = q(a, opts.speaker);
      if (s) { speaker = (s.textContent || '').trim(); break; }
    }
    return { id: idOf(t), speaker, text: (t.textContent || '').trim() };
  });
  const send = () => {
    st.timer = null;
    const root = st.attached;
    if (!root || !root.isConnected) return;
    try { g[opts.binding]({ items: collect(root), at: Date.now() }); } catch (e) {}
  };
  const schedule = () => { if (!st.timer) st.timer = setTimeout(send, opts.throttleMs); };
  const attach = () => {
    const c = q(document, opts.container);
    if (c === st.attached && c && c.isConnected) return;
    if (st.observer) st.observer.disconnect();
    st.attached = c;
    if (!c) { try { g[opts.binding]({ items: [], at: Date.now(), missing: true }); } catch (e) {} return; }
    st.observer = new MutationObserver(schedule);
    st.observer.observe(c, { childList: true, subtree: true, characterData: true });
    try { g[opts.binding]({ items: [], at: Date.now(), attached: true }); } catch (e) {}
    schedule();
  };
  st.uninstall = () => { if (st.observer) st.observer.disconnect(); clearInterval(st.interval); clearTimeout(st.timer); g.__capState = null; };
  st.interval = setInterval(attach, 1000);
  g.__capState = st;
  attach();
  return true;
}`;

interface Batch {
  items: CaptionItem[];
  at: number;
  missing?: boolean;
  attached?: boolean;
}

export interface CaptureOptions {
  onLine: (line: CommittedLine) => void;
  /** Called by the health check when HEALTH_ACTION=reenable. */
  reenableCaptions: () => Promise<boolean>;
}

export class CaptionCapture {
  readonly tracker: UtteranceTracker;
  private tickTimer: NodeJS.Timeout | null = null;
  private bound = false;
  private lastBatchAt = 0;
  private lastWarnAt = 0;
  private containerMissing = false;
  private startedAt = 0;
  private batches = 0;

  constructor(
    private readonly page: Page,
    private readonly cfg: Config,
    private readonly opts: CaptureOptions,
  ) {
    this.tracker = new UtteranceTracker({
      idleMs: cfg.commitIdleMs,
      onCommit: (l) => opts.onLine(l),
      onDebug: (m) => log.debug(`[tracker] ${m}`),
    });
  }

  async start(): Promise<void> {
    if (!this.bound) {
      await this.page.exposeBinding(BINDING, (_src, batch: Batch) => this.onBatch(batch));
      this.bound = true;
    }
    await this.install();
    this.startedAt = Date.now();
    this.tracker.lastActivity = Date.now();
    this.tickTimer = setInterval(() => void this.tick(), 500);
    log.info(`caption capture started (commit after ${this.cfg.commitIdleMs}ms idle)`);
  }

  private async install(): Promise<void> {
    const d = selectors.captions.dom;
    const opts = { container: d.container, text: d.text, speaker: d.speaker, binding: BINDING, throttleMs: 150 };
    await this.page.evaluate(`(${PAGE_SCRIPT})(${JSON.stringify(opts)})`);
  }

  /** Re-install the observer (HEALTH_ACTION=restart). */
  async restart(): Promise<void> {
    log.warn('restarting caption observer');
    await this.install();
  }

  private onBatch(b: Batch): void {
    this.batches++;
    if (b.attached) {
      this.containerMissing = false;
      log.info('caption observer attached to container');
      return;
    }
    if (b.missing) {
      if (!this.containerMissing) log.warn('caption container not found (captions turned off or UI changed?)');
      this.containerMissing = true;
      return;
    }
    this.lastBatchAt = b.at;
    log.debug(`[batch] ${b.items.length} items: ${JSON.stringify(b.items.map((i) => `${i.id}|${i.speaker}|${i.text}`)).slice(0, 400)}`);
    this.tracker.update(b.items, Date.now());
  }

  private async tick(): Promise<void> {
    const now = Date.now();
    this.tracker.tick(now);

    const idle = now - Math.max(this.tracker.lastActivity, this.startedAt);
    if (idle >= this.cfg.healthIdleMs && now - this.lastWarnAt >= this.cfg.healthIdleMs) {
      this.lastWarnAt = now;
      log.warn(
        `no caption activity for ${Math.round(idle / 1000)}s` +
          (this.containerMissing ? ' (caption container missing)' : '') +
          ` [batches so far: ${this.batches}, action: ${this.cfg.healthAction}]`,
      );
      try {
        // No container means captions are off, so turn them on whatever the health action
        if (this.cfg.healthAction === 'reenable' || this.containerMissing) {
          const ok = await this.opts.reenableCaptions();
          log.info(`health: re-enable captions -> ${ok ? 'ok' : 'failed'}`);
          await this.restart();
        } else if (this.cfg.healthAction === 'restart') {
          await this.restart();
        }
      } catch (e) {
        log.warn(`health action failed: ${(e as Error).message}`);
      }
    }
  }

  async stop(): Promise<void> {
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.tickTimer = null;
    this.tracker.flush();
    await this.page.evaluate('window.__capState && window.__capState.uninstall()').catch(() => {});
    log.info('caption capture stopped (pending lines flushed)');
  }
}
