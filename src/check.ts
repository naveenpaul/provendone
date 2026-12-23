import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { itemTickedBy, withProgress, type DoneItem, type Ticket } from './contract.js';
import { fetchDefaultBranch, findWorkplace, gitWithoutHooks, type Workplace } from './git.js';
import { readAccess, readHistory, replaceDescription } from './github.js';
import { runLimited, turnOffLimits, turnOnLimits, type Place } from './limits.js';
import { readLockedTicket } from './lock.js';

export type ItemResult =
  | { type: 'proven' }
  | { type: 'passes without the change' }
  | { type: 'fails' }
  | { type: 'ticked by a person'; by: string }
  | { type: 'waiting for a person' };
export type CheckedItem = { item: DoneItem; result: ItemResult };

type Failed = { type: 'failed'; message: string };
export type CheckResult =
  | { type: 'all done'; items: CheckedItem[]; title: string; commit: string; workplace: Workplace }
  | { type: 'not done'; items: CheckedItem[] }
  | { type: 'not committed'; workplace: Workplace; files: string[] }
  | Failed;

/** Runs the proof of every done item, ticks the proven ones in the issue, and clears every tick that doesn't count. */
export async function check(number: number, cwd: string): Promise<CheckResult> {
  const locked = await readLockedTicket(number, cwd);
  if (locked.type === 'failed') return locked;
  const { ticket, doneItems } = locked;

  const place = await findWorkplace(number, cwd);
  if (!place.success) return failed(place.message);
  const { workplace } = place;
  if (!existsSync(workplace.path)) return failed(`Issue #${number} has no build folder. Run: provendone build ${number}`);

  const status = await gitWithoutHooks(['status', '--porcelain', '--no-renames', '--untracked-files=all', '-z'], workplace.path);
  if (!status.success) return failed(status.message);
  const files = status.stdout.split('\0').filter((entry) => entry !== '').map((entry) => entry.slice(3)); // After "XY ".
  if (files.length > 0) return { type: 'not committed', workplace, files };

  const work = await gitWithoutHooks(['rev-parse', 'HEAD'], workplace.path);
  if (!work.success) return failed(work.message);
  const main = await fetchDefaultBranch(cwd);
  if (!main.success) return failed(main.message);

  const checked = await checkCommit(number, { ticket, doneItems }, { work: work.stdout, main: main.stdout }, cwd);
  if (checked.type === 'failed') return checked;
  const { items } = checked;

  const ticks = items.map(({ result }) => isDone(result));
  const after = withProgress(ticket.description, ticks, work.stdout);
  if (after !== ticket.description) {
    const saved = await replaceDescription(number, ticket, after, cwd);
    if (!saved.success) return failed(saved.message);
  }
  if (!ticks.every((ticked) => ticked)) return { type: 'not done', items };
  return { type: 'all done', items, title: ticket.title, commit: work.stdout, workplace };
}

type Commits = { work: string; main: string };
type Checked = { type: 'checked'; items: CheckedItem[] } | Failed;

/** The result of every done item for exactly this commit. Only reads the issue. */
export async function checkCommit(number: number, { ticket, doneItems }: { ticket: Ticket; doneItems: DoneItem[] }, commits: Commits, cwd: string): Promise<Checked> {
  const people = await readPeopleTicks(number, ticket.description, doneItems, commits.work, cwd);
  return people.type === 'failed' ? people : checkItems(doneItems, people.names, commits, cwd);
}

export const isDone = ({ type }: ItemResult) => type === 'proven' || type === 'ticked by a person';

export function describe(result: ItemResult): string {
  switch (result.type) {
    case 'proven':
      return 'proven';
    case 'passes without the change':
      return 'not proven: passes without the change';
    case 'fails':
      return 'not proven: fails';
    case 'ticked by a person':
      return `ticked by ${result.by}`;
    case 'waiting for a person':
      return 'waiting for a person';
  }
}

