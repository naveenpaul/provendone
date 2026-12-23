import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, test } from 'node:test';
import { withContract, type DoneItem } from '../src/contract.js';
import { fakeRepo } from './fake.js';

const TITLE = 'Part payments';
const CHECK = ['check', '7'];
const NOT_PROVEN = 'not proven: passes without the change';
const FEATURE = { 'balance.js': 'exports.balance = (total, paid) => total - paid;\n' };

const command = (text: string, command: string): DoneItem => ({ text, proof: { type: 'command', command } });
const shown = ({ text, proof }: DoneItem, result: string) =>
  `${text}\n  ${proof.type === 'command' ? `Proof: ${proof.command}` : `A person checks: ${proof.steps}`}\n  Result: ${result}\n`;
const tick = (text: string) => (body: string) => body.replace(`- [ ] ${text}`, `- [x] ${text}`);
const untick = (text: string) => (body: string) => body.replace(`- [x] ${text}`, `- [ ] ${text}`);

const BALANCE = command('Paying 4000 of 10000 leaves 6000', `node -e "process.exit(require('./balance.js').balance(10000, 4000) === 6000 ? 0 : 1)"`);
const PHONE: DoneItem = { text: 'Easy to read on a phone', proof: { type: 'human', steps: 'Open an order on a phone.' } };
const WAITING = shown(PHONE, 'waiting for a person');
const EXISTS = command('There is a balance file', 'test -f balance.js');

/** The ticket as `check` should leave it, with the commit under the PHONE item only. */
const withCommit = (commit: string) => (body: string) => body.replace('Open an order on a phone.', `$&\n  Check commit: ${commit}`);

/** A repo whose contract is locked and built, with `files` committed as the new work. */
async function builtRepo(doneItems: DoneItem[], files: Record<string, string> = FEATURE, onMain: Record<string, string> = {}) {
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
  const latest = () => repo.git(['rev-parse', 'HEAD'], repo.workplace).slice(0, 7);
  const newerCommit = () => {
    const old = latest();
    write(repo.workplace, { 'notes.txt': `After ${old}\n` });
    commit();
    assert.notEqual(latest(), old);
  };
  return { ...repo, commit, latest, newerCommit };
}

