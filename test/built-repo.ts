import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { withContract, type DoneItem } from '../src/contract.js';
import { fakeRepo, type Typing } from './fake.js';

export const TITLE = 'Part payments';
export const FEATURE = { 'balance.js': 'exports.balance = (total, paid) => total - paid;\n' };

export const command = (text: string, command: string): DoneItem => ({ text, proof: { type: 'command', command } });
export const marked = (text: string, command: string): DoneItem => ({ text, proof: { type: 'command without limits', command } });
export const NOT_RUN = 'not proven: no saved pass for this commit, and it only runs after a yes in a terminal on your own computer';
export const QUESTION = 'Type yes to agree';
/** How the CLI shows an item and its result. */
export const shown = ({ text, proof }: DoneItem, result: string) =>
  `${text}\n  ${proof.type === 'human' ? `A person checks: ${proof.steps}` : `Proof: ${proof.command}`}\n  Result: ${result}\n`;
export const tick = (text: string) => (body: string) => body.replace(`- [ ] ${text}`, `- [x] ${text}`);
export const untick = (text: string) => (body: string) => body.replace(`- [x] ${text}`, `- [ ] ${text}`);

export const BALANCE = command('Paying 4000 of 10000 leaves 6000', `node -e "process.exit(require('./balance.js').balance(10000, 4000) === 6000 ? 0 : 1)"`);
export const PHONE: DoneItem = { text: 'Easy to read on a phone', proof: { type: 'human', steps: 'Open an order on a phone.' } };

export const YES: Typing = { terminal: true, text: 'yes\n' };
/** Someone at a terminal who doesn't answer. */
export const SILENT: Typing = { terminal: true, text: '' };

/** Text that nobody agreed to. */
export const CHEAPER = (body: string) => body.replace('leaves 6000', 'leaves 0').replace('=== 6000', '=== 0');
export const DIFFERENT = 'Issue #7 shows something different from its locked text';

/** A marked item that notes each run in a file outside the repo. By default it is proven by FEATURE. */
export function countedItem(text: string, test = 'test -f balance.js') {
  const log = join(mkdtempSync(join(tmpdir(), 'provendone-runs-')), 'runs.txt');
  return { item: marked(text, `echo ran >> '${log}'; ${test}`), runs: () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').length - 1 : 0) };
}

/** Changes the contract without touching its commands, and locks it again. */
export function changeAndLock(repo: { edit(editor: string, change: (body: string) => string): void }, from: string, to: string) {
  repo.edit('owner', (body) => untick('Lock this feature')(body).replace(from, to));
  repo.edit('owner', tick('Lock this feature'));
}

/** A repo whose contract is locked and built, with `files` committed as the new work. */
export async function builtRepo(doneItems: DoneItem[], files: Record<string, string> = FEATURE, onMain: Record<string, string> = {}) {
  const repo = fakeRepo(TITLE, withContract({ title: TITLE, description: 'Let customers pay in parts.' }, {
    requirements: [{ text: 'Customers can pay in parts.', source: 'human' }],
    outOfScope: [],
    doneItems,
  }));
  const write = (folder: string, all: Record<string, string>) => {
    for (const [name, text] of Object.entries(all)) {
      mkdirSync(dirname(join(folder, name)), { recursive: true });
      writeFileSync(join(folder, name), text);
    }
  };
  write(repo.repo, onMain);
  repo.startGit();
  repo.edit('owner', tick('Lock this feature'));
  const built = await repo.run(['build', '7'], [{ finished: true, summary: 'Added the balance.' }]);
  assert.equal(built.status, 0, built.stderr);
  const commit = () => {
    repo.git(['add', '-A'], repo.workplace);
    repo.git(['commit', '-qm', 'work'], repo.workplace);
  };
  write(repo.workplace, files);
  commit();
  /** Commits more work. Null deletes a file. */
  const change = (all: Record<string, string | null>) => {
    for (const [name, text] of Object.entries(all)) {
      if (text === null) rmSync(join(repo.workplace, name));
      else write(repo.workplace, { [name]: text });
    }
    commit();
  };
  const latest = () => repo.git(['rev-parse', 'HEAD'], repo.workplace).slice(0, 7);
  const newerCommit = () => {
    const old = latest();
    write(repo.workplace, { 'notes.txt': `After ${old}\n` });
    commit();
    assert.notEqual(latest(), old);
  };
  return { ...repo, commit, change, latest, newerCommit };
}

/** An old feature on the main branch, and the tests of its finished issue #5. */
export const OLD_TESTS = {
  'test/price.test.js': `const { test } = require('node:test');
const assert = require('node:assert');
const { price } = require('../price.js');

test('one costs 100', () => {
  assert.equal(price(1), 100);
});
`,
  'test/total.js': `require('node:assert').equal(require('../price.js').price(3), 300);\n`,
};
export const OLD_FEATURE = { 'price.js': 'exports.price = (count) => count * 100;\n', ...OLD_TESTS };
export const BROKEN_PRICE = 'exports.price = () => 0;\n';
export const PRICE = command('Two cost 200', `node -e "process.exit(require('./price.js').price(2) === 200 ? 0 : 1)"`);

/** Adds an issue that someone with write access locked, and that a merged PR closed as completed. */
export function finishedIssue(repo: ReturnType<typeof fakeRepo>, number = 5, doneItems = [PRICE], files = Object.keys(OLD_FEATURE)) {
  const title = `Old feature ${number}`;
  const body = withContract({ title, description: 'An old feature.' }, { requirements: [{ text: 'It works.', source: 'human' }], outOfScope: [], doneItems });
  repo.setOld(number, { title, edits: [], renames: [], state: 'CLOSED', stateReason: 'COMPLETED', closedBy: 'merged PR', labels: [], files });
  repo.editOld(number, 'owner', () => body);
  repo.editOld(number, 'owner', tick('Lock this feature'));
}

/** Work for issue #7 on a repo where issue #5 is finished. */
export async function repoWithOldWork(files: Record<string, string> = {}, onMain: Record<string, string> = OLD_FEATURE) {
  const repo = await builtRepo([BALANCE], { ...FEATURE, ...files }, onMain);
  finishedIssue(repo);
  return repo;
}
