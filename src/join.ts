import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join as pathJoin } from 'node:path';
import type { Config } from './config';
import { log } from './log';
import { launcherQueryParams, selectors, type SelectorList } from './selectors';

export type JoinState =
  | 'LAUNCHER'
  | 'PREJOIN'
  | 'CONNECTING'
  | 'LOBBY'
  | 'IN_MEETING'
  | 'DENIED'
  | 'REMOVED'
  | 'ENDED'
  | 'LEFT'
  | 'BLOCKED'
  | 'SIGNIN_REQUIRED'
  | 'ERROR'
  | 'UNKNOWN';

export class JoinError extends Error {
  constructor(
    public readonly state: JoinState | 'LOBBY_TIMEOUT' | 'JOIN_TIMEOUT',
    message: string,
  ) {
    super(message);
  }
}

export interface Session {
  browser: Browser;
  context: BrowserContext;
  page: Page;
}

// debug dumps

function stamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

/** Save a screenshot plus the HTML of every frame to ./debug[/sub]/<ts>-<label>.* */
export async function dumpDebug(page: Page, cfg: Config, label: string, sub = ''): Promise<string> {
  const dir = sub ? pathJoin(cfg.debugDir, sub) : cfg.debugDir;
  mkdirSync(dir, { recursive: true });
  const base = pathJoin(dir, `${stamp()}-${label}`);
  try {
    await page.screenshot({ path: `${base}.png`, fullPage: false, timeout: 10_000 });
  } catch (e) {
    log.warn(`screenshot failed for ${label}: ${(e as Error).message}`);
  }
  try {
    const frames = page.frames();
    for (let i = 0; i < frames.length; i++) {
      const html = await withTimeout(frames[i].content(), 5_000, '');
      if (!html) continue;
      const file = i === 0 ? `${base}.html` : `${base}.frame${i}.html`;
      writeFileSync(file, `<!-- url: ${frames[i].url()} -->\n${html}`);
    }
  } catch (e) {
    log.warn(`html dump failed for ${label}: ${(e as Error).message}`);
  }
  log.info(`debug saved: ${base}.png/.html`);
  return base;
}

// helpers

/** Resolves `p`, or `fallback` after `ms`, so a hung page can't block the caller. */
export function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  let t: NodeJS.Timeout;
  return Promise.race([
    p.catch(() => fallback),
    new Promise<T>((r) => {
      t = setTimeout(() => r(fallback), ms);
    }),
  ]).finally(() => clearTimeout(t));
}

/** Find the first visible element across all frames matching any selector in the list. */
export async function findVisible(page: Page, list: SelectorList) {
  for (const sel of list) {
    for (const frame of page.frames()) {
      const loc = frame.locator(sel).first();
      if (await withTimeout(loc.isVisible({ timeout: 0 }), 3_000, false)) return { locator: loc, selector: sel, frame };
    }
  }
  return null;
}

export async function clickFirst(page: Page, list: SelectorList, what: string, waitMs = 0): Promise<string | null> {
  const deadline = Date.now() + waitMs;
  do {
    const hit = await findVisible(page, list);
    if (hit) {
      await hit.locator.click({ timeout: 5_000 });
      log.debug(`clicked ${what} via ${hit.selector}`);
      return hit.selector;
    }
    if (Date.now() < deadline) await page.waitForTimeout(300);
  } while (Date.now() < deadline);
  log.debug(`no visible ${what} (tried ${list.length} selectors)`);
  return null;
}

async function visibleText(page: Page): Promise<string> {
  const parts: string[] = [];
  for (const frame of page.frames()) {
    parts.push(await withTimeout(frame.evaluate(() => document.body?.innerText ?? ''), 3_000, ''));
  }
  return parts.join('\n');
}

const anyMatch = (text: string, res: RegExp[]) => res.find((r) => r.test(text));

// URL + launch

