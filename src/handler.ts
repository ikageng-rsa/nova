import type { WakeRequest } from './wake';

export interface RequestHandler {
  readonly name: string;
  handle(req: WakeRequest): Promise<string | null>;
}

export class AckHandler implements RequestHandler {
  readonly name = 'ack';
  async handle(req: WakeRequest): Promise<string | null> {
    return `Got it, ${req.speaker}: "${req.request}"`;
  }
}

export interface N8nOptions {
  url: string;
  token: string;
  timeoutMs: number;
  meeting: string;
  botName: string;
}

export interface N8nPayload {
  meeting: string;
  speaker: string;
  request: string;
  heard: string;
  ts: string;
  context: string[];
}

export class N8nHandler implements RequestHandler {
  readonly name = 'n8n';
  constructor(private readonly opts: N8nOptions) {}

  async handle(req: WakeRequest): Promise<string | null> {
    const payload: N8nPayload = {
      meeting: this.opts.meeting,
      speaker: req.speaker,
      request: req.request,
      heard: req.matched,
      ts: req.ts,
      context: req.context.map((l) =>
        l.speaker === this.opts.botName ? `${l.speaker} (you, earlier chat reply): ${l.text}` : `${l.speaker}: ${l.text}`,
      ),
    };
    try {
      const res = await fetch(this.opts.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(this.opts.token ? { 'x-bot-token': this.opts.token } : {}),
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(this.opts.timeoutMs),
      });
      const body = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${body.slice(0, 200)}`);
      const reply = parseReply(body);
      return reply || null;
    } catch (e) {
      const err = e as Error;
      const why = err.name === 'TimeoutError' ? `no answer within ${this.opts.timeoutMs / 1000}s` : err.message;
      throw Object.assign(new Error(`n8n: ${why}`), { userNote: `Sorry ${req.speaker}, I couldn't get an answer just now.` });
    }
  }
}

export function parseReply(body: string): string {
  const text = body.trim();
  if (!text) return '';
  try {
    const json = JSON.parse(text) as unknown;
    const obj = Array.isArray(json) ? json[0] : json;
    if (obj && typeof obj === 'object') {
      const o = obj as Record<string, unknown>;
      const v = o.reply ?? o.output ?? o.text;
      if (typeof v === 'string') return v.trim();
    }
    if (typeof json === 'string') return json.trim();
    return '';
  } catch {
    return text;
  }
}
