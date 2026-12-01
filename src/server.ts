import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { MeetingMeta, SessionInfo, SessionResult } from './session';
import { docxFilename } from './docx';

/** What the server needs from a session (MeetingSession implements this). */
export interface SessionLike {
  readonly id: string;
  readonly meta: MeetingMeta;
  info(): SessionInfo;
  stop(why: string): void;
  run(): Promise<SessionResult>;
}

export interface JoinServerOptions {
  /** Shared secret; when set, requests need `Authorization: Bearer <token>` or `X-Bot-Token`. */
  token: string;
  maxSessions: number;
  createSession(meta: MeetingMeta): SessionLike;
  /** Called once per session with its result (e.g. post to n8n). */
  onEnded(result: SessionResult): Promise<unknown>;
  /** Markdown -> .docx for n8n's document flow (POST /render-docx). */
  renderDocx?(markdown: string, meta: { title: string; subtitle?: string; date?: string; version?: string }): Promise<Buffer>;
  /** Document playbook by type (GET /playbooks/:type); null when there is none. */
  playbook?(type: string): string | null;
  log: { info(...a: unknown[]): void; warn(...a: unknown[]): void };
}

const TEAMS_HOSTS = ['teams.microsoft.com', 'teams.live.com', 'teams.cloud.microsoft'];