export function buildJoinUrl(raw: string, experience: 'web' | 'light' = 'web'): string {
  const url = new URL(raw);
  for (const [k, v] of Object.entries(launcherQueryParams)) url.searchParams.set(k, v);
  url.searchParams.set('lightExperience', experience === 'light' ? 'true' : 'false');
  return url.toString();
}

/** The anonymous web join URL the launcher builds; used as a fallback. */
export function directWebJoinUrl(raw: string): string {
  const u = new URL(raw);
  return `${u.origin}/v2/?meetingjoin=true#${u.pathname}${u.search}${u.search ? '&' : '?'}anon=true`;
}

export async function launch(cfg: Config): Promise<Session> {
  if (process.platform === 'linux' && !cfg.headless && !process.env.DISPLAY) {
    throw new Error('Headed mode on Linux needs a display. Run under Xvfb: xvfb-run -a npm start');
  }
  const browser = await chromium.launch({
    headless: cfg.headless,
    channel: cfg.headless ? 'chromium' : undefined,
    handleSIGINT: false,
    handleSIGTERM: false,
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--mute-audio',
      ...(cfg.disableHttp2 ? ['--disable-http2', '--disable-quic'] : []),
      // Off-screen window, kept from being throttled as occluded
      ...(cfg.browserMode === 'hidden'
        ? ['--window-position=-32000,-32000', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling']
        : []),
    ],
  });
  const context = await browser.newContext({
    userAgent: cfg.userAgent,
    viewport: { width: 1366, height: 768 },
    locale: 'en-GB',
    permissions: ['camera', 'microphone'],
  });
  const page = await context.newPage();
  if (cfg.debug) {
    page.on('console', (m) => {
      if (m.type() === 'error') log.debug(`[page console] ${m.text().slice(0, 300)}`);
    });
  }
  page.on('requestfailed', (r) => {
    const f = r.failure()?.errorText ?? '';
    if (/ERR_ABORTED|ERR_CACHE_MISS/.test(f)) return;
    log.warn(`request failed: ${f} ${r.method()} ${r.url().split('?')[0].slice(0, 160)}`);
  });
  page.on('framenavigated', (f) => {
    if (f === page.mainFrame()) log.debug(`navigated: ${f.url()}`);
  });
  log.info(`browser: Chromium ${browser.version()} ${cfg.browserMode.toUpperCase()}`);
  log.info(`user agent: ${cfg.userAgent}`);
  if (cfg.disableHttp2) log.info('HTTP/2 and QUIC disabled');
  return { browser, context, page };
}

// state detection

/** Detect the current state; a hung page reads as UNKNOWN after 8 s instead of blocking. */
export function detectState(page: Page): Promise<JoinState> {
  return withTimeout(detectStateInner(page), 8_000, 'UNKNOWN' as JoinState);
}

async function detectStateInner(page: Page): Promise<JoinState> {
  if (selectors.endStates.signInHosts.some((h) => new URL(page.url()).hostname.endsWith(h))) return 'SIGNIN_REQUIRED';
  const text = await visibleText(page);
  const es = selectors.endStates;

  // Lobby first: the lobby screen can show a Leave button
  if (anyMatch(text, selectors.lobby.text)) return 'LOBBY';
  if (await findVisible(page, selectors.inMeeting.markers)) return 'IN_MEETING';
  if (anyMatch(text, es.deniedText)) return 'DENIED';
  if (anyMatch(text, es.removedText)) return 'REMOVED';
  if (anyMatch(text, es.endedText)) return 'ENDED';
  if (anyMatch(text, es.blockedText)) return 'BLOCKED';
  if (anyMatch(text, selectors.connecting.text)) return 'CONNECTING';
  if (
    (await findVisible(page, selectors.prejoin.nameInput)) ||
    (await findVisible(page, selectors.prejoin.joinButton))
  )
    return 'PREJOIN';
  if ((await findVisible(page, selectors.launcher.continueInBrowser)) || anyMatch(text, selectors.launcher.text))
    return 'LAUNCHER';
  if (anyMatch(text, es.leftText)) return 'LEFT';
  if (anyMatch(text, es.errorText)) return 'ERROR';
  return 'UNKNOWN';
}

