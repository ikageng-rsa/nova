import { mkdirSync, writeFileSync } from 'node:fs';
import { join as pathJoin } from 'node:path';
import type { Page } from 'playwright';
import { loadConfig, type Config } from './config';
import { log, setDebug } from './log';
import { selectors } from './selectors';
import { CaptionCapture, JsonlWriter } from './captions';
import { ChatSender, discoverChat } from './chat';
import { AckHandler, N8nHandler, type RequestHandler } from './handler';
import { WakeListener } from './wake';
import { appendFileSync } from 'node:fs';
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
  type Session,
} from './join';

const EXIT = { OK: 0, ERROR: 1, LOBBY_TIMEOUT: 2, REFUSED: 3, BLOCKED: 4 } as const;

let stopRequested = false;
let stopResolve: () => void = () => {};
const stopPromise = new Promise<void>((r) => (stopResolve = r));

function requestStop(why: string): void {
  if (stopRequested) {
    log.warn('second stop signal: exiting immediately');
    process.exit(EXIT.ERROR);
  }
  stopRequested = true;
  log.info(`stop requested (${why}); leaving cleanly...`);
  stopResolve();
}
process.on('SIGINT', () => requestStop('Ctrl+C'));
process.on('SIGTERM', () => requestStop('SIGTERM'));

const sleep = (ms: number) => Promise.race([new Promise((r) => setTimeout(r, ms)), stopPromise]);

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
      out.push({ tag: el.tagName.toLowerCase(), ariaLiveRegion: el.getAttribute('aria-live'), dataTid: el.getAttribute('data-tid'), text: ((el as HTMLElement).innerText ?? '').slice(0, 200) });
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

async function snapshotLoop(page: Page, cfg: Config): Promise<void> {
  log.info(`SNAPSHOT MODE: unmute and speak in the meeting. Waiting up to ${cfg.snapshotSeconds}s for caption text.`);
  const end = Date.now() + cfg.snapshotSeconds * 1000;
  let n = 0;
  let lastSnap = 0;
  let seenAt = 0;
  let afterSeen = 0;
  const snap = async (label: string) => {
    n++;
    lastSnap = Date.now();
    await dumpDebug(page, cfg, `snapshot-${n}-${label}`);
    await discoverCaptionCandidates(page, cfg, n);
  };
  while (!stopRequested && Date.now() < end) {
    await sleep(seenAt ? 4_000 : 2_000);
    if (stopRequested) break;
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
    if (seenAt) {
      log.info(`caption list now: ${JSON.stringify(text.slice(-160))}`);
      await snap('captions');
      if (++afterSeen >= 5) {
        log.info('captured 5 snapshots with captions; done');
        return;
      }
    } else if (Date.now() - lastSnap > 15_000) {
      await snap('waiting');
    }
  }
  if (!seenAt) log.warn(`no caption text appeared within ${cfg.snapshotSeconds}s (is anyone unmuted and speaking?)`);
}

let capture: CaptionCapture | null = null;

async function watchMeeting(page: Page, cfg: Config): Promise<string> {
  let notIn = 0;
  let last = 'IN_MEETING';
  let lastReading = '';
  let aloneSince = 0;
  let dumpedHidden = false;
  const deadline = cfg.runSeconds ? Date.now() + cfg.runSeconds * 1000 : Infinity;
  while (!stopRequested) {
    await sleep(2_000);
    if (stopRequested) break;
    if (Date.now() > deadline) {
      log.info(`RUN_SECONDS=${cfg.runSeconds} reached; leaving`);
      return 'STOP';
    }
    const state = await detectState(page).catch(() => 'ERROR' as const);
    if (state === 'IN_MEETING') {
      notIn = 0;
      if (cfg.aloneTimeoutMs > 0) {
        const { count, source } = await participantCount(page);
        const reading = `${count ?? 'unreadable'} (${source})`;
        if (reading !== lastReading) {
          log.info(`participants (including the bot): ${reading}`);
          lastReading = reading;
          if (source === 'badge-hidden' && !dumpedHidden) {
            dumpedHidden = true;
            await dumpDebug(page, cfg, 'participants-badge-hidden', 'states');
          }
        }
        if (count === 1) {
          if (!aloneSince) {
            aloneSince = Date.now();
            log.warn(`bot is the only participant; leaving in ${cfg.aloneTimeoutMs / 1000}s unless someone joins`);
          } else if (Date.now() - aloneSince >= cfg.aloneTimeoutMs) {
            log.info(`alone for ${cfg.aloneTimeoutMs / 1000}s; leaving`);
            return 'ALONE';
          }
        } else if (aloneSince) {
          log.info('someone joined; staying');
          aloneSince = 0;
        }
      }
      continue;
    }
    if (state !== last) log.info(`STATE IN_MEETING -> ${state} (checking)`);
    last = state;
    if (++notIn >= 3) {
      await dumpDebug(page, cfg, state, 'states');
      return state;
    }
  }
  return 'STOP';
}

