import { mkdirSync, writeFileSync } from 'node:fs';
import { join as pathJoin } from 'node:path';
import type { Page } from 'playwright';
import type { Config } from './config';
import { clickFirst, dumpDebug, findVisible, withTimeout } from './join';
import { log } from './log';
import { selectors } from './selectors';

/** Posts queued messages in the meeting chat, one at a time; never throws. */
export class ChatSender {
  private queue: string[] = [];
  private busy = false;
  private lastSentAt = 0;
  /** Set once we've learned chat is not usable in this meeting. */
  unavailable: string | null = null;

  constructor(
    private readonly page: Page,
    private readonly cfg: Config,
    /** Called after a message is confirmed in the chat. */
    private readonly onSent?: (text: string, at: Date) => void,
  ) {}

  /** Queue a message; returns immediately. */
  post(text: string): void {
    if (this.unavailable) {
      log.warn(`chat unavailable (${this.unavailable}); not posting: ${JSON.stringify(text)}`);
      return;
    }
    this.queue.push(text);
    void this.drain();
  }

  private async drain(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      while (this.queue.length && !this.unavailable) {
        const wait = this.lastSentAt + this.cfg.chatMinGapMs - Date.now();
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        const text = this.queue.shift()!;
        const ok = await this.send(text);
        this.lastSentAt = Date.now();
        log.info(`chat ${ok ? 'sent' : 'FAILED'}: ${JSON.stringify(text)}`);
        if (ok) this.onSent?.(text, new Date());
      }
    } finally {
      this.busy = false;
    }
  }

  /** Open the chat pane if the compose box isn't already visible. */
  async ensureOpen(): Promise<boolean> {
    if (await findVisible(this.page, selectors.chat.compose)) return true;
    const opened = await clickFirst(this.page, selectors.chat.openButton, 'Chat button', 3_000).catch(() => null);
    if (!opened) {
      this.unavailable = 'no Chat button';
      await dumpDebug(this.page, this.cfg, 'chat-no-button');
      return false;
    }
    // The panel loads slowly on first open; toggle it once halfway
    const started = Date.now();
    let retoggled = false;
    while (Date.now() - started < this.cfg.chatOpenTimeoutMs) {
      if (await findVisible(this.page, selectors.chat.compose)) {
        log.info(`chat pane open after ${Math.round((Date.now() - started) / 1000)}s (via ${opened})`);
        return true;
      }
      if (!retoggled && Date.now() - started > this.cfg.chatOpenTimeoutMs / 2) {
        retoggled = true;
        log.warn('chat panel still empty; closing and reopening it once');
        await clickFirst(this.page, selectors.chat.openButton, 'Chat button (hide)').catch(() => null);
        await this.page.waitForTimeout(1_000);
        await clickFirst(this.page, selectors.chat.openButton, 'Chat button (show)').catch(() => null);
      }
      await this.page.waitForTimeout(1_000);
    }
    const text = await withTimeout(this.page.evaluate(() => document.body.innerText), 3_000, '');
    const disabled = selectors.chat.disabledText.find((r) => r.test(text));
    this.unavailable = disabled ? `chat disabled for guests ("${disabled.source}")` : 'compose box not found';
    await dumpDebug(this.page, this.cfg, 'chat-no-compose');
    return false;
  }

  /** Type and send one message, then confirm it shows up in the chat. */
  private async send(text: string): Promise<boolean> {
    try {
      if (!(await this.ensureOpen())) return false;
      const box = await findVisible(this.page, selectors.chat.compose);
      if (!box) return false;
      await box.locator.click({ timeout: 5_000 });
      await this.page.keyboard.insertText(text);
      await this.page.waitForTimeout(200);
      const sent = await clickFirst(this.page, selectors.chat.sendButton, 'Send button', 1_000).catch(() => null);
      if (!sent) await this.page.keyboard.press('Enter');
      log.debug(`chat submitted via ${sent ?? 'Enter'}`);
      if (await this.appeared(text)) return true;
      await dumpDebug(this.page, this.cfg, 'chat-not-confirmed');
      return false;
    } catch (e) {
      log.warn(`chat send error: ${(e as Error).message}`);
      await dumpDebug(this.page, this.cfg, 'chat-error').catch(() => {});
      return false;
    }
  }

  /** True once the text appears on the page outside the compose box. */
  private async appeared(text: string): Promise<boolean> {
    const needle = text.slice(0, 60);
    for (let i = 0; i < 20; i++) {
      const found = await withTimeout(
        this.page.evaluate(
          ({ needle, compose }) => {
            const boxes = compose.flatMap((s) => Array.from(document.querySelectorAll(s)));
            const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
            for (let n = walker.nextNode(); n; n = walker.nextNode()) {
              if (!n.textContent?.includes(needle)) continue;
              if (!boxes.some((b) => b.contains(n))) return true;
            }
            return false;
          },
          { needle, compose: selectors.chat.compose },
        ),
        3_000,
        false,
      );
      if (found) return true;
      await this.page.waitForTimeout(500);
    }
    return false;
  }
}

/** --chat-discover: list chat-related elements so the selectors can be confirmed. */
export async function discoverChat(page: Page, cfg: Config, label: string): Promise<void> {
  // No named functions in evaluate: tsx would wrap them in a helper the page lacks
  const found = await page.evaluate(() => {
    const picked: Array<[Element, string]> = [];
    document.querySelectorAll('[contenteditable="true"], textarea, [role="textbox"]').forEach((e) => picked.push([e, 'editable']));
    document.querySelectorAll('button').forEach((b) => {
      const l = `${b.getAttribute('aria-label') ?? ''} ${b.getAttribute('title') ?? ''} ${b.id} ${b.getAttribute('data-tid') ?? ''}`;
      if (/chat|send|message/i.test(l)) picked.push([b, 'button']);
    });
    document.querySelectorAll('[data-tid*="message" i], [data-tid*="chat" i]').forEach((e) => picked.push([e, 'chat-ish']));
    return picked.map(([el, why]) => ({
      why,
      tag: el.tagName.toLowerCase(),
      id: el.id || null,
      dataTid: el.getAttribute('data-tid'),
      role: el.getAttribute('role'),
      ariaLabel: el.getAttribute('aria-label'),
      placeholder: el.getAttribute('placeholder') ?? el.getAttribute('data-placeholder'),
      contentEditable: el.getAttribute('contenteditable'),
      visible: !!((el as HTMLElement).offsetWidth || (el as HTMLElement).offsetHeight),
      text: ((el as HTMLElement).innerText ?? '').slice(0, 120),
    }));
  });
  mkdirSync(cfg.debugDir, { recursive: true });
  const file = pathJoin(cfg.debugDir, `chat-candidates-${label}.json`);
  writeFileSync(file, JSON.stringify(found, null, 2));
  log.info(`chat candidates (${label}): ${found.length} elements -> ${file}`);
  await dumpDebug(page, cfg, `chat-${label}`, 'states');
}
