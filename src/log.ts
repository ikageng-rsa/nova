// Logs go to stderr so stdout carries only committed caption JSON lines.
let debugEnabled = false;

export function setDebug(on: boolean): void {
  debugEnabled = on;
}

function ts(): string {
  return new Date().toISOString();
}

export const log = {
  info: (...a: unknown[]) => console.error(`${ts()} INFO `, ...a),
  warn: (...a: unknown[]) => console.error(`${ts()} WARN `, ...a),
  error: (...a: unknown[]) => console.error(`${ts()} ERROR`, ...a),
  debug: (...a: unknown[]) => {
    if (debugEnabled) console.error(`${ts()} DEBUG`, ...a);
  },
};
