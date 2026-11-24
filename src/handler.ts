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
  message: string;
}

export function buildAgentMessage(p: Omit<N8nPayload, 'message'>): string {
  return [
    `${p.speaker} has just asked you out loud in a Microsoft Teams meeting: "${p.request}"`,
    '',
    'Recent meeting transcript from live captions (oldest first). Expect recognition errors and read past them.',
    'Lines marked "(you, earlier chat reply)" are your own previous answers in this meeting.',
    p.context.length ? p.context.join('\n') : '(nothing said yet)',
    '',
    'Your answer is typed into the meeting chat exactly as you write it, so use plain text with no Markdown symbols (no **, __, #, backticks or tables): at most three short sentences, or a short list with each line starting "- ".',
    'Answer questions about the meeting only from the transcript; if it does not contain the answer, say so briefly.',
    'Answer directly like a colleague in the chat: no greeting and do not start with or add the asker\'s name.',
    'Use people\'s names only to say who said what, and never refer to anyone with gendered pronouns.',
  ].join('\n');
}

export class N8nHandler implements RequestHandler {
  readonly name = 'n8n';
  constructor(private readonly opts: N8nOptions) {}

  async handle(req: WakeRequest): Promise<string | null> {
    const base = {
      meeting: this.opts.meeting,
      speaker: req.speaker,
      request: req.request,
      heard: req.matched,
      ts: req.ts,
      context: req.context.map((l) =>
        l.speaker === this.opts.botName ? `${l.speaker} (you, earlier chat reply): ${l.text}` : `${l.speaker}: ${l.text}`,
      ),
    };
    const payload: N8nPayload = { ...base, message: buildAgentMessage(base) };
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
      const reply = toPlainChat(parseReply(body));
      return reply || null;
    } catch (e) {
      const err = e as Error;
      const why = err.name === 'TimeoutError' ? `no answer within ${this.opts.timeoutMs / 1000}s` : err.message;
      throw Object.assign(new Error(`n8n: ${why}`), { userNote: `Sorry ${req.speaker}, I couldn't get an answer just now.` });
    }
  }
}

export function toPlainChat(text: string): string {
  return text
    .split('\n')
    .map((line) =>
      line
        .replace(/^\s{0,3}#{1,6}\s+/, '')
        .replace(/^(\s*)[*+]\s+/, '$1- ')
        .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '$1 ($2)')
        .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, '$2')
        .replace(/(^|[\s(])[*_](?=\S)([^*_\n]+?)(?<=\S)[*_](?=[\s).,!?:;]|$)/g, '$1$2')
        .replace(/`+([^`]+)`+/g, '$1')
        .replace(/\*\*|__/g, ''),
    )
    .join('\n')
    .trim();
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
