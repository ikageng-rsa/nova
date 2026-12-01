// Diagnostic: does "Continue on this browser" leave the launcher?
// usage: tsx scripts/diag-launcher.ts <raw|params> <ua|noua> <chromium|msedge>
import 'dotenv/config';
import { chromium } from 'playwright';
import { buildJoinUrl } from '../src/join';
import { DEFAULT_USER_AGENT } from '../src/config';

const [variant = 'params', ua = 'ua', channel = 'chromium'] = process.argv.slice(2);
const tag = `${variant}-${ua}-${channel}`;
const raw = process.env.MEETING_URL!;
function v2Url(r: string): string {
  const u = new URL(r);
  return `${u.origin}/v2/?meetingjoin=true#${u.pathname}${u.search}${u.search ? '&' : '?'}anon=true`;
}
function withParam(r: string, k: string, v: string): string {
  const u = new URL(buildJoinUrl(r));
  u.searchParams.set(k, v);
  return u.toString();
}
const url =
  variant === 'raw' ? raw
  : variant === 'v2' ? v2Url(raw)
  : variant === 'lime' ? withParam(raw, 'lightExperience', 'true')
  : variant === 'web' ? withParam(raw, 'lightExperience', 'false')
  : buildJoinUrl(raw);
console.log(tag, 'GOTO', url);

const browser = await chromium.launch({
  headless: false,
  channel: channel === 'msedge' ? 'msedge' : undefined,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--mute-audio', ...(process.env.EXTRA_ARGS ?? '').split(' ').filter(Boolean)],
});
console.log(tag, 'EXTRA_ARGS', process.env.EXTRA_ARGS ?? '');
const context = await browser.newContext({
  userAgent: ua === 'ua' ? DEFAULT_USER_AGENT : undefined,
  viewport: { width: 1366, height: 768 },
  locale: 'en-GB',
  permissions: ['camera', 'microphone'],
});
context.on('page', (p) => console.log(tag, 'PAGE', p.url().slice(0, 120)));
const page = await context.newPage();
page.on('pageerror', (e) => console.log(tag, 'PAGEERROR', (e.stack ?? e.message).replace(/\s+/g, ' ').slice(0, 400)));
page.on('console', (m) => { if (m.type() === 'error' && !/unload is not allowed/.test(m.text())) console.log(tag, 'CONSOLEERR', m.text().replace(/\s+/g, ' ').slice(0, 400)); });
page.on('response', (r) => { if (r.status() >= 400) console.log(tag, 'HTTP', r.status(), r.request().method(), r.url().split('?')[0].slice(0, 180)); });
page.on('requestfailed', (r) => console.log(tag, 'FAILED', r.failure()?.errorText, r.method(), r.url().slice(0, 200)));
const pending = new Map<object, { url: string; t: number }>();
page.on('request', (r) => pending.set(r, { url: r.url(), t: Date.now() }));
page.on('requestfinished', (r) => pending.delete(r));
page.on('requestfailed', (r) => pending.delete(r));
setInterval(() => { for (const p of pending.values()) if (Date.now() - p.t > 10000) { console.log(tag, 'SLOW >10s', p.url.slice(0, 200)); p.t = Infinity; } }, 2000).unref();
page.on('framenavigated',(f) => console.log(tag, f === page.mainFrame() ? 'NAV' : 'FRAMENAV', f.url().slice(0, 140)));
await page.goto(url, { waitUntil: 'domcontentloaded' });
const btn = page.locator('[data-tid="joinOnWeb"]');
const hasLauncher = await btn.waitFor({ timeout: 15000 }).then(() => true, () => false);
if (hasLauncher && page.url().includes('/dl/launcher/')) {
  await page.waitForTimeout(3000);
  console.log(tag, '--- click');
  await btn.click();
} else {
  console.log(tag, '--- no launcher shown');
}
await page.waitForTimeout(30000);
console.log(tag, 'FINAL', page.url().slice(0, 140));
console.log(tag, 'BODY', (await page.evaluate(() => document.body.innerText)).replace(/\s+/g, ' ').slice(0, 300));
await page.screenshot({ path: `debug/diag-${tag}.png` });
await browser.close();
