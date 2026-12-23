import { checkCommit, isDone, runOldProofs, type CheckedItem, type OldProof } from './check.js';
import { readOldWork, type ChangedTest } from './finished.js';
import { fetchDefaultBranch, fetchPrCommit } from './git.js';
import { findTrustedLabel, readPr, readPushedAt, type Label, type LinkedIssue, type Source } from './github.js';
import { describeDifference, readLockedTicket, type Locked, type Tell } from './lock.js';

export const NO_CONTRACT = 'no contract needed';
export const APPROVED = 'test changes approved';

/** How the PR does on its own contract. */
export type OwnWork = { type: 'no contract needed'; by: string } | { type: 'all done' | 'not done'; issue: number; items: CheckedItem[] };
/** The tests of finished issues that the PR changed, and whether a person agreed to that for its latest commit. */
export type OldTests = { type: 'unchanged' } | { type: 'approved'; by: string; tests: ChangedTest[] } | { type: 'waiting for approval'; tests: ChangedTest[] };

export type GateResult =
  | { type: 'not one issue'; issues: LinkedIssue[] }
  | { type: 'passed' | 'blocked'; commit: string; own: OwnWork; broken: OldProof[]; oldTests: OldTests }
  | Failed;

type Failed = { type: 'failed'; message: string };

/** Decides whether a PR may be merged. It only reads from GitHub, needs no build folder, and never runs anything without limits. */
export async function gate(number: number, tell: Tell, cwd: string): Promise<GateResult> {
  const pr = await readPr(number, cwd);
  if (!pr.success) return failed(pr.message);

  const contract = await readContract(pr.labels, pr.issues, tell, cwd);
  if (contract.type === 'failed' || contract.type === 'not one issue') return contract;

  const work = await fetchPrCommit(number, cwd);
  if (!work.success) return failed(work.message);
  const main = await fetchDefaultBranch(cwd);
  if (!main.success) return failed(main.message);
  const commits = { work: work.stdout, main: main.stdout };

  // Everything about finished issues is read before any proof runs.
  const old = await readOldWork(commits, tell, cwd);
  if (old.type === 'failed') return old;
  const oldTests = await readApproval(old.changed, pr.labels, pr.source, commits.work, cwd);
  if (oldTests.type === 'failed') return oldTests;

  let own: OwnWork;
  if (contract.type === 'no contract needed') own = contract;
  else {
    const checked = await checkCommit(contract, commits, { type: 'nobody' }, cwd);
    if (checked.type === 'failed') return checked;
    const { items } = checked;
    own = { type: items.every(({ result }) => isDone(result)) ? 'all done' : 'not done', issue: contract.issue, items };
  }
  const ran = await runOldProofs(old.proofs, commits.work, cwd);
  if (ran.type === 'failed') return ran;
  const { broken } = ran;
  const passed = own.type !== 'not done' && broken.length === 0 && oldTests.type !== 'waiting for approval';
  return { type: passed ? 'passed' : 'blocked', commit: commits.work, own, broken, oldTests };
}

type ContractToMeet =
  | { type: 'no contract needed'; by: string }
  | (Locked & { issue: number })
  | { type: 'not one issue'; issues: LinkedIssue[] }
  | Failed;

/** The contract this PR must meet, unless a person excused it from having one. */
async function readContract(labels: Label[], issues: LinkedIssue[], tell: Tell, cwd: string): Promise<ContractToMeet> {
  const excused = await findTrustedLabel(labels, NO_CONTRACT, cwd);
  if (!excused.success) return failed(excused.message);
  if (excused.added !== null) return { type: 'no contract needed', by: excused.added.by };

  const [issue, ...others] = issues;
  if (issue === undefined || others.length > 0 || !issue.inThisRepo) return { type: 'not one issue', issues };
  const locked = await readLockedTicket(issue.number, cwd);
  if (locked.type === 'failed') return locked;
  if (locked.shows.type === 'something else') tell(describeDifference(issue.number, locked.shows));
  return { ...locked, issue: issue.number };
}

/** An approval only counts if the label was added after the PR's latest commit reached GitHub. */
async function readApproval(tests: ChangedTest[], labels: Label[], source: Source, commit: string, cwd: string): Promise<OldTests | Failed> {
  if (tests.length === 0) return { type: 'unchanged' };
  const approved = await findTrustedLabel(labels, APPROVED, cwd);
  if (!approved.success) return failed(approved.message);
  if (approved.added === null) return { type: 'waiting for approval', tests };
  const pushed = await readPushedAt(source, commit, cwd);
  if (!pushed.success) return failed(pushed.message);
  const { by, at } = approved.added;
  return pushed.at !== null && at > pushed.at ? { type: 'approved', by, tests } : { type: 'waiting for approval', tests };
}

const failed = (message: string): Failed => ({ type: 'failed', message });
