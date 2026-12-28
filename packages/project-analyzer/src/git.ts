import { execFile } from 'node:child_process';

/** Nothing the repository configures is run, nothing is fetched, and nothing is written, not even the index. */
const SAFE = ['--no-optional-locks', '--no-pager', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'log.showSignature=false', '-c', 'core.quotePath=false'];
/** What git says, or `null` if it fails or there is none. */
export const git = (root: string, args: string[]): Promise<string | null> => new Promise((done) => {
  execFile('git', [...SAFE, ...args], { cwd: root, timeout: 5000, maxBuffer: 32_000_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1' } }, (e, out) => done(e ? null : out));
});
/** Files that differ from the last commit, or are not in it. */
export async function uncommitted(root: string): Promise<string[]> {
  const [changed, added] = await Promise.all([
    git(root, ['diff', '--name-only', '--relative', '--no-ext-diff', '-z', 'HEAD', '--', '.']),
    git(root, ['ls-files', '--others', '--exclude-standard', '-z', '--', '.']),
  ]);
  return [...new Set([changed, added].flatMap((x) => x?.split('\0').filter(Boolean) ?? []))];
}
