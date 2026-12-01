import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The repo's playbooks/ folder: one Markdown file per document type (proposal.md, brs.md, …). */
export const PLAYBOOK_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'playbooks');

/** Reads playbooks/<name>.md on every call; null for unknown or unsafe names. */
export function playbookReader(dir: string = PLAYBOOK_DIR): (name: string) => string | null {
  return (name) => {
    if (!/^[a-z][a-z0-9-]{0,40}$/.test(name)) return null;
    const file = join(dir, `${name}.md`);
    return existsSync(file) ? readFileSync(file, 'utf8') : null;
  };
}
