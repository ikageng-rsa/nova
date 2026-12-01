import { loadConfig, type Config } from './config';
import { log, setDebug } from './log';
import { MeetingSession, reportSessionEnded, type SessionResult } from './session';
import { createJoinServer } from './server';
import { markdownToDocx } from './docx';
import { playbookReader } from './playbooks';

const EXIT = { OK: 0, ERROR: 1, LOBBY_TIMEOUT: 2, REFUSED: 3, BLOCKED: 4 } as const;

function exitCode(r: SessionResult): number {
  switch (r.endReason) {
    case 'LOBBY_TIMEOUT':
      return EXIT.LOBBY_TIMEOUT;
    case 'BLOCKED':
      return EXIT.BLOCKED;
    case 'DENIED':
    case 'REMOVED':
      return r.joined ? EXIT.OK : EXIT.REFUSED;
    case 'ERROR':
    case 'JOIN_TIMEOUT':
      return EXIT.ERROR;
    default:
      return EXIT.OK;
  }
}

/** Ctrl+C / SIGTERM handling: first signal stops cleanly, second exits at once. */
function onStopSignal(handler: (why: string) => void): void {
  let stopping = false;
  const fire = (why: string) => {
    if (stopping) {
      log.warn('second stop signal: exiting immediately');
      process.exit(EXIT.ERROR);
    }
    stopping = true;
    handler(why);
  };
  process.on('SIGINT', () => fire('Ctrl+C'));
  process.on('SIGTERM', () => fire('SIGTERM'));
}

/** `npm start`: join MEETING_URL once. */
async function runOnce(cfg: Config): Promise<number> {
  const session = new MeetingSession(cfg, { meetingUrl: cfg.meetingUrl });
  onStopSignal((why) => session.stop(why));
  const result = await session.run();
  await reportSessionEnded(result, cfg.sessionEnded.url ? cfg.sessionEnded : null, cfg.outputDir);
  return exitCode(result);
}

/** `npm run serve`: HTTP join service for the calendar flow. */
async function serve(cfg: Config): Promise<number> {
  const loopback = ['127.0.0.1', 'localhost', '::1'].includes(cfg.service.host);
  if (!loopback && !cfg.service.token) {
    log.error(`SERVICE_HOST=${cfg.service.host} exposes the join service beyond this PC; set SERVICE_TOKEN first.`);
    return EXIT.ERROR;
  }
  const svc = createJoinServer({
    token: cfg.service.token,
    maxSessions: cfg.service.maxSessions,
    createSession: (meta) => new MeetingSession(cfg, meta),
    onEnded: (result) => reportSessionEnded(result, cfg.sessionEnded.url ? cfg.sessionEnded : null, cfg.outputDir),
    renderDocx: markdownToDocx,
    playbook: playbookReader(),
    log,
  });
  await new Promise<void>((ok, fail) => {
    svc.server.once('error', fail);
    svc.server.listen(cfg.service.port, cfg.service.host, () => ok());
  });
  log.info(
    `join service listening on http://${cfg.service.host}:${cfg.service.port} ` +
      `(max ${cfg.service.maxSessions} meetings, auth ${cfg.service.token ? 'on' : 'off'}, ` +
      `session-ended webhook ${cfg.sessionEnded.url ? 'on' : 'off'})`,
  );

  return new Promise<number>((done) => {
    onStopSignal(async (why) => {
      log.info(`shutting down (${why}): leaving ${svc.active.size} meeting(s)...`);
      svc.server.close();
      await svc.stopAll(why);
      done(EXIT.OK);
    });
  });
}

async function main(): Promise<number> {
  const cfg = loadConfig();
  setDebug(cfg.debug);
  log.info(`platform ${process.platform} ${process.arch}, node ${process.version}`);
  if (cfg.botName !== cfg.botNameRequested) {
    log.warn(`Teams only allows letters, numbers, spaces and - ' . _ @ in guest names: "${cfg.botNameRequested}" -> "${cfg.botName}"`);
  }
  log.info(`bot name "${cfg.botName}"${cfg.serve ? '' : `, output slug "${cfg.meetingSlug}"`}`);
  return cfg.serve ? serve(cfg) : runOnce(cfg);
}

main().then(
  (code) => process.exit(code),
  (e) => {
    log.error((e as Error).stack ?? String(e));
    process.exit(EXIT.ERROR);
  },
);
