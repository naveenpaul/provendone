import { checkCommit, isDone, type CheckedItem } from './check.js';
import { fetchDefaultBranch, fetchPrCommit } from './git.js';
import { readAccess, readPr, type LinkedIssue } from './github.js';
import { readLockedTicket } from './lock.js';

export const NO_CONTRACT = 'no contract needed';

export type GateResult =
  | { type: 'no contract needed'; by: string }
  | { type: 'not one issue'; issues: LinkedIssue[] }
  | { type: 'all done' | 'not done'; issue: number; commit: string; items: CheckedItem[] }
  | { type: 'failed'; message: string };

/** Decides whether a PR may be merged. It only reads from GitHub, needs no build folder, and never runs anything without limits. */
export async function gate(number: number, cwd: string): Promise<GateResult> {
  const pr = await readPr(number, cwd);
  if (!pr.success) return failed(pr.message);

  const by = pr.labels.find(({ name }) => name === NO_CONTRACT)?.addedBy ?? null;
  if (by !== null) {
    const access = await readAccess(by, cwd);
    if (!access.success) return failed(access.message);
    if (access.canWrite) return { type: 'no contract needed', by };
  }

  const [issue, ...others] = pr.issues;
  if (issue === undefined || others.length > 0 || !issue.inThisRepo) return { type: 'not one issue', issues: pr.issues };
  const locked = await readLockedTicket(issue.number, cwd);
  if (locked.type === 'failed') return locked;

  const work = await fetchPrCommit(number, cwd);
  if (!work.success) return failed(work.message);
  const main = await fetchDefaultBranch(cwd);
  if (!main.success) return failed(main.message);
  const checked = await checkCommit(issue.number, locked, { work: work.stdout, main: main.stdout }, { type: 'nobody' }, cwd);
  if (checked.type === 'failed') return checked;
  const { items } = checked;
  const type = items.every(({ result }) => isDone(result)) ? 'all done' : 'not done';
  return { type, issue: issue.number, commit: work.stdout, items };
}

const failed = (message: string): GateResult => ({ type: 'failed', message });
