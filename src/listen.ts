import type { CommittedLine } from './captions';

export interface ListenOptions {
  enabled: boolean;
  firstAfterMs: number;
  intervalMs: number;
  pauseMs: number;
  maxQuestions: number;
  minGapMs: number;
  contextLines: number;
}

export interface CheckIn {
  minutesIn: number;
  newLines: CommittedLine[];
  context: CommittedLine[];
  asked: string[];
  noted: string[];
  remaining: number;
}

export type CheckInAsk = (c: CheckIn) => Promise<string | null>;

export interface CheckInDecision {
  ask: string | null;
  notes: string[];
}

const clean = (s: string) => s.replace(/\*\*|__|`/g, '').replace(/^["']+|["']+$/g, '').trim();

export function parseCheckInReply(reply: string | null): CheckInDecision {
  const text = (reply ?? '').trim();
  const notes: string[] = [];
  let ask: string | null = null;
  let labelled = false;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/^[-*\s]+/, '').trim();
    const m = line.match(/^(note|ask)\s*:\s*(.+)$/i);
    if (!m) continue;
    labelled = true;
    const q = clean(m[2]);
    if (!q) continue;
    if (m[1].toLowerCase() === 'ask') ask ??= q;
    else notes.push(q);
  }
  if (!labelled && text && !/^["'`]*pass\b/i.test(text) && !text.includes('\n') && text.endsWith('?')) ask = clean(text);
  return { ask, notes: notes.filter((n) => n !== ask) };
}

export class MeetingListener {
  private lines: CommittedLine[] = [];
  private checkedUpTo = 0;
  private lastLineAt = -Infinity;
  private lastCheckAt = -Infinity;
  private lastQuestionAt = -Infinity;
  private readonly asked: string[] = [];
  noted: string[] = [];
  private busy = false;
  private held = 0;
  readonly stats = { checks: 0, passes: 0, questions: 0, errors: 0 };

  constructor(
    private readonly opts: ListenOptions,
    private readonly startedAt: number,
    private readonly ask: CheckInAsk,
    private readonly onQuestion: (text: string) => void,
  ) {}

  onLine(line: CommittedLine, now: number): void {
    this.lines.push(line);
    this.lastLineAt = now;
  }

  addOwnLine(line: CommittedLine): void {
    const nothingPending = this.checkedUpTo === this.lines.length;
    this.lines.push(line);
    if (nothingPending) this.checkedUpTo = this.lines.length;
  }

  hold(): () => void {
    this.held++;
    return () => {
      this.held = Math.max(0, this.held - 1);
    };
  }

  blockedBecause(now: number): string | null {
    const o = this.opts;
    if (!o.enabled) return 'off';
    if (this.busy) return 'busy';
    if (this.held) return 'answering a request';
    if (this.asked.length >= o.maxQuestions) return 'question budget used';
    if (now - this.startedAt < o.firstAfterMs) return 'too early in the meeting';
    if (now - this.lastCheckAt < o.intervalMs) return 'checked recently';
    if (now - this.lastQuestionAt < o.minGapMs) return 'asked recently';
    if (now - this.lastLineAt < o.pauseMs) return 'someone is speaking';
    if (this.lines.length <= this.checkedUpTo) return 'nothing new';
    return null;
  }

  async tick(now: number): Promise<void> {
    if (this.blockedBecause(now)) return;
    this.busy = true;
    this.lastCheckAt = now;
    const newLines = this.lines.slice(this.checkedUpTo);
    const context = this.lines.slice(Math.max(0, this.checkedUpTo - this.opts.contextLines), this.checkedUpTo);
    this.checkedUpTo = this.lines.length;
    this.stats.checks++;
    try {
      const decision = parseCheckInReply(
        await this.ask({
          minutesIn: Math.round((now - this.startedAt) / 60000),
          newLines,
          context,
          asked: [...this.asked],
          noted: [...this.noted],
          remaining: this.opts.maxQuestions - this.asked.length,
        }),
      );
      this.noted = decision.notes;
      if (!decision.ask) {
        this.stats.passes++;
        return;
      }
      this.asked.push(decision.ask);
      this.stats.questions++;
      this.lastQuestionAt = now;
      this.onQuestion(decision.ask);
    } catch {
      this.stats.errors++;
    } finally {
      this.busy = false;
    }
  }
}
