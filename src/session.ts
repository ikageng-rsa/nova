import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join as pathJoin } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Page } from 'playwright';
import type { Config } from './config';
import { log } from './log';
import { selectors } from './selectors';
import { CaptionCapture, JsonlWriter, type CommittedLine } from './captions';
import { ChatSender, discoverChat } from './chat';
import { AckHandler, N8nHandler, type RequestHandler } from './handler';
import { WakeListener } from './wake';
import {
  JoinError,
  detectState,
  dumpDebug,
  enableCaptions,
  joinMeeting,
  launch,
  leaveMeeting,
  participantCount,
  setSpokenLanguage,
  type Session as Browser,
} from './join';

/** What the bot needs to join; n8n looks up the rest of the invite by eventId. */
export interface MeetingMeta {
  meetingUrl: string;
  /** Calendar event id, returned when the session ends and used to avoid double joins. */
  eventId?: string;
}

/** Short stable hash (cyrb53, base 36), the same one the n8n workflows use. */
export function shortHash(str: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** The agent's memory key: per calendar event, else per meeting link. */
export function meetingMemoryKey(meta: MeetingMeta): string {
  const id = meta.eventId?.trim() || meta.meetingUrl.split('?')[0].replace(/\/+$/, '').toLowerCase();
  return `chat-${shortHash(id)}`;
}

/** A transcript line; `source: "chat"` marks the bot's own chat replies. */
export type TranscriptLine = CommittedLine & { source?: 'chat' };

export type SessionStatus = 'starting' | 'joining' | 'in_meeting' | 'leaving' | 'ended';

/** Why the session ended: a JoinError state, a watch result, or ERROR. */
export type EndReason =
  | 'ALONE'
  | 'STOP'
  | 'ENDED'
  | 'LEFT'
  | 'REMOVED'
  | 'DENIED'
  | 'LOBBY_TIMEOUT'
  | 'JOIN_TIMEOUT'
  | 'BLOCKED'
  | 'ERROR'
  | string;

/** POSTed to n8n when the session ends; n8n joins it to the invite via eventId. */
export interface SessionResult {
  sessionId: string;
  eventId?: string;
  meetingUrl: string;
  botName: string;
  /** True if the bot got into the meeting (whatever happened after). */
  joined: boolean;
  endReason: EndReason;
  error?: string;
  startedAt: string;
  joinedAt?: string;
  endedAt: string;
  transcriptPath?: string;
  /** Spoken lines (captions) and the bot's own chat replies, in order. */
  transcript: TranscriptLine[];
  wakeRequests: number;
}

/** Public view of a session for GET /sessions. */
export interface SessionInfo {
  sessionId: string;
  status: SessionStatus;
  meeting: MeetingMeta;
  startedAt: string;
  joinedAt?: string;
  lines: number;
  endReason?: EndReason;
}

const shortId = () => randomUUID().slice(0, 8);

/** One bot instance in one meeting: launch, join, capture, answer, leave. */
export class MeetingSession {
  readonly id = shortId();
  readonly startedAt = new Date();
  status: SessionStatus = 'starting';
  joinedAt?: Date;
  endReason?: EndReason;
  readonly cfg: Config;

  private stopReason: string | null = null;
  private stopResolve: () => void = () => {};
  private readonly stopPromise = new Promise<void>((r) => (this.stopResolve = r));
  private readonly transcript: TranscriptLine[] = [];

  constructor(
    base: Config,
    readonly meta: MeetingMeta,
  ) {
    const slug = base.serve ? 'meeting' : base.meetingSlug;
    this.cfg = { ...base, meetingUrl: meta.meetingUrl, meetingSlug: `${slug}-${this.id}` };
  }

  get stopRequested(): boolean {
    return this.stopReason !== null;
  }

  /** Ask the session to leave the meeting cleanly. */
  stop(why: string): void {
    if (this.stopReason !== null) return;
    this.stopReason = why;
    log.info(`[${this.id}] stop requested (${why}); leaving cleanly...`);
    this.stopResolve();
  }

  info(): SessionInfo {
    return {
      sessionId: this.id,
      status: this.status,
      meeting: this.meta,
      startedAt: this.startedAt.toISOString(),
      joinedAt: this.joinedAt?.toISOString(),
      lines: this.transcript.length,
      endReason: this.endReason,
    };
  }

  private sleep(ms: number): Promise<unknown> {
    return Promise.race([new Promise((r) => setTimeout(r, ms)), this.stopPromise]);
  }

  /** Runs the whole session; never throws. */
  async run(): Promise<SessionResult> {
    const cfg = this.cfg;
    let browser: Browser | null = null;
    let capture: CaptionCapture | null = null;
    let wakeTimer: NodeJS.Timeout | null = null;
    let wake: WakeListener | null = null;
    let writer: JsonlWriter | null = null;
    let wakeRequests = 0;
    let error: string | undefined;
    let endReason: EndReason = 'ERROR';

    log.info(`[${this.id}] session starting${this.meta.eventId ? ` for event ${this.meta.eventId}` : ''} as "${cfg.botName}"`);
    try {
      browser = await launch(cfg);
      const { page } = browser;

      this.status = 'joining';
      await Promise.race([joinMeeting(page, cfg), this.stopPromise]);
      if (this.stopRequested) {
        endReason = 'STOP';
        return this.result(endReason, wakeRequests, writer, error);
      }
      this.status = 'in_meeting';
      this.joinedAt = new Date();

      // A slow page can swallow the first attempt
      let on = false;
      for (let attempt = 1; attempt <= 3 && !on; attempt++) {
        if (attempt > 1) {
          log.warn(`[${this.id}] captions not on yet; trying again in 10s (attempt ${attempt} of 3)`);
          await page.keyboard.press('Escape').catch(() => {});
          await this.sleep(10_000);
        }
        on = await enableCaptions(page, cfg);
      }
      if (on) await setSpokenLanguage(page, cfg);
      else log.warn(`[${this.id}] captions not confirmed on; capture will still watch for the caption container`);
      await dumpDebug(page, cfg, on ? 'captions-on' : 'captions-off', 'states');

      if (cfg.snapshotOnly) {
        await snapshotLoop(page, cfg, this);
        await leaveMeeting(page);
        endReason = 'STOP';
        return this.result(endReason, wakeRequests, writer, error);
      }

      // Replies aren't in the captions, so record them in the transcript and wake context
      let onReplySent: (text: string, at: Date) => void = () => {};
      const chat = new ChatSender(page, cfg, (text, at) => onReplySent(text, at));

      if (cfg.chatDiscover) {
        await discoverChat(page, cfg, 'before-open');
        const open = await chat.ensureOpen();
        await discoverChat(page, cfg, open ? 'open' : 'open-failed');
        if (open) {
          chat.post(`${cfg.botName} is connected (test message)`);
          await this.sleep(15_000);
          await discoverChat(page, cfg, 'after-send');
        } else {
          log.warn(`[${this.id}] chat discovery: ${chat.unavailable}`);
        }
        await leaveMeeting(page);
        endReason = 'STOP';
        return this.result(endReason, wakeRequests, writer, error);
      }

      writer = new JsonlWriter(cfg.outputDir, cfg.meetingSlug);
      const wakeLog = writer.path.replace(/\.jsonl$/, '.wake.jsonl');
      const handler: RequestHandler =
        cfg.handler === 'n8n'
          ? new N8nHandler({
              url: cfg.n8n.url,
              token: cfg.n8n.token,
              timeoutMs: cfg.n8n.timeoutMs,
              meeting: meetingMemoryKey(this.meta),
              botName: cfg.botName,
            })
          : new AckHandler();
      if (cfg.handler === 'n8n') {
        const u = new URL(cfg.n8n.url);
        log.info(`[${this.id}] n8n handler: ${u.origin}${u.pathname} (timeout ${cfg.n8n.timeoutMs / 1000}s)`);
      }
      log.info(`[${this.id}] writing committed lines to ${writer.path}`);

      if (cfg.wake.enabled) {
        wake = new WakeListener({
          ...cfg.wake,
          onDebug: (m) => log.debug(`[${this.id}] [wake] ${m}`),
          onRequest: (req) => {
            wakeRequests++;
            log.info(`[${this.id}] WAKE from ${req.speaker} (heard "${req.matched}"): ${JSON.stringify(req.request)}`);
            appendFileSync(wakeLog, JSON.stringify({ ...req, contextLines: req.context.length }) + '\n');
            void handler
              .handle(req)
              .then((reply) => {
                if (!reply) {
                  log.info(`[${this.id}] Nova chose not to reply (not addressed to it, or nothing needed)`);
                  return;
                }
                if (cfg.chatReplies) chat.post(reply);
                else log.info(`[${this.id}] reply (chat disabled): ${reply}`);
              })
              .catch((e: Error & { userNote?: string }) => {
                log.warn(`[${this.id}] handler "${handler.name}" failed: ${e.message}`);
                if (e.userNote && cfg.chatReplies) chat.post(e.userNote);
              });
          },
        });
        wakeTimer = setInterval(() => wake?.tick(Date.now()), 500);
        log.info(
          `[${this.id}] wake word on: ${cfg.wake.words.join(', ')} (+${cfg.wake.variants.length} variants), handler "${handler.name}", chat replies ${cfg.chatReplies ? 'on' : 'off'}`,
        );
      }

      const w = writer;
      onReplySent = (text, at) => {
        const line = { speaker: cfg.botName, text, ts: at.toISOString() };
        const t: TranscriptLine = { ...line, source: 'chat' };
        this.transcript.push(t);
        w.write(t);
        wake?.addContext(line);
      };

      capture = new CaptionCapture(page, cfg, {
        onLine: (l) => {
          this.transcript.push(l);
          process.stdout.write(JSON.stringify(l) + '\n');
          w.write(l);
          wake?.onLine(l, Date.now());
        },
        reenableCaptions: () => enableCaptions(page, cfg),
      });
      await capture.start();

      // Open the chat early; it loads slowly
      if (wake && cfg.chatReplies) {
        void chat
          .ensureOpen()
          .then((ok) => log.info(`[${this.id}] ${ok ? 'chat ready for replies' : `chat not available: ${chat.unavailable}`}`));
      }

      endReason = await this.watch(page);
      log.info(`[${this.id}] meeting watch ended: ${endReason}`);
      this.status = 'leaving';
      await capture.stop();
      capture = null;
      if (wakeTimer) clearInterval(wakeTimer);
      wakeTimer = null;
      wake?.flush();
      log.info(`[${this.id}] ${this.transcript.length} line(s) committed to ${writer.path}`);
      if (endReason === 'STOP' || endReason === 'ALONE') await leaveMeeting(page);
    } catch (e) {
      if (e instanceof JoinError) {
        endReason = e.state;
        error = e.message;
        log.error(`[${this.id}] ${e.state}: ${e.message}`);
      } else {
        endReason = 'ERROR';
        error = (e as Error).message ?? String(e);
        log.error(`[${this.id}] ${(e as Error).stack ?? String(e)}`);
      }
      if (browser) await dumpDebug(browser.page, cfg, 'error').catch(() => {});
    } finally {
      if (wakeTimer) clearInterval(wakeTimer);
      if (capture) await capture.stop().catch(() => {});
      if (browser) {
        if (this.stopRequested && this.status === 'in_meeting') await leaveMeeting(browser.page);
        await browser.browser.close().catch(() => {});
        log.info(`[${this.id}] browser closed`);
      }
    }
    return this.result(endReason, wakeRequests, writer, error);
  }

  private result(endReason: EndReason, wakeRequests: number, writer: JsonlWriter | null, error?: string): SessionResult {
    this.status = 'ended';
    this.endReason = endReason;
    return {
      sessionId: this.id,
      eventId: this.meta.eventId,
      meetingUrl: this.meta.meetingUrl,
      botName: this.cfg.botName,
      joined: !!this.joinedAt,
      endReason,
      error,
      startedAt: this.startedAt.toISOString(),
      joinedAt: this.joinedAt?.toISOString(),
      endedAt: new Date().toISOString(),
      transcriptPath: writer?.path,
      transcript: [...this.transcript],
      wakeRequests,
    };
  }

  /** Polls until a stop (STOP), being alone (ALONE), or 3 polls out of the meeting (that state). */
  private async watch(page: Page): Promise<EndReason> {
    const cfg = this.cfg;
    let notIn = 0;
    let last = 'IN_MEETING';
    let lastReading = '';
    let aloneSince = 0;
    let dumpedHidden = false;
    const deadline = cfg.runSeconds ? Date.now() + cfg.runSeconds * 1000 : Infinity;
    while (!this.stopRequested) {
      await this.sleep(2_000);
      if (this.stopRequested) break;
      if (Date.now() > deadline) {
        log.info(`[${this.id}] RUN_SECONDS=${cfg.runSeconds} reached; leaving`);
        return 'STOP';
      }
      const state = await detectState(page).catch(() => 'ERROR' as const);
      if (state === 'IN_MEETING') {
        notIn = 0;
        if (cfg.aloneTimeoutMs > 0) {
          const { count, source } = await participantCount(page);
          const reading = `${count ?? 'unreadable'} (${source})`;
          if (reading !== lastReading) {
            log.info(`[${this.id}] participants (including the bot): ${reading}`);
            lastReading = reading;
            if (source === 'badge-hidden' && !dumpedHidden) {
              dumpedHidden = true;
              await dumpDebug(page, cfg, 'participants-badge-hidden', 'states');
            }
          }
          if (count === 1) {
            if (!aloneSince) {
              aloneSince = Date.now();
              log.warn(`[${this.id}] bot is the only participant; leaving in ${cfg.aloneTimeoutMs / 1000}s unless someone joins`);
            } else if (Date.now() - aloneSince >= cfg.aloneTimeoutMs) {
              log.info(`[${this.id}] alone for ${cfg.aloneTimeoutMs / 1000}s; leaving`);
              return 'ALONE';
            }
          } else if (aloneSince) {
            log.info(`[${this.id}] someone joined; staying`);
            aloneSince = 0;
          }
        }
        continue;
      }
      if (state !== last) log.info(`[${this.id}] STATE IN_MEETING -> ${state} (checking)`);
      last = state;
      if (++notIn >= 3) {
        await dumpDebug(page, cfg, state, 'states');
        return state;
      }
    }
    return 'STOP';
  }
}

// Session-ended hand-off to n8n

export interface SessionEndedOptions {
  url: string;
  token: string;
  timeoutMs: number;
  /** Attempts in total (1 = no retry). */
  attempts: number;
  /** Base delay between attempts (doubles each time). */
  retryDelayMs: number;
}

/** Saves the result as <file>.session.json and POSTs it to n8n with retries; never throws. */
export async function reportSessionEnded(result: SessionResult, opts: SessionEndedOptions | null, outputDir: string): Promise<boolean> {
  const file = result.transcriptPath
    ? result.transcriptPath.replace(/\.jsonl$/, '.session.json')
    : pathJoin(outputDir, `${result.startedAt.slice(0, 10)}-session-${result.sessionId}.session.json`);
  try {
    mkdirSync(outputDir, { recursive: true });
    writeFileSync(file, JSON.stringify(result, null, 2));
  } catch (e) {
    log.warn(`[${result.sessionId}] could not save ${file}: ${(e as Error).message}`);
  }
  if (!opts?.url) {
    log.info(`[${result.sessionId}] session result saved to ${file} (no N8N_SESSION_ENDED_URL set)`);
    return false;
  }
  for (let attempt = 1; attempt <= opts.attempts; attempt++) {
    try {
      const res = await fetch(opts.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(opts.token ? { 'x-bot-token': opts.token } : {}) },
        body: JSON.stringify(result),
        signal: AbortSignal.timeout(opts.timeoutMs),
      });
      if (res.ok) {
        log.info(`[${result.sessionId}] session result sent to n8n (${result.transcript.length} lines, ${result.endReason})`);
        return true;
      }
      throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    } catch (e) {
      log.warn(`[${result.sessionId}] session-ended webhook attempt ${attempt}/${opts.attempts} failed: ${(e as Error).message}`);
      if (attempt < opts.attempts) await new Promise((r) => setTimeout(r, opts.retryDelayMs * 2 ** (attempt - 1)));
    }
  }
  log.warn(`[${result.sessionId}] gave up sending the session result; it is saved in ${file}`);
  return false;
}

