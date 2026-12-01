// Offline check of the in-page observer + tracker against a saved Teams snapshot.
// usage: tsx scripts/replay-snapshot.ts <snapshot.html>
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { CaptionCapture, type CommittedLine } from '../src/captions';
import { loadConfig } from '../src/config';

const file = process.argv[2];
if (!file) throw new Error('pass a snapshot .html');
process.env.MEETING_URL ||= 'https://teams.microsoft.com/meet/0';
const cfg = { ...loadConfig([]), commitIdleMs: 800, healthIdleMs: 60_000 };

const browser = await chromium.launch();
const page = await browser.newPage();
await page.setContent(readFileSync(file, 'utf8').replace(/<script[\s\S]*?<\/script>/gi, ''), { waitUntil: 'domcontentloaded' });

const lines: CommittedLine[] = [];
const cap = new CaptionCapture(page, cfg, { onLine: (l) => { lines.push(l); console.log('COMMIT', JSON.stringify(l)); }, reenableCaptions: async () => true });
await cap.start();
await page.waitForTimeout(400);

// Rewrite the last caption in place
await page.evaluate(() => {
  const t = Array.from(document.querySelectorAll('[data-tid="closed-caption-text"]')).pop()!;
  t.textContent = (t.textContent ?? '') + ' and it works';
});
await page.waitForTimeout(300);
// A different speaker starts a new block
await page.evaluate(() => {
  const t = Array.from(document.querySelectorAll('[data-tid="closed-caption-text"]')).pop()!;
  let block: HTMLElement = t as HTMLElement;
  while (block.parentElement && !block.parentElement.querySelector('[data-tid="author"]')?.isSameNode(null) && block.parentElement.querySelectorAll('[data-tid="closed-caption-text"]').length === 1) block = block.parentElement;
  const clone = block.cloneNode(true) as HTMLElement;
  clone.querySelector('[data-tid="author"]')!.textContent = 'Second Speaker';
  clone.querySelector('[data-tid="closed-caption-text"]')!.textContent = 'Hello from someone else';
  block.parentElement!.appendChild(clone);
});
await page.waitForTimeout(1500);
await cap.stop();
console.log(`TOTAL ${lines.length}`);
await browser.close();
