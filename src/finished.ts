import { onlyAddsTests } from './added-tests.js';
import { TEST_FILE, type Commits, type OldProof } from './check.js';
import type { DoneItem } from './contract.js';
import { gitWithoutHooks } from './git.js';
import { findTrustedLabel, readFinishedIssues, readPrFiles, type FinishedIssue } from './github.js';
import { deletedText, describeDifference, readLock, RETIRED, type Tell } from './lock.js';
import { FOUR, sideBySide } from './side-by-side.js';

/** A test behind a finished issue's proof that the new work changed or deleted. */
export type ChangedTest = { file: string; change: 'changed' | 'deleted'; issues: number[] };

type Failed = { type: 'failed'; message: string };
type Finished = { type: 'protected'; number: number; doneItems: DoneItem[]; tests: string[] } | { type: 'ignored' } | { type: 'no valid lock'; message: string } | Failed;

/** What finished issues ask of the new work: which proofs to run again, and which of their tests it changed. Runs none of them. */
export async function readOldWork(commits: Commits, tell: Tell, cwd: string): Promise<{ type: 'read'; proofs: OldProof[]; changed: ChangedTest[] } | Failed> {
  const issues = await readFinishedIssues(cwd);
  if (!issues.success) return failed(issues.message);
  const finished = await sideBySide(issues.finished, FOUR, (issue) => readFinished(issue, tell, cwd));
  const unread = finished.find((issue) => issue.type === 'failed');
  if (unread !== undefined) return unread;
  const broken = finished.filter((issue) => issue.type === 'no valid lock');
  if (broken.length > 0) return failed(broken.map(({ message }) => message).join('\n'));

  const kept = finished.filter((issue) => issue.type === 'protected');
  const changed = await findChangedTests(kept, commits, cwd);
  if (changed.type === 'failed') return changed;
  const proofs = kept.flatMap(({ number, doneItems }) =>
    doneItems.flatMap((item) => (item.proof.type === 'command' ? [{ issue: number, item, command: item.proof.command }] : [])));
  return { type: 'read', proofs, changed: changed.tests };
}

async function readFinished({ number, ticket, labels, pr }: FinishedIssue, tell: Tell, cwd: string): Promise<Finished> {
  const retired = await findTrustedLabel(labels, RETIRED, cwd);
  if (!retired.success) return failed(retired.message);
  if (retired.added !== null) return { type: 'ignored' };
  const lock = await readLock(number, ticket, cwd);
  switch (lock.type) {
    case 'failed':
      return lock;
    case 'never locked':
      return { type: 'ignored' };
    case 'lock cancelled':
      return { type: 'no valid lock', message: `The contract of finished issue #${number} was edited after it was locked, so its lock is no longer valid and its proofs were not run.
Someone with write access must lock issue #${number} again, or add the label "${RETIRED}" to it.` };
    case 'locked text deleted':
      return { type: 'no valid lock', message: deletedText(number, 'finished') };
    case 'locked': {
      if (lock.shows.type === 'something else') tell(describeDifference(number, lock.shows));
      const files = await readPrFiles(pr, cwd);
      if (!files.success) return failed(files.message);
      return { type: 'protected', number, doneItems: lock.doneItems, tests: files.files.filter((file) => TEST_FILE.test(file)) };
    }
  }
}

async function findChangedTests(finished: { number: number; tests: string[] }[], { work, main }: Commits, cwd: string): Promise<{ type: 'found'; tests: ChangedTest[] } | Failed> {
  // What the work changed since it left main, not what main changed since.
  const base = await gitWithoutHooks(['merge-base', main, work], cwd);
  if (!base.success) return failed(base.message);
  const diff = await gitWithoutHooks(['diff', '--name-status', '--no-renames', '-z', base.stdout, work], cwd);
  if (!diff.success) return failed(diff.message);
  const tests: ChangedTest[] = [];
  for (const [, status, file = ''] of diff.stdout.matchAll(/([A-Z])\0([^\0]+)\0/g)) {
    const issues = finished.filter((issue) => issue.tests.includes(file)).map(({ number }) => number);
    if (issues.length === 0 || status === 'A') continue; // Main no longer has it, so there is no old test to change.
    if (status === 'D') {
      tests.push({ file, change: 'deleted', issues });
      continue;
    }
    const before = await gitWithoutHooks(['cat-file', 'blob', `${base.stdout}:${file}`], cwd);
    const after = await gitWithoutHooks(['cat-file', 'blob', `${work}:${file}`], cwd);
    if (!before.success || !after.success || !onlyAddsTests(before.stdout, after.stdout)) tests.push({ file, change: 'changed', issues });
  }
  return { type: 'found', tests };
}

const failed = (message: string): Failed => ({ type: 'failed', message });
