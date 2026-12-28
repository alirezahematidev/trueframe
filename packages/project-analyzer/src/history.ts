import { git, uncommitted } from './git.ts';
import type { Commit } from './locate.ts';

/** What was changed lately in a project and what is being changed now, with paths as the project has them. `null` without git. */
export async function readHistory(root: string, commits = 400): Promise<{ history: Commit[]; changing: string[] } | null> {
  const [log, changing] = await Promise.all([
    git(root, ['log', '--no-merges', '-n', String(commits), '--date=short', '--pretty=format:%x1e%h%x1f%ad%x1f%s', '--name-only', '--relative', '--no-ext-diff', '--', '.']),
    uncommitted(root),
  ]);
  if (log === null) return null;
  const history = log.split('\x1e').slice(1).map((c): Commit => {
    const [head = '', ...files] = c.split('\n');
    const [id = '', date = '', subject = ''] = head.split('\x1f');
    return { id, date, subject, files: files.filter(Boolean) };
  });
  return { history, changing };
}