/** Reads on/off from aria-checked / aria-pressed / checked. Returns null if unknown. */
async function toggleIsOn(page: Page, list: SelectorList): Promise<{ on: boolean | null; sel: string } | null> {
  const hit = await findVisible(page, list);
  if (!hit) return null;
  const on = await hit.locator.evaluate((el) => {
    const a = el.getAttribute('aria-checked') ?? el.getAttribute('aria-pressed');
    if (a === 'true') return true;
    if (a === 'false') return false;
    if (el instanceof HTMLInputElement) return el.checked;
    const inner = el.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
    return inner ? inner.checked : null;
  });
  return { on, sel: hit.selector };
}

async function ensureOff(page: Page, list: SelectorList, what: string): Promise<void> {
  const s = await toggleIsOn(page, list);
  if (!s) {
    log.warn(`${what} toggle not found on pre-join screen; cannot confirm it is off`);
    return;
  }
  if (s.on === null) {
    log.warn(`${what} toggle found (${s.sel}) but its state is unreadable`);
    return;
  }
  if (s.on) {
    await clickFirst(page, [s.sel], `${what} toggle`);
    await page.waitForTimeout(400);
    const after = await toggleIsOn(page, [s.sel]);
    log.info(`${what}: was ON, clicked, now ${after?.on ? 'ON (!)' : 'OFF'}`);
  } else {
    log.info(`${what}: already OFF`);
  }
}

async function fillPrejoin(page: Page, cfg: Config): Promise<boolean> {
  await clickFirst(page, selectors.dismissDialogs, 'dialog dismiss');
  const input = await findVisible(page, selectors.prejoin.nameInput);
  if (input) {
    await input.locator.fill(cfg.botName);
    log.info(`entered display name "${cfg.botName}" (${input.selector})`);
  } else {
    log.warn('display name input not found (maybe signed in or already filled)');
  }
  await ensureOff(page, selectors.prejoin.cameraToggle, 'camera');
  await ensureOff(page, selectors.prejoin.micToggle, 'mic');

  const btn = await findVisible(page, selectors.prejoin.joinButton);
  if (btn && !(await btn.locator.isEnabled().catch(() => true))) {
    await page.waitForTimeout(1_500);
    if (!(await btn.locator.isEnabled().catch(() => true))) {
      const msg = await page
        .locator('[role="alert"], [id*="validation" i], [class*="validation" i], [role="tooltip"]')
        .allInnerTexts()
        .then((t) => t.map((s) => s.trim()).filter(Boolean).join(' | '))
        .catch(() => '');
      await dumpDebug(page, cfg, 'join-disabled');
      throw new JoinError('ERROR', `Join button is disabled${msg ? `: ${msg}` : ' (no validation message found)'}`);
    }
  }
  let clicked: string | null;
  try {
    clicked = await clickFirst(page, selectors.prejoin.joinButton, 'Join button', 5_000);
  } catch (e) {
    // A slow click usually went through; the join loop clicks again if Join stays enabled
    log.warn(`Join click did not finish (${(e as Error).message.split('\n')[0]}); assuming it went through and watching the meeting state`);
    return true;
  }
  if (!clicked) {
    log.warn('Join button not found');
    return false;
  }
  log.info(`clicked Join (${clicked})`);
  return true;
}

// join flow

