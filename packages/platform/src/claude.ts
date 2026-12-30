import { accessSync, constants, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';

// Used by the extension for editors too, so it must stay light.

/** Claude Code on this machine, or `null`. `TRUEFRAME_CLAUDE` names another file, or is "off". */
export function findClaude(env: NodeJS.ProcessEnv = process.env): string | null {
  const works = (f: string) => { try { accessSync(f, constants.X_OK); return statSync(f).isFile(); } catch { return false; } };
  const own = env['TRUEFRAME_CLAUDE'];
  if (own) return own !== 'off' && isAbsolute(own) && works(own) ? own : null;
  const home = env['HOME'] ?? homedir();
  const name = process.platform === 'win32' ? 'claude.exe' : 'claude';
  // An editor starts programs with a shorter PATH than a terminal has.
  return [...(env['PATH'] ?? '').split(delimiter).filter(isAbsolute), join(home, '.local/bin'), join(home, '.claude/local'), '/opt/homebrew/bin', '/usr/local/bin'].map((d) => join(d, name)).find(works) ?? null;
}