describe('check', { concurrency: 4 }, () => {
  test('shows and ticks every proven item', async () => {
    const installed = command('The balance works with its packages installed', 'test -d node_modules && test -f balance.js');
    const repo = await builtRepo([BALANCE, installed], FEATURE, { 'package-lock.json': '{}', '.gitignore': 'node_modules/\n' });
    const before = repo.body();
    const { status, stdout, stderr } = await repo.run(CHECK);
    assert.equal(status, 0, stdout + stderr);
    assert.ok(stdout.includes(shown(BALANCE, 'proven')), stdout);
    assert.ok(stdout.includes(shown(installed, 'proven')), stdout);
    assert.equal(repo.body(), tick(installed.text)(tick(BALANCE.text)(before)));
    assert.match((await repo.run(['clarify', '7'])).stdout, /Locked by owner/);
    assert.equal(repo.git(['worktree', 'list']).split('\n').length, 2, 'the temporary copies are gone');
  });

  test('rejects a proof that passes without the change', async () => {
    const empty = command('Payments are fast', 'echo ok');
    const repo = await builtRepo([BALANCE, empty]);
    const before = repo.body();
    const { status, stdout } = await repo.run(CHECK);
    assert.equal(status, 1);
    assert.ok(stdout.includes(shown(empty, NOT_PROVEN)), stdout);
    assert.equal(repo.body(), tick(BALANCE.text)(before));
  });

  test('copies only the test files to main', async () => {
    const useless = command('Payments are safe', 'node src/useless.spec.js');
    const useful = command('Paying 4000 of 10000 leaves 6000', 'node test/balance.js');
    const repo = await builtRepo([useless, useful], {
      ...FEATURE,
      'src/useless.spec.js': `require('node:assert').ok(true);\n`,
      'test/balance.js': `require('node:assert').equal(require('../balance.js').balance(10000, 4000), 6000);\n`,
    });
    const before = repo.body();
    const { status, stdout } = await repo.run(CHECK);
    assert.equal(status, 1);
    assert.ok(stdout.includes(shown(useless, NOT_PROVEN)), stdout);
    assert.ok(stdout.includes(shown(useful, 'proven')), stdout);
    assert.equal(repo.body(), tick(useful.text)(before));
  });

  test('unticks an item whose proof now fails', async () => {
    const repo = await builtRepo([BALANCE, EXISTS]);
    const before = repo.body();
    assert.equal((await repo.run(CHECK)).status, 0);
    assert.equal(repo.body(), tick(EXISTS.text)(tick(BALANCE.text)(before)));

    writeFileSync(join(repo.workplace, 'balance.js'), 'exports.balance = () => 0;\n');
    repo.commit();
    const { status, stdout } = await repo.run(CHECK);
    assert.equal(status, 1);
    assert.ok(stdout.includes(shown(BALANCE, 'not proven: fails')), stdout);
    assert.equal(repo.body(), tick(EXISTS.text)(before));
  });

  test('waits for a person with write access', async () => {
    const repo = await builtRepo([EXISTS, PHONE]);
    const before = repo.body();
    const waits = async () => {
      const { status, stdout } = await repo.run(CHECK);
      assert.equal(status, 1);
      assert.ok(stdout.includes(WAITING), stdout);
    };
    await waits();
    assert.equal(repo.body(), withCommit(repo.latest())(tick(EXISTS.text)(before)), 'the tool never ticks it');

    repo.edit('stranger', tick(PHONE.text));
    await waits();

    repo.edit('owner', untick(PHONE.text));
    repo.edit('owner', tick(PHONE.text));
    const { status, stdout, stderr } = await repo.run(CHECK);
    assert.equal(status, 0, stdout + stderr);
    assert.ok(stdout.includes(shown(PHONE, 'ticked by owner')), stdout);
  });

  test('shows the commit under each item a person must check', async () => {
    const print: DoneItem = { text: 'Easy to read on paper', proof: { type: 'human', steps: 'Print an order.' } };
    const repo = await builtRepo([PHONE, EXISTS, print]);
    const before = repo.body();
    await repo.run(CHECK);
    const expected = withCommit(repo.latest())(tick(EXISTS.text)(before)).replace('Print an order.', `$&\n  Check commit: ${repo.latest()}`);
    assert.equal(repo.body(), expected);
    assert.match((await repo.run(['clarify', '7'])).stdout, /Locked by owner/);
  });

  test('keeps a tick made for the latest commit', async () => {
    const repo = await builtRepo([EXISTS, PHONE]);
    const before = repo.body();
    await repo.run(CHECK);
    repo.edit('owner', tick(PHONE.text));
    for (const _ of [1, 2]) {
      const { status, stdout, stderr } = await repo.run(CHECK);
      assert.equal(status, 0, stdout + stderr);
      assert.ok(stdout.includes(shown(PHONE, 'ticked by owner')), stdout);
      assert.equal(repo.body(), withCommit(repo.latest())(tick(PHONE.text)(tick(EXISTS.text)(before))));
    }
  });

  test('clears a tick when there is a newer commit', async () => {
    const repo = await builtRepo([PHONE]);
    const before = repo.body();
    await repo.run(CHECK);
    repo.edit('owner', tick(PHONE.text));
    assert.equal((await repo.run(CHECK)).status, 0);

    repo.newerCommit();
    const { status, stdout } = await repo.run(CHECK);
    assert.equal(status, 1);
    assert.ok(stdout.includes(WAITING), stdout);
    assert.equal(repo.body(), withCommit(repo.latest())(before));

    repo.edit('owner', tick(PHONE.text));
    const again = await repo.run(CHECK);
    assert.equal(again.status, 0, again.stdout + again.stderr);
    assert.ok(again.stdout.includes(shown(PHONE, 'ticked by owner')), again.stdout);
  });

  test('clears a tick made before a commit was shown', async () => {
    const repo = await builtRepo([PHONE]);
    const before = repo.body();
    repo.edit('owner', tick(PHONE.text));
    const { status, stdout } = await repo.run(CHECK);
    assert.equal(status, 1);
    assert.ok(stdout.includes(WAITING), stdout);
    assert.equal(repo.body(), withCommit(repo.latest())(before));
  });

  test('clears a tick by someone who cannot write', async () => {
    const repo = await builtRepo([PHONE]);
    const before = repo.body();
    await repo.run(CHECK);
    repo.edit('stranger', tick(PHONE.text));
    const { status, stdout } = await repo.run(CHECK);
    assert.equal(status, 1);
    assert.ok(stdout.includes(WAITING), stdout);
    assert.equal(repo.body(), withCommit(repo.latest())(before));
  });

  test('rejects a tick when the commit line was changed by hand', async () => {
    const repo = await builtRepo([PHONE]);
    const before = repo.body();
    await repo.run(CHECK);
    const rejects = async (change: (body: string) => string) => {
      const old = repo.latest();
      repo.newerCommit();
      repo.edit('owner', (body) => change(body).replace(`Check commit: ${old}`, `Check commit: ${repo.latest()}`));
      assert.equal(repo.body(), withCommit(repo.latest())(tick(PHONE.text)(before)), 'it looks like a good tick');
      const { status, stdout } = await repo.run(CHECK);
      assert.equal(status, 1);
      assert.ok(stdout.includes(WAITING), stdout);
      assert.equal(repo.body(), withCommit(repo.latest())(before));
    };
    repo.edit('owner', tick(PHONE.text));
    await rejects((body) => body); // An old tick.
    await rejects(tick(PHONE.text)); // A tick added in the same edit.
  });

  test('stops when work is not committed', async () => {
    const repo = await builtRepo([BALANCE]);
    writeFileSync(join(repo.workplace, 'balance.js'), '// changed\n');
    writeFileSync(join(repo.workplace, 'brand-new.js'), '// new\n');
    const before = repo.body();
    const { status, stderr } = await repo.run(CHECK);
    assert.equal(status, 1);
    assert.match(stderr, /^ {2}balance\.js$/m);
    assert.match(stderr, /^ {2}brand-new\.js$/m);
    assert.equal(repo.ran(), '');
    assert.equal(repo.body(), before);
  });

  test('stops when the proof limits cannot be enforced', async () => {
    const repo = await builtRepo([BALANCE]);
    repo.breakLimits();
    const before = repo.body();
    const { status, stderr } = await repo.run(CHECK);
    assert.equal(status, 1);
    assert.match(stderr, /Can't limit what proofs can do.*made-up: the sandbox is missing/);
    assert.equal(repo.ran(), '');
    assert.equal(repo.body(), before);
  });

  test('refuses to check without a valid lock', async () => {
    const unlocked = await builtRepo([BALANCE]);
    unlocked.edit('owner', untick('Lock this feature'));
    const changed = await builtRepo([BALANCE]);
    changed.edit('owner', (body) => body.replace('leaves 6000', 'leaves 0'));
    const stranger = await builtRepo([BALANCE]);
    stranger.edit('owner', untick('Lock this feature'));
    stranger.edit('stranger', tick('Lock this feature'));
    for (const repo of [unlocked, changed, stranger]) {
      const before = repo.body();
      const { status, stderr } = await repo.run(CHECK);
      assert.equal(status, 1);
      assert.match(stderr, /not locked/);
      assert.equal(repo.ran(), '');
      assert.equal(repo.body(), before);
    }
  });

  test('stops when packages cannot be installed', async () => {
    const repo = await builtRepo([BALANCE], { ...FEATURE, 'package-lock.json': '{ "made-up-missing": "1.0.0" }' });
    const before = repo.body();
    const { status, stderr } = await repo.run(CHECK);
    assert.equal(status, 1);
    assert.match(stderr, /Could not install the packages of the new work[^]*404: made-up-missing/);
    assert.equal(repo.ran(), 'npm ci\n', 'only the install ran');
    assert.equal(repo.body(), before);
  });
});
