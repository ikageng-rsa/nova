import type { WakeRequest } from './wake';

/** Turns a wake-word request into the reply posted in the meeting chat. */
export interface RequestHandler {
  readonly name: string;
  /** The text to post in the meeting chat, or null to post nothing. */
  handle(req: WakeRequest): Promise<string | null>;
}

/** Confirms the request was heard correctly (no agent). */
export class AckHandler implements RequestHandler {
  readonly name = 'ack';
  async handle(req: WakeRequest): Promise<string | null> {
    return `Got it, ${req.speaker}: "${req.request}"`;
  }
}

export interface N8nOptions {
  url: string;
  /** Sent as the X-Bot-Token header. */
  token: string;
  timeoutMs: number;
  /** Identifies the meeting; also the agent's memory key. */
  meeting: string;
  botName: string;
}

/** What the bot POSTs to n8n. */
export interface N8nPayload {
  meeting: string;
  speaker: string;
  /** The words after the name (may be empty). */
  request: string;
  /** Everything the speaker said, name included. */
  said: string;
  /** What the captions heard as the wake word. */
  heard: string;
  ts: string;
  /** "Speaker: text" lines before the request, oldest first. */
  context: string[];
  contextSince: 'start' | 'previous';
  omitted: number;
  /** The prompt for the agent, built from the fields above. */
  message: string;
}

/** Builds the agent prompt for one in-meeting request. */
export function buildAgentMessage(p: Omit<N8nPayload, 'message'>): string {
  return [
    `Your name was just heard in a Microsoft Teams meeting. ${p.speaker} said: "${p.said}"`,
    'This may or may not be addressed to you: people also mention you in passing ("Nova will send the notes", "as Nova said"). Decide from what was said and the recent transcript whether they want something from you right now.',
    'If they only said your name (for example "Nova?"), they are most likely waiting for an answer to something they asked you just before, which the captions may have misheard (for example as "Noah"): answer that.',
    '',
    p.contextSince === 'start'
      ? 'Meeting transcript so far, from live captions (oldest first). Expect recognition errors and read past them.'
      : 'Meeting transcript since your previous request in this meeting, from live captions (oldest first); earlier parts of the meeting are in this conversation above, and the first few lines may repeat ones you have seen. Expect recognition errors and read past them.',
    p.omitted ? `(${p.omitted} earlier lines since your previous request were too many to include; you have not seen them.)` : null,
    'Lines marked "(you, earlier chat reply)" are your own previous answers in this meeting.',
    p.context.length ? p.context.join('\n') : '(nothing said yet)',
    '',
    'Reply with only this JSON object and nothing else:',
    '{"reply": true, "message": "<your answer for the meeting chat>"} if they want something from you, or',
    '{"reply": false, "message": ""} if it was not meant for you or needs no answer. If you are unsure, reply false.',
    '',
    'Rules for the message:',
    '- It is typed into the meeting chat exactly as you write it, so use plain text with no Markdown symbols (no **, __, #, backticks or tables): at most three short sentences, or a short list with each line starting "- ".',
    '- Answer questions about the meeting only from the transcript; if it does not contain the answer, say so briefly.',
    "- Answer directly like a colleague in the chat: no greeting, and do not start with or add the asker's name.",
    "- Use people's names only to say who said what, and never refer to anyone with gendered pronouns.",
  ]
    .filter((l) => l != null)
    .join('\n');
}

/** Sends the request to n8n and posts the message when the agent replies. */
export class N8nHandler implements RequestHandler {
  readonly name = 'n8n';
  constructor(private readonly opts: N8nOptions) {}

  async handle(req: WakeRequest): Promise<string | null> {
    const base = {
      meeting: this.opts.meeting,
      speaker: req.speaker,
      request: req.request,
      said: req.utterance || req.request,
      heard: req.matched,
      ts: req.ts,
      context: req.context.map((l) =>
        l.speaker === this.opts.botName ? `${l.speaker} (you, earlier chat reply): ${l.text}` : `${l.speaker}: ${l.text}`,
      ),
      contextSince: req.contextSince ?? 'start',
      omitted: req.omitted ?? 0,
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
      const { reply, message } = parseAgentReply(body);
      const text = reply ? toPlainChat(message) : '';
      return text || null;
    } catch (e) {
      const err = e as Error;
      const why = err.name === 'TimeoutError' ? `no answer within ${this.opts.timeoutMs / 1000}s` : err.message;
      throw Object.assign(new Error(`n8n: ${why}`), { userNote: `Sorry ${req.speaker}, I couldn't get an answer just now.` });
    }
  }
}

/** Strips Markdown, which Teams chat would show literally. */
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

/** Reads `{ "reply", "message" }` from the response; plain text counts as a reply. */
export function parseAgentReply(body: string): { reply: boolean; message: string } {
  const decision = (v: unknown): { reply: boolean; message: string } | null => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const o = v as Record<string, unknown>;
    if (typeof o.reply !== 'boolean') return null;
    const message = typeof o.message === 'string' ? o.message.trim() : '';
    return { reply: o.reply && !!message, message };
  };
  const fromText = (text: string): { reply: boolean; message: string } => {
    const unfenced = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
    try {
      const d = decision(JSON.parse(unfenced));
      if (d) return d;
    } catch {
      /* not JSON: plain text */
    }
    return { reply: !!unfenced, message: unfenced };
  };
  try {
    const json = JSON.parse(body.trim()) as unknown;
    const d = decision(Array.isArray(json) ? json[0] : json);
    if (d) return d;
  } catch {
    /* not JSON */
  }
  return fromText(parseReply(body));
}

/** Accepts {"reply": "..."}, [{"reply": "..."}] (n8n "all items"), or plain text. */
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