/** Runs the join state machine until IN_MEETING; throws JoinError for any terminal state. */
export async function joinMeeting(page: Page, cfg: Config): Promise<void> {
  const url = buildJoinUrl(cfg.meetingUrl, cfg.joinExperience);
  log.info(`opening meeting link (browser join params added, experience=${cfg.joinExperience})`);
  log.debug(`join url: ${url}`);
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });

  let prev: JoinState | null = null;
  let joinSubmittedAt = 0;
  let launcherClickAt = 0;
  let launcherClicks = 0;
  let stuckSince = 0;
  let reloads = 0;
  let signinReloads = 0;
  let lobbySince = 0;
  const started = Date.now();

  for (;;) {
    const state = await detectState(page);
    if (state !== prev) {
      log.info(`STATE ${prev ?? '-'} -> ${state}   (${page.url().split('?')[0]})`);
      await dumpDebug(page, cfg, state, 'states');
      prev = state;
    } else {
      log.debug(`state ${state}`);
    }

    switch (state) {
      case 'LAUNCHER':
        if (Date.now() - launcherClickAt > 5_000) {
          launcherClickAt = Date.now();
          launcherClicks++;
          if (launcherClicks <= 2) {
            const sel = await clickFirst(page, selectors.launcher.continueInBrowser, 'Continue on this browser');
            if (sel) log.info(`clicked "continue in browser" (${sel}), attempt ${launcherClicks}`);
          } else if (launcherClicks === 3) {
            const direct = directWebJoinUrl(cfg.meetingUrl);
            log.warn('launcher button did not navigate; going to the web join URL directly');
            log.debug(`direct url: ${direct}`);
            await page.goto(direct, { waitUntil: 'domcontentloaded', timeout: 60_000 });
          }
        }
        break;
      case 'PREJOIN':
        if (!joinSubmittedAt) {
          if (await fillPrejoin(page, cfg)) joinSubmittedAt = Date.now();
        } else if (Date.now() - joinSubmittedAt > cfg.connectPatienceMs) {
          const btn = await findVisible(page, selectors.prejoin.joinButton);
          if (btn && (await withTimeout(btn.locator.isEnabled(), 3_000, false))) {
            log.warn(`still on pre-join ${cfg.connectPatienceMs / 1000}s after Join with Join enabled; clicking Join again`);
            await btn.locator.click({ timeout: 5_000 }).catch(() => {});
          }
          joinSubmittedAt = Date.now();
        }
        break;
      case 'CONNECTING':
        if (prev !== 'CONNECTING') log.info('Teams is connecting; waiting');
        break;
      case 'LOBBY':
        if (!lobbySince) {
          lobbySince = Date.now();
          log.info(`in lobby; waiting up to ${cfg.lobbyTimeoutMs / 1000}s for the host to admit "${cfg.botName}"`);
        }
        if (Date.now() - lobbySince > cfg.lobbyTimeoutMs) {
          await dumpDebug(page, cfg, 'lobby-timeout');
          throw new JoinError('LOBBY_TIMEOUT', `not admitted within ${cfg.lobbyTimeoutMs / 1000}s`);
        }
        break;
      case 'IN_MEETING':
        log.info('admitted: in the meeting');
        return;
      case 'DENIED':
      case 'REMOVED':
      case 'ENDED':
      case 'LEFT':
        throw new JoinError(state, `join ended with state ${state}`);
      case 'SIGNIN_REQUIRED':
        // Reload once, then stop; the bot never signs in
        await dumpDebug(page, cfg, 'signin-required');
        if (signinReloads < 1) {
          signinReloads++;
          log.warn('Teams redirected to Microsoft sign-in instead of the guest flow; reloading the join URL once');
          await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch((e) => log.warn(`reload failed: ${(e as Error).message}`));
          stuckSince = 0;
          break;
        }
        throw new JoinError(
          'BLOCKED',
          'Teams keeps redirecting to Microsoft sign-in instead of the guest join flow. The bot does not sign in; stopping. Try headed mode.',
        );
      case 'BLOCKED':
        await dumpDebug(page, cfg, 'blocked');
        throw new JoinError('BLOCKED', 'Teams blocked or refused this browser. Not attempting any workaround; stopping.');
      case 'ERROR':
      case 'UNKNOWN':
        // Slow loads are normal; reload once after loadPatienceMs
        if (!stuckSince) stuckSince = Date.now();
        if (Date.now() - stuckSince > cfg.loadPatienceMs && reloads < 1) {
          reloads++;
          log.warn(`still loading after ${cfg.loadPatienceMs / 1000}s; reloading join URL once`);
          await dumpDebug(page, cfg, `stuck-${state}-retry${reloads}`);
          await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch((e) => log.warn(`reload failed: ${(e as Error).message}`));
          stuckSince = 0;
          launcherClicks = 0;
        }
        break;
    }
    if (state !== 'UNKNOWN' && state !== 'ERROR') stuckSince = 0;

    // Lobby time doesn't count towards the join timeout
    const elapsed = Date.now() - started - (lobbySince ? Date.now() - lobbySince : 0);
    if (!lobbySince && elapsed > cfg.joinTimeoutMs) {
      await dumpDebug(page, cfg, `join-timeout-${state}`);
      throw new JoinError('JOIN_TIMEOUT', `could not reach the lobby or meeting within ${cfg.joinTimeoutMs / 1000}s (last state ${state})`);
    }
    await page.waitForTimeout(500);
  }
}