async function main(): Promise<number> {
  const cfg = loadConfig();
  setDebug(cfg.debug);
  log.info(`platform ${process.platform} ${process.arch}, node ${process.version}`);
  if (cfg.botName !== cfg.botNameRequested) {
    log.warn(`Teams only allows letters, numbers, spaces and - ' . _ @ in guest names: "${cfg.botNameRequested}" -> "${cfg.botName}"`);
  }
  log.info(`bot name "${cfg.botName}", output slug "${cfg.meetingSlug}"`);

  let session: Session | null = null;
  try {
    session = await launch(cfg);
    const { page } = session;

    await Promise.race([joinMeeting(page, cfg), stopPromise]);
    if (stopRequested) return EXIT.OK;

    const on = await enableCaptions(page, cfg);
    if (on) await setSpokenLanguage(page, cfg);
    else log.warn('captions not confirmed on; capture will still watch for the caption container');
    await dumpDebug(page, cfg, on ? 'captions-on' : 'captions-off', 'states');

    if (cfg.snapshotOnly) {
      await snapshotLoop(page, cfg);
      await leaveMeeting(page);
      return EXIT.OK;
    }

    let onReplySent: (text: string, at: Date) => void = () => {};
    const chat = new ChatSender(page, cfg, (text, at) => onReplySent(text, at));

    if (cfg.chatDiscover) {
      await discoverChat(page, cfg, 'before-open');
      const open = await chat.ensureOpen();
      await discoverChat(page, cfg, open ? 'open' : 'open-failed');
      if (open) {
        chat.post(`${cfg.botName} is connected (test message)`);
        await sleep(15_000);
        await discoverChat(page, cfg, 'after-send');
      } else {
        log.warn(`chat discovery: ${chat.unavailable}`);
      }
      await leaveMeeting(page);
      return EXIT.OK;
    }

    const writer = new JsonlWriter(cfg.outputDir, cfg.meetingSlug);
    const wakeLog = writer.path.replace(/\.jsonl$/, '.wake.jsonl');
    const handler: RequestHandler =
      cfg.handler === 'n8n'
        ? new N8nHandler({ url: cfg.n8n.url, token: cfg.n8n.token, timeoutMs: cfg.n8n.timeoutMs, meeting: cfg.meetingSlug, botName: cfg.botName })
        : new AckHandler();
    if (cfg.handler === 'n8n') log.info(`n8n handler: ${new URL(cfg.n8n.url).origin}${new URL(cfg.n8n.url).pathname} (timeout ${cfg.n8n.timeoutMs / 1000}s)`);
    log.info(`writing committed lines to ${writer.path}`);

    let wake: WakeListener | null = null;
    let wakeTimer: NodeJS.Timeout | null = null;
    if (cfg.wake.enabled) {
      wake = new WakeListener({
        ...cfg.wake,
        onDebug: (m) => log.debug(`[wake] ${m}`),
        onRequest: (req) => {
          log.info(`WAKE from ${req.speaker} (heard "${req.matched}"): ${JSON.stringify(req.request)}`);
          appendFileSync(wakeLog, JSON.stringify({ ...req, contextLines: req.context.length }) + '\n');
          void handler
            .handle(req)
            .then((reply) => {
              if (!reply) return;
              if (cfg.chatReplies) chat.post(reply);
              else log.info(`reply (chat disabled): ${reply}`);
            })
            .catch((e: Error & { userNote?: string }) => {
              log.warn(`handler "${handler.name}" failed: ${e.message}`);
              if (e.userNote && cfg.chatReplies) chat.post(e.userNote);
            });
        },
      });
      wakeTimer = setInterval(() => wake?.tick(Date.now()), 500);
      log.info(`wake word on: ${cfg.wake.words.join(', ')} (+${cfg.wake.variants.length} variants), handler "${handler.name}", chat replies ${cfg.chatReplies ? 'on' : 'off'}`);
    }

    onReplySent = (text, at) => {
      const line = { speaker: cfg.botName, text, ts: at.toISOString() };
      writer.write({ ...line, source: 'chat' });
      wake?.addContext(line);
    };

    let lines = 0;
    capture = new CaptionCapture(page, cfg, {
      onLine: (l) => {
        lines++;
        process.stdout.write(JSON.stringify(l) + '\n');
        writer.write(l);
        wake?.onLine(l, Date.now());
      },
      reenableCaptions: () => enableCaptions(page, cfg),
    });
    await capture.start();

    if (wake && cfg.chatReplies) {
      void chat.ensureOpen().then((ok) => log.info(ok ? 'chat ready for replies' : `chat not available: ${chat.unavailable}`));
    }

    const end = await watchMeeting(page, cfg);
    log.info(`meeting watch ended: ${end}`);
    await capture.stop();
    capture = null;
    if (wakeTimer) clearInterval(wakeTimer);
    wake?.flush();
    log.info(`${lines} line(s) committed to ${writer.path}`);
    if (end === 'STOP' || end === 'ALONE') await leaveMeeting(page);
    return EXIT.OK;
  } catch (e) {
    if (e instanceof JoinError) {
      log.error(`${e.state}: ${e.message}`);
      if (e.state === 'LOBBY_TIMEOUT') return EXIT.LOBBY_TIMEOUT;
      if (e.state === 'BLOCKED') return EXIT.BLOCKED;
      if (e.state === 'ENDED' || e.state === 'LEFT') return EXIT.OK;
      if (e.state === 'DENIED' || e.state === 'REMOVED') return EXIT.REFUSED;
    } else {
      log.error((e as Error).stack ?? String(e));
    }
    if (session) await dumpDebug(session.page, cfg, 'error').catch(() => {});
    return EXIT.ERROR;
  } finally {
    if (capture) await capture.stop().catch(() => {});
    if (session) {
      if (stopRequested) await leaveMeeting(session.page);
      await session.browser.close().catch(() => {});
      log.info('browser closed');
    }
  }
}

main().then(
  (code) => process.exit(code),
  (e) => {
    log.error(e);
    process.exit(EXIT.ERROR);
  },
);
