import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { itemTickedBy, savedFor, withProgress, withSavedResult, type DoneItem, type SavedResult, type Ticket } from './contract.js';
import { fetchDefaultBranch, findWorkplace, gitWithoutHooks, type Workplace } from './git.js';
import { readAccess, readHistory, readLogin, replaceDescription } from './github.js';
import { runLimited, runUnlimited, turnOffLimits, turnOnLimits, type Place } from './limits.js';
import { readLockedTicket } from './lock.js';
import type { Run } from './run.js';

export type ItemResult =
  | { type: 'proven' }
  | { type: 'passes without the change' }
  | { type: 'fails' }
  | { type: 'not run' }
  | { type: 'ticked by a person'; by: string }
  | { type: 'waiting for a person' };
export type CheckedItem = { item: DoneItem; result: ItemResult };

/** Everything a person must see before commands run without limits. */
export type Request = { commands: string[]; commit: string; changes: string };
/** Who can say yes to running commands without limits. */
export type Person = { type: 'at a terminal'; ask: (request: Request) => Promise<boolean> } | { type: 'nobody' };

type Failed = { type: 'failed'; message: string };
export type CheckResult =
  | { type: 'all done'; items: CheckedItem[]; title: string; commit: string; workplace: Workplace }
  | { type: 'not done'; items: CheckedItem[] }
  | { type: 'not committed'; workplace: Workplace; files: string[] }
  | Failed;

/** Runs the proof of every done item, ticks the proven ones in the issue, and clears every tick that doesn't count. */
export async function check(number: number, person: Person, cwd: string): Promise<CheckResult> {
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

  const checked = await checkCommit(number, { ticket, doneItems }, { work: work.stdout, main: main.stdout }, person, cwd);
  if (checked.type === 'failed') return checked;
  const { items, ran } = checked;

  const ticks = items.map(({ result }) => isDone(result));
  // An old result that looks the same goes first. Otherwise the history would still show who saved that one, and when.
  const same = ran.filter(({ index, saved }) => withSavedResult(ticket.description, index, saved) === ticket.description);
  const cleared = same.reduce((text, { index }) => withSavedResult(text, index, null), ticket.description);
  const after = ran.reduce((text, { index, saved }) => withSavedResult(text, index, saved), withProgress(cleared, ticks, work.stdout));
  let before = ticket.description;
  for (const description of [cleared, after]) {
    if (description === before) continue;
    const saved = await replaceDescription(number, { title: ticket.title, description: before }, description, cwd);
    if (!saved.success) return failed(saved.message);
    before = description;
  }
  if (!ticks.every((ticked) => ticked)) return { type: 'not done', items };
  return { type: 'all done', items, title: ticket.title, commit: work.stdout, workplace };
}

type Commits = { work: string; main: string };
/** `ran` holds what ran without limits this time, by the index of its item. */
type Checked = { type: 'checked'; items: CheckedItem[]; ran: { index: number; saved: SavedResult }[] } | Failed;

/** The result of every done item for exactly this commit. Only reads the issue. */
export async function checkCommit(number: number, { ticket, doneItems }: { ticket: Ticket; doneItems: DoneItem[] }, commits: Commits, person: Person, cwd: string): Promise<Checked> {
  const planned = await planItems(number, ticket.description, doneItems, commits, person, cwd);
  if (planned.type === 'failed') return planned;
  return checkItems(planned.plans, commits, cwd);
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
    case 'not run':
      return 'not proven: no saved pass for this commit, and it only runs after a yes in a terminal on your own computer';
    case 'ticked by a person':
      return `ticked by ${result.by}`;
    case 'waiting for a person':
      return 'waiting for a person';
  }
}

type Plan = { item: DoneItem } & (
  | { type: 'known'; result: ItemResult }
  | { type: 'run with limits'; command: string }
  | { type: 'run without limits'; command: string; savedBy: string | null } // Who saved a result for this commit, even one that doesn't count.
);