// --snapshot-only selector discovery

/** Lists elements that look caption-related, to help pick real selectors from a live page. */
async function discoverCaptionCandidates(page: Page, cfg: Config, n: number): Promise<void> {
  const pattern = selectors.captions.discoveryPattern.source;
  const found = await page.evaluate((src) => {
    const re = new RegExp(src, 'i');
    const out: Array<Record<string, unknown>> = [];
    for (const el of Array.from(document.querySelectorAll('*'))) {
      const attrs = Array.from(el.attributes)
        .filter((a) => re.test(a.name) || re.test(a.value))
        .map((a) => `${a.name}="${a.value.slice(0, 80)}"`);
      if (!attrs.length) continue;
      const h = el as HTMLElement;
      out.push({
        tag: el.tagName.toLowerCase(),
        matchingAttrs: attrs,
        dataTid: el.getAttribute('data-tid'),
        role: el.getAttribute('role'),
        ariaLive: el.getAttribute('aria-live'),
        children: el.children.length,
        visible: !!(h.offsetWidth || h.offsetHeight),
        text: (h.innerText ?? '').slice(0, 200),
      });
    }
    for (const el of Array.from(document.querySelectorAll('[aria-live]'))) {
      out.push({
        tag: el.tagName.toLowerCase(),
        ariaLiveRegion: el.getAttribute('aria-live'),
        dataTid: el.getAttribute('data-tid'),
        text: ((el as HTMLElement).innerText ?? '').slice(0, 200),
      });
    }
    return out;
  }, pattern);
  mkdirSync(cfg.debugDir, { recursive: true });
  const file = pathJoin(cfg.debugDir, `caption-candidates-${n}.json`);
  writeFileSync(file, JSON.stringify(found, null, 2));
  log.info(`caption candidates: ${found.length} elements -> ${file}`);
}

