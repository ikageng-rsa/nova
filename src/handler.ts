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