// captions UI

export async function captionContainerVisible(page: Page): Promise<boolean> {
  return !!(await findVisible(page, selectors.captions.dom.container));
}

/** Press Escape until no menu is open (submenus need one press per level). */
async function closeMenus(page: Page): Promise<void> {
  for (let i = 0; i < 4; i++) {
    if (!(await findVisible(page, selectors.captionsMenu.openMenu))) return;
    await page.keyboard.press('Escape').catch(() => {});
    await page.waitForTimeout(250);
  }
  if (await findVisible(page, selectors.captionsMenu.openMenu)) log.warn('a menu is still open after 4 x Escape');
}

/** Turn on live captions through the UI. Returns true once the caption container is visible. */
export async function enableCaptions(page: Page, cfg: Config): Promise<boolean> {
  const m = selectors.captionsMenu;
  if (await captionContainerVisible(page)) {
    log.info('captions already on');
    return true;
  }

  const attempts: Array<[string, () => Promise<boolean>]> = [
    ['direct toolbar button', async () => !!(await clickFirst(page, m.directToggle, 'captions toolbar button'))],
    [
      'More > live captions',
      async () => {
        if (!(await clickFirst(page, m.moreButton, 'More', 3_000))) return false;
        await page.waitForTimeout(500);
        return !!(await clickFirst(page, m.turnOnCaptions, 'live captions item', 1_500));
      },
    ],
    [
      'More > Language and speech > live captions',
      async () => {
        await closeMenus(page);
        if (!(await clickFirst(page, m.moreButton, 'More', 3_000))) return false;
        await page.waitForTimeout(500);
        const ls = await findVisible(page, m.languageAndSpeech);
        if (!ls) return false;
        await ls.locator.hover().catch(() => {});
        await ls.locator.click().catch(() => {});
        await page.waitForTimeout(500);
        return !!(await clickFirst(page, m.turnOnCaptions, 'live captions item', 2_000));
      },
    ],
  ];

  for (const [name, fn] of attempts) {
    let clicked = false;
    try {
      clicked = await fn();
    } catch (e) {
      log.debug(`captions attempt "${name}" threw: ${(e as Error).message}`);
    }
    if (!clicked) continue;
    log.info(`clicked captions via ${name}; waiting up to 30s for caption container`);
    for (let i = 0; i < 60; i++) {
      if (await captionContainerVisible(page)) {
        await closeMenus(page);
        log.info('captions ON (caption container visible)');
        return true;
      }
      await page.waitForTimeout(500);
    }
    log.warn(`clicked via ${name} but no caption container appeared (container selector may be wrong)`);
    await dumpDebug(page, cfg, 'captions-clicked-no-container');
    await closeMenus(page);
    return false;
  }

  await closeMenus(page);
  log.warn('could not find any way to turn on live captions');
  await dumpDebug(page, cfg, 'captions-not-found');
  return false;
}

