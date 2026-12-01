// Offline check: read the participant count from saved in-meeting snapshots.
// usage: tsx scripts/check-participants.ts [--hide-badge] <snapshot.html> [...]
//   --hide-badge  remove the People badge first, as when the bot is alone
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { participantCount } from '../src/join';

const args = process.argv.slice(2);
const hide = args.includes('--hide-badge');
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
for (const file of args.filter((a) => a !== '--hide-badge')) {
  await page.setContent(readFileSync(file, 'utf8').replace(/<script[\s\S]*?<\/script>/gi, ''), { waitUntil: 'domcontentloaded' });
  if (hide) await page.evaluate(() => document.querySelectorAll('[data-tid="roster-button-tile"]').forEach((e) => e.remove()));
  const r = await participantCount(page);
  console.log(`${file.split(/[\\/]/).pop()}${hide ? ' [badge removed]' : ''}: count=${r.count} source=${r.source}`);
}
await browser.close();
