import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PLAYBOOK_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'playbooks');

export function playbookReader(dir: string = PLAYBOOK_DIR): (name: string) => string | null {
  return (name) => {
    if (!/^[a-z][a-z0-9-]{0,40}$/.test(name)) return null;
    const file = join(dir, `${name}.md`);
    return existsSync(file) ? readFileSync(file, 'utf8') : null;
  };
}