/** Best effort: set the spoken language. Logs exactly how far it got. */
export async function setSpokenLanguage(page: Page, cfg: Config): Promise<boolean> {
  const m = selectors.captionsMenu;
  const lang = cfg.spokenLanguage;
  const code = cfg.spokenLanguageCode;
  const fail = async (why: string, dump?: string) => {
    log.warn(`spoken language: ${why}; captions stay in the meeting's current language`);
    if (dump) await dumpDebug(page, cfg, dump);
    await closeMenus(page);
    return false;
  };
  try {
    await closeMenus(page);
    if (!(await clickFirst(page, m.captionSettingsButton, 'caption settings', 2_000))) {
      return fail('caption settings button not found', 'spoken-language-no-settings');
    }
    await page.waitForTimeout(400);

    const item = await findVisible(page, m.spokenLanguageMenuItem);
    if (!item) return fail('"Meeting spoken language" item not found', 'spoken-language-no-item');
    const current = (await item.locator.innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
    log.info(`spoken language currently: ${current}`);
    await item.locator.click();
    await page.waitForTimeout(500);

    const optList = m.spokenLanguageOption.map((s) => s.replace('%CODE%', code).replace('%LANG%', lang));
    const opt = await findVisible(page, optList);
    if (!opt) return fail(`"${lang}" (${code}) not offered`, 'spoken-language-no-option');
    if ((await opt.locator.getAttribute('aria-checked')) === 'true') {
      await closeMenus(page);
      log.info(`spoken language already "${lang}"`);
      return true;
    }
    await opt.locator.scrollIntoViewIfNeeded().catch(() => {});
    await opt.locator.click();
    log.info(`clicked "${lang}" (${opt.selector})`);
    await page.waitForTimeout(800);
    const confirmed = await clickFirst(page, m.confirmButton, 'confirm', 1_500);
    if (confirmed) log.info(`confirmed language change (${confirmed})`);
    await closeMenus(page);

    await page.waitForTimeout(1_000);
    if (await clickFirst(page, m.captionSettingsButton, 'caption settings', 1_500)) {
      await page.waitForTimeout(400);
      const after = await findVisible(page, m.spokenLanguageMenuItem);
      const now = after ? (await after.locator.innerText().catch(() => '')).replace(/\s+/g, ' ').trim() : '';
      await closeMenus(page);
      log.info(`spoken language now: ${now || '(unreadable)'}`);
    }
    return true;
  } catch (e) {
    log.warn(`spoken language: failed (${(e as Error).message})`);
    await closeMenus(page);
    return false;
  }
}

/** Parse the People badge text ("3", " 12 ") into a count; null if it isn't a plain number. */
export function parseParticipantCount(text: string | null | undefined): number | null {
  const t = (text ?? '').trim();
  if (!/^\d{1,4}$/.test(t)) return null;
  return Number(t);
}

export interface ParticipantReading {
  /** Participants including the bot, or null if unknown. */
  count: number | null;
  /** How it was read: the badge number, or inferred from the badge being hidden. */
  source: 'badge' | 'badge-hidden' | 'unknown';
}

/** Reads the participant count; no badge on a visible People button means alone. */
export async function participantCount(page: Page): Promise<ParticipantReading> {
  const hit = await findVisible(page, selectors.inMeeting.participantCount);
  if (hit) {
    const n = parseParticipantCount(await withTimeout(hit.locator.innerText(), 3_000, ''));
    return n === null ? { count: null, source: 'unknown' } : { count: n, source: 'badge' };
  }
  if (await findVisible(page, selectors.inMeeting.peopleButton)) return { count: 1, source: 'badge-hidden' };
  return { count: null, source: 'unknown' };
}

export async function leaveMeeting(page: Page): Promise<void> {
  try {
    const sel = await clickFirst(page, selectors.inMeeting.leaveButton, 'Leave');
    if (sel) {
      log.info('clicked Leave');
      await page.waitForTimeout(1_500);
    }
  } catch (e) {
    log.debug(`leave failed: ${(e as Error).message}`);
  }
}
