// Send one wake request to the configured handler (n8n) without joining a meeting.
// usage: tsx scripts/check-agent.ts "<request>" [speaker]
import { loadConfig } from '../src/config';
import { AckHandler, N8nHandler, type RequestHandler } from '../src/handler';

const [request = "what's on the agenda?", speaker = 'Test Speaker'] = process.argv.slice(2);
const cfg = loadConfig([]);
const handler: RequestHandler =
  cfg.handler === 'n8n'
    ? new N8nHandler({ url: cfg.n8n.url, token: cfg.n8n.token, timeoutMs: cfg.n8n.timeoutMs, meeting: cfg.meetingSlug, botName: cfg.botName })
    : new AckHandler();
const t = Date.now();
try {
  const reply = await handler.handle({ speaker, request, utterance: request, matched: 'agentel', ts: new Date().toISOString(), context: [], contextSince: 'start', omitted: 0 });
  console.log(`[${handler.name}] ${((Date.now() - t) / 1000).toFixed(1)}s -> ${JSON.stringify(reply)}`);
} catch (e) {
  const err = e as Error & { userNote?: string };
  console.log(`[${handler.name}] FAILED: ${err.message}; chat note would be: ${JSON.stringify(err.userNote)}`);
  process.exitCode = 1;
}
