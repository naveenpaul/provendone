import { basename, dirname, join } from 'node:path';
import { existsSync } from 'node:fs';
import { readDefaultBranch } from './github.js';
import { run } from './run.js';

export type GitResult = { success: true; stdout: string } | { success: false; message: string };

export async function git(args: string[], cwd: string, options: string[] = []): Promise<GitResult> {
  const done = await run('git', [...options, ...args], '', cwd);
  if (!done.success) return done;
  return done.code === 0
    ? { success: true, stdout: done.stdout.trimEnd() }
    : { success: false, message: `git ${args[0]} failed: ${done.stderr.trim()}` };
}

export type Workplace = { path: string; branch: string };
export type WorkplaceResult = { success: true; workplace: Workplace; exists: boolean } | { success: false; message: string };

/** Where the work for an issue lives: a folder next to the repo, on its own branch. */
export async function findWorkplace(number: number, cwd: string): Promise<WorkplaceResult> {
  // The first worktree listed is always the main one, even when run from another.
  const list = await git(['worktree', 'list', '--porcelain'], cwd);
  if (!list.success) return list;
  const root = list.stdout.split('\n')[0]?.replace(/^worktree /, '') ?? cwd;
  const branch = `provendone/issue-${number}`;
  const path = join(dirname(root), `${basename(root)}-issue-${number}`);
  const found = await git(['branch', '--list', branch], cwd);
  if (!found.success) return found;
  return { success: true, workplace: { path, branch }, exists: found.stdout !== '' || existsSync(path) };
}

/** Git for folders an agent wrote in. A repo can keep its hooks there, so git could run the agent's code outside the limits. */
export function gitWithoutHooks(args: string[], cwd: string): Promise<GitResult> {
  return git(args, cwd, ['-c', 'core.hooksPath=/dev/null']);
}

/** The latest commit of the default branch on GitHub, whatever the local copy says. */
export async function fetchDefaultBranch(cwd: string): Promise<GitResult> {
  const branch = await readDefaultBranch(cwd);
  if (!branch.success) return branch;
  return fetchCommit(branch.stdout.trim(), cwd);
}

/** The latest commit of a PR on GitHub, also when it comes from a fork. */
export function fetchPrCommit(number: number, cwd: string): Promise<GitResult> {
  return fetchCommit(`refs/pull/${number}/head`, cwd);
}

async function fetchCommit(ref: string, cwd: string): Promise<GitResult> {
  const fetched = await git(['fetch', '--quiet', 'origin', ref], cwd);
  return fetched.success ? git(['rev-parse', 'FETCH_HEAD'], cwd) : fetched;
}