async function captionListText(page: Page): Promise<string> {
  return page
    .evaluate((sels) => {
      for (const s of sels) {
        const el = document.querySelector(s) as HTMLElement | null;
        if (el) return el.innerText.trim();
      }
      return '';
    }, selectors.captions.dom.list)
    .catch(() => '');
}

/** Stay in the meeting and snapshot the DOM until captions appear (see --snapshot-only). */
async function snapshotLoop(page: Page, cfg: Config, s: MeetingSession): Promise<void> {
  log.info(`SNAPSHOT MODE: unmute and speak in the meeting. Waiting up to ${cfg.snapshotSeconds}s for caption text.`);
  const end = Date.now() + cfg.snapshotSeconds * 1000;
  let n = 0;
  let lastSnap = 0;
  let seenAt = 0;
  let afterSeen = 0;
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  while (!s.stopRequested && Date.now() < end) {
    await wait(seenAt ? 4_000 : 2_000);
    if (s.stopRequested) break;
    const state = await detectState(page);
    if (state !== 'IN_MEETING') {
      log.info(`STATE IN_MEETING -> ${state}; stopping`);
      await dumpDebug(page, cfg, state, 'states');
      return;
    }
    const text = await captionListText(page);
    if (text && !seenAt) {
      seenAt = Date.now();
      log.info(`CAPTION TEXT APPEARED: ${JSON.stringify(text.slice(0, 160))}`);
    }
    if (seenAt || Date.now() - lastSnap > 15_000) {
      n++;
      lastSnap = Date.now();
      await dumpDebug(page, cfg, `snapshot-${n}-${seenAt ? 'captions' : 'waiting'}`);
      await discoverCaptionCandidates(page, cfg, n);
      if (seenAt && ++afterSeen >= 5) {
        log.info('captured 5 snapshots with captions; done');
        return;
      }
    }
  }
  if (!seenAt) log.warn(`no caption text appeared within ${cfg.snapshotSeconds}s (is anyone unmuted and speaking?)`);
}
