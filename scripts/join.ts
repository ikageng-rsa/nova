// Ask the running join service (npm run serve) to join a meeting, like the calendar flow will.
// usage: npm run join -- "<teams meeting link>" [eventId]
import 'dotenv/config';

const [meetingUrl, eventId] = process.argv.slice(2);
if (!meetingUrl) {
  console.error('usage: npm run join -- "<teams meeting link>" [eventId]');
  process.exit(1);
}
const host = (process.env.SERVICE_HOST ?? '').trim() || '127.0.0.1';
const port = (process.env.SERVICE_PORT ?? '').trim() || '7777';
const token = (process.env.SERVICE_TOKEN ?? '').trim();
const base = `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}`;

const res = await fetch(`${base}/join`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
  body: JSON.stringify({ meetingUrl, ...(eventId ? { eventId } : {}) }),
}).catch((e: Error) => {
  console.error(`could not reach the join service at ${base} (is "npm run serve" running?): ${e.message}`);
  process.exit(1);
});
console.log(`HTTP ${res.status}: ${await res.text()}`);
if (!res.ok) process.exitCode = 1;