/** Validate and normalise a POST /join body. Returns an error message or the meta. */
export function parseJoinBody(body: unknown): MeetingMeta | string {
  if (!body || typeof body !== 'object') return 'body must be a JSON object';
  const b = body as Record<string, unknown>;
  const str = (k: string) => (typeof b[k] === 'string' && (b[k] as string).trim() ? (b[k] as string).trim() : undefined);
  const meetingUrl = str('meetingUrl');
  if (!meetingUrl) return 'meetingUrl is required';
  let u: URL;
  try {
    u = new URL(meetingUrl);
  } catch {
    return 'meetingUrl is not a valid URL';
  }
  if (u.protocol !== 'https:' || !TEAMS_HOSTS.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`))) {
    return `meetingUrl must be an https Teams link (${TEAMS_HOSTS.join(', ')})`;
  }
  return { meetingUrl, eventId: str('eventId') };
}

async function readJson(req: IncomingMessage, limit = 64 * 1024): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) throw Object.assign(new Error('body too large'), { status: 413 });
    chunks.push(c as Buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw Object.assign(new Error('body is not valid JSON'), { status: 400 });
  }
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

/**
 * HTTP join service. Endpoints:
 *   GET  /health                  -> { ok, active, max }
 *   POST /join                    -> 202 { sessionId } (200 { sessionId, existing: true } if already in it)
 *   GET  /sessions                -> { active: SessionInfo[], recent: SessionInfo[] }
 *   GET  /sessions/:id            -> SessionInfo
 *   POST /sessions/:id/leave      -> 202 { sessionId }
 *   POST /render-docx             -> .docx file from { markdown, title, subtitle?, date?, version?, filename? }
 *   GET  /playbooks/:type         -> the document playbook as text/markdown (404 if none)
 */
export function createJoinServer(opts: JoinServerOptions): {
  server: Server;
  active: Map<string, SessionLike>;
  stopAll(why: string): Promise<void>;
} {
  const active = new Map<string, SessionLike>();
  const running = new Map<string, Promise<unknown>>();
  const recent: SessionInfo[] = [];

  const authorized = (req: IncomingMessage) => {
    if (!opts.token) return true;
    const bearer = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    return bearer === opts.token || req.headers['x-bot-token'] === opts.token;
  };

  const start = (meta: MeetingMeta): SessionLike => {
    const s = opts.createSession(meta);
    active.set(s.id, s);
    opts.log.info(`[${s.id}] join requested: ${meta.eventId ? `event ${meta.eventId}` : meta.meetingUrl.split('?')[0]}`);
    const p = s
      .run()
      .then(async (result) => {
        await opts.onEnded(result).catch((e) => opts.log.warn(`[${s.id}] onEnded failed: ${(e as Error).message}`));
      })
      .catch((e) => opts.log.warn(`[${s.id}] session crashed: ${(e as Error).message}`))
      .finally(() => {
        recent.unshift(s.info());
        recent.splice(50);
        active.delete(s.id);
        running.delete(s.id);
      });
    running.set(s.id, p);
    return s;
  };

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://local');
      const path = url.pathname.replace(/\/+$/, '') || '/';

      if (req.method === 'GET' && path === '/health') {
        return send(res, 200, { ok: true, active: active.size, max: opts.maxSessions });
      }
      if (!authorized(req)) return send(res, 401, { error: 'unauthorized' });

      if (req.method === 'POST' && path === '/join') {
        const meta = parseJoinBody(await readJson(req));
        if (typeof meta === 'string') return send(res, 400, { error: meta });
        // The calendar flow may fire more than once for the same meeting.
        for (const s of active.values()) {
          const same = (meta.eventId && s.meta.eventId === meta.eventId) || s.meta.meetingUrl === meta.meetingUrl;
          if (same) return send(res, 200, { sessionId: s.id, existing: true });
        }
        if (active.size >= opts.maxSessions) {
          return send(res, 429, { error: `already in ${active.size} meeting(s); MAX_SESSIONS=${opts.maxSessions}` });
        }
        const s = start(meta);
        return send(res, 202, { sessionId: s.id });
      }

      if (req.method === 'POST' && path === '/render-docx' && opts.renderDocx) {
        const b = (await readJson(req, 2 * 1024 * 1024)) as Record<string, unknown>;
        const markdown = typeof b.markdown === 'string' ? b.markdown : '';
        const title = typeof b.title === 'string' ? b.title.trim() : '';
        if (!markdown.trim() || !title) return send(res, 400, { error: 'markdown and title are required' });
        const meta = {
          title,
          subtitle: typeof b.subtitle === 'string' ? b.subtitle : undefined,
          date: typeof b.date === 'string' ? b.date : undefined,
          version: typeof b.version === 'number' || typeof b.version === 'string' ? String(b.version) : undefined,
        };
        const file = await opts.renderDocx(markdown, meta);
        const name = docxFilename(typeof b.filename === 'string' && b.filename.trim() ? b.filename.replace(/\.docx$/i, '') : title);
        res.writeHead(200, {
          'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          'content-disposition': `attachment; filename="${name.replace(/"/g, '')}"`,
          'content-length': file.length,
        });
        return res.end(file);
      }

      const pb = path.match(/^\/playbooks\/([^/]+)$/);
      if (req.method === 'GET' && pb && opts.playbook) {
        const text = opts.playbook(decodeURIComponent(pb[1]));
        if (text === null) return send(res, 404, { error: 'no such playbook' });
        res.writeHead(200, { 'content-type': 'text/markdown; charset=utf-8' });
        return res.end(text);
      }

      if (req.method === 'GET' && path === '/sessions') {
        return send(res, 200, { active: [...active.values()].map((s) => s.info()), recent });
      }

      const m = path.match(/^\/sessions\/([\w-]+)(\/leave)?$/);
      if (m) {
        const s = active.get(m[1]);
        if (req.method === 'GET' && !m[2]) {
          const info = s?.info() ?? recent.find((r) => r.sessionId === m[1]);
          return info ? send(res, 200, info) : send(res, 404, { error: 'no such session' });
        }
        if (req.method === 'POST' && m[2]) {
          if (!s) return send(res, 404, { error: 'no active session with that id' });
          s.stop('leave requested over HTTP');
          return send(res, 202, { sessionId: s.id });
        }
      }
      return send(res, 404, { error: 'not found' });
    } catch (e) {
      const err = e as Error & { status?: number };
      return send(res, err.status ?? 500, { error: err.message });
    }
  });

  return {
    server,
    active,
    async stopAll(why: string) {
      for (const s of active.values()) s.stop(why);
      await Promise.allSettled([...running.values()]);
    },
  };
}
