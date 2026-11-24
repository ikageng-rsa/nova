import type { WakeRequest } from './wake';
import type { CommittedLine } from './captions';
import type { CheckIn } from './listen';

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
    'Your answer is posted in the meeting chat as typed, so reply in plain text with no Markdown (no **, #, tables): at most three short sentences or a short list using "-".',
    'Answer questions about the meeting only from the transcript; if it does not contain the answer, say so briefly.',
    'Answer directly like a colleague in the chat: no greeting and do not start with or add the asker\'s name.',
    'Use people\'s names only to say who said what, and never refer to anyone with gendered pronouns.',
  ].join('\n');
}

const DOC_NAMES: Record<string, string> = { proposal: 'a proposal', brs: 'a BRS (Business Requirements Specification)' };

export function buildCheckInMessage(c: CheckIn, botName: string, documentType?: string): string {
  const fmt = (l: CommittedLine) => (l.speaker === botName ? `${l.speaker} (you, in chat): ${l.text}` : `${l.speaker}: ${l.text}`);
  const doc = documentType && DOC_NAMES[documentType]
    ? `After this meeting you will write ${DOC_NAMES[documentType]}; use the get document playbook tool with type "${documentType}".`
    : 'After this meeting you will write a proposal if this is the first meeting with the client, or a BRS if it is a follow-up; use the get document playbook tool with type "proposal" or "brs" accordingly.';
  return [
    `You are listening to a live Microsoft Teams meeting as the business analyst. Nobody has asked you anything: this is a routine check about ${c.minutesIn} minutes in.`,
    '',
    'Earlier lines, for context (oldest first):',
    c.context.length ? c.context.map(fmt).join('\n') : '(none)',
    '',
    'New since your last check (oldest first, from live captions, so expect recognition errors):',
    c.newLines.map(fmt).join('\n'),
    '',
    doc,
    'If you have not fetched that playbook earlier in this conversation, fetch it now; otherwise use the copy you already have.',
    '',
    'The meeting is still going and will continue after this check. Do not assume something will not be covered: people often get to a topic later, so give the conversation the chance to answer your questions first.',
    c.noted.length
      ? `Questions you noted at earlier checks and have not asked:\n${c.noted.map((q) => `- ${q}`).join('\n')}\nFor each one, check whether anything said since has answered it, and drop it if so.`
      : 'You have no noted questions from earlier checks.',
    c.asked.length ? `Questions you have already asked on your own in this meeting:\n${c.asked.map((q) => `- ${q}`).join('\n')}` : 'You have not asked anything on your own yet.',
    `You may ask at most ${c.remaining} more in this meeting.`,
    '',
    'How to decide:',
    '- A Required item from the playbook\'s "Information this document needs" that is still missing becomes a noted question.',
    '- If it relates to the newest lines (that topic is still being discussed or was only just raised), keep it noted: do not ask it yet.',
    '- Ask a noted question only if it is still unanswered at this check, the conversation has moved on from that topic, and you have not asked it already. Ask at most one.',
    '',
    'Reply using only these lines:',
    'NOTE: <a question to keep for a later check> (one line for each question still open, including ones you noted earlier)',
    'ASK: <the one question to post in the chat now> (at most one; plain sentence under 25 words, addressed to the room, no greeting, no names, no Markdown)',
    'If nothing is open, reply with exactly: PASS',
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
      return await this.post(payload);
    } catch (e) {
      throw Object.assign(e as Error, { userNote: `Sorry ${req.speaker}, I couldn't get an answer just now.` });
    }
  }

  async checkIn(c: CheckIn, documentType?: string): Promise<string | null> {
    const last = c.newLines.at(-1);
    return this.post({
      meeting: this.opts.meeting,
      speaker: '(listening)',
      request: '(routine check)',
      heard: '',
      ts: last?.ts ?? new Date().toISOString(),
      context: [],
      message: buildCheckInMessage(c, this.opts.botName, documentType),
    });
  }

  private async post(payload: N8nPayload): Promise<string | null> {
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
      return parseReply(body) || null;
    } catch (e) {
      const err = e as Error;
      const why = err.name === 'TimeoutError' ? `no answer within ${this.opts.timeoutMs / 1000}s` : err.message;
      throw new Error(`n8n: ${why}`);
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