/** What to do for each done item, in order. Asks the person before planning to run anything without limits. */
async function planItems(number: number, description: string, doneItems: DoneItem[], commits: Commits, person: Person, cwd: string): Promise<{ type: 'planned'; plans: Plan[] } | Failed> {
  const history = await readHistory(number, cwd);
  if (!history.success) return failed(history.message);
  const plans: Plan[] = [];
  for (const [index, item] of doneItems.entries()) {
    const { proof } = item;
    switch (proof.type) {
      case 'command':
        plans.push({ item, type: 'run with limits', command: proof.command });
        break;
      case 'command without limits': {
        const saved = savedFor(description, history.edits, index, commits.work);
        const access = saved?.outcome === 'proven' ? await readAccess(saved.by, cwd) : null;
        if (access !== null && !access.success) return failed(access.message);
        plans.push(access?.canWrite === true
          ? { item, type: 'known', result: { type: 'proven' } }
          : { item, type: 'run without limits', command: proof.command, savedBy: saved?.by ?? null });
        break;
      }
      case 'human': {
        const by = itemTickedBy(description, history.edits, index, commits.work);
        const access = by === null ? null : await readAccess(by, cwd);
        if (access !== null && !access.success) return failed(access.message);
        const ticked = by !== null && access?.canWrite === true;
        plans.push({ item, type: 'known', result: ticked ? { type: 'ticked by a person', by } : { type: 'waiting for a person' } });
        break;
      }
    }
  }

  const unlimited = plans.filter((plan) => plan.type === 'run without limits');
  if (unlimited.length === 0) return { type: 'planned', plans };
  const answer = await askPerson(unlimited, commits, person, cwd);
  if (answer.type === 'failed') return answer;
  if (answer.type === 'yes') return { type: 'planned', plans };
  return { type: 'planned', plans: plans.map((plan) => (plan.type === 'run without limits' ? { item: plan.item, type: 'known', result: { type: 'not run' } } : plan)) };
}

async function askPerson(unlimited: { command: string; savedBy: string | null }[], commits: Commits, person: Person, cwd: string): Promise<{ type: 'yes' } | { type: 'no' } | Failed> {
  if (person.type === 'nobody') return { type: 'no' };
  const login = await readLogin(cwd);
  if (!login.success) return failed(login.message);
  // A result they saved for this contract and commit means they already said yes to this command.
  if (unlimited.every(({ savedBy }) => savedBy === login.stdout)) return { type: 'yes' };
  // The repo's own settings can hide changes from a diff, so these options show every file as text.
  const changes = await gitWithoutHooks(['diff', '--text', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', `${commits.main}...${commits.work}`], cwd);
  if (!changes.success) return failed(changes.message);
  const yes = await person.ask({ commands: unlimited.map(({ command }) => command), commit: commits.work, changes: changes.stdout });
  return { type: yes ? 'yes' : 'no' };
}

/** Runs the proofs in two temporary copies of the repo: one with the new work, one of the main branch with only its tests. */
async function checkItems(plans: Plan[], commits: Commits, cwd: string): Promise<Checked> {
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
    const ran: { index: number; saved: SavedResult }[] = [];
    for (const [index, plan] of plans.entries()) {
      const { item } = plan;
      if (plan.type === 'known') {
        items.push({ item, result: plan.result });
        continue;
      }
      const proof = await prove(plan.command, plan.type === 'run with limits' ? runLimited : runUnlimited, work, main);
      if (proof.type === 'failed') return proof;
      items.push({ item, result: proof.result });
      if (plan.type === 'run without limits') {
        ran.push({ index, saved: { outcome: isDone(proof.result) ? 'proven' : 'failed', commit: commits.work } });
      }
    }
    return { type: 'checked', items, ran };
  } finally {
    await turnOffLimits();
    for (const { repo } of [work, main]) await gitWithoutHooks(['worktree', 'remove', '--force', repo], cwd);
    await rm(folder, { recursive: true, force: true });
  }
}

type Proof = { type: 'ran'; result: ItemResult } | Failed;

/** Runs a proof on the new work, and then on main, where it must fail. */
async function prove(command: string, runIn: (command: string, place: Place) => Promise<Run>, work: Place, main: Place): Promise<Proof> {
  const withWork = await runIn(command, work);
  if (!withWork.success) return failed(withWork.message);
  if (withWork.code !== 0) return { type: 'ran', result: { type: 'fails' } };
  const without = await runIn(command, main);
  if (!without.success) return failed(without.message);
  return { type: 'ran', result: { type: without.code === 0 ? 'passes without the change' : 'proven' } };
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