/** For each done item a person must check, who with write access ticked it for this commit, or null. */
async function readPeopleTicks(number: number, description: string, doneItems: DoneItem[], commit: string, cwd: string): Promise<{ type: 'read'; names: (string | null)[] } | Failed> {
  const history = await readHistory(number, cwd);
  if (!history.success) return failed(history.message);
  const names: (string | null)[] = [];
  for (const [index, { proof }] of doneItems.entries()) {
    const by = proof.type === 'human' ? itemTickedBy(description, history.edits, index, commit) : null;
    const access = by === null ? null : await readAccess(by, cwd);
    if (access !== null && !access.success) return failed(access.message);
    names.push(access?.canWrite === true ? by : null);
  }
  return { type: 'read', names };
}

/** Runs the proofs in two temporary copies of the repo: one with the new work, one of the main branch with only its tests. */
async function checkItems(doneItems: DoneItem[], people: (string | null)[], commits: Commits, cwd: string): Promise<Checked> {
  const folder = await realpath(await mkdtemp(join(tmpdir(), 'provendone-check-')));
  const place = (name: string): Place => ({ folder: join(folder, name), repo: join(folder, name, 'repo') });
  const work = place('work');
  const main = place('main');
  try {
    for (const { repo } of [work, main]) await mkdir(repo, { recursive: true });
    const limits = await turnOnLimits(work);
    if (!limits.success) return failed(`Can't limit what proofs can do, so none were run: ${limits.message}`);
    const ready = await prepare(work, main, commits, cwd);
    if (ready.type === 'failed') return ready;

    const items: CheckedItem[] = [];
    for (const [index, item] of doneItems.entries()) {
      if (item.proof.type === 'human') {
        const by = people[index] ?? null;
        items.push({ item, result: by === null ? { type: 'waiting for a person' } : { type: 'ticked by a person', by } });
        continue;
      }
      const withWork = await runLimited(item.proof.command, work);
      if (!withWork.success) return failed(withWork.message);
      if (withWork.code !== 0) {
        items.push({ item, result: { type: 'fails' } });
        continue;
      }
      const without = await runLimited(item.proof.command, main);
      if (!without.success) return failed(without.message);
      items.push({ item, result: { type: without.code === 0 ? 'passes without the change' : 'proven' } });
    }
    return { type: 'checked', items };
  } finally {
    await turnOffLimits();
    for (const { repo } of [work, main]) await gitWithoutHooks(['worktree', 'remove', '--force', repo], cwd);
    await rm(folder, { recursive: true, force: true });
  }
}

const TEST_FILE = /(^|\/)(test|tests|__tests__)\/|\.(test|spec)\.[^/]*$/;

async function prepare(work: Place, main: Place, commits: Commits, cwd: string): Promise<{ type: 'ready' } | Failed> {
  for (const [{ repo }, commit] of [[work, commits.work], [main, commits.main]] as const) {
    const added = await gitWithoutHooks(['worktree', 'add', '--quiet', '--detach', repo, commit], cwd);
    if (!added.success) return failed(added.message);
  }
  // Three dots: what the work changed since it left main, not what main changed since.
  const changed = await gitWithoutHooks(['diff', '--name-only', '--no-renames', '--diff-filter=d', '-z', `${commits.main}...${commits.work}`], work.repo);
  if (!changed.success) return failed(changed.message);
  const tests = changed.stdout.split('\0').filter((file) => TEST_FILE.test(file));
  if (tests.length > 0) {
    const copied = await gitWithoutHooks(['checkout', commits.work, '--', ...tests.map((file) => `:(literal)${file}`)], main.repo);
    if (!copied.success) return failed(copied.message);
  }

  for (const place of [work, main]) {
    const install = installCommand(place.repo);
    if (install === null) continue;
    const installed = await runLimited(install, place);
    if (!installed.success) return failed(installed.message);
    if (installed.code !== 0) {
      const where = place === work ? 'the new work' : 'the main branch';
      return failed(`Could not install the packages of ${where}, so no proof was run. ${install} said:\n${`${installed.stdout}\n${installed.stderr}`.trim()}`);
    }
  }
  return { type: 'ready' };
}

function installCommand(repo: string): string | null {
  if (existsSync(join(repo, 'pnpm-lock.yaml'))) return 'pnpm install --frozen-lockfile';
  if (existsSync(join(repo, 'package-lock.json'))) return 'npm ci';
  return null;
}

const failed = (message: string): Failed => ({ type: 'failed', message });
