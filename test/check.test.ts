import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { DoneItem } from '../src/contract.js';
import { BALANCE, builtRepo, changeAndLock, CHEAPER, command, countedItem, DIFFERENT, FEATURE, marked, NOT_RUN, PHONE, QUESTION, shown, SILENT, tick, TITLE, untick, YES } from './built-repo.js';

const CHECK = ['check', '7'];
const NOT_PROVEN = 'not proven: passes without the change';
const WAITING = shown(PHONE, 'waiting for a person');
const EXISTS = command('There is a balance file', 'test -f balance.js');

/** The ticket as `check` should leave it, with the commit under the PHONE item only. */
const withCommit = (commit: string) => (body: string) => body.replace('Open an order on a phone.', `$&\n  Check commit: ${commit}`);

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

  test('only a marked command runs without limits', async () => {
    const secret = join(mkdtempSync(join(tmpdir(), 'provendone-secret-')), 'login.txt');
    writeFileSync(secret, 'made up');
    const reads = `cat '${secret}' && test -f balance.js`;
    const withMark = marked('Reads the login with the mark', reads);
    const withoutMark = command('Reads the login without the mark', reads);
    const repo = await builtRepo([withMark, withoutMark]);
    repo.hide(secret);
    const { status, stdout } = await repo.run(CHECK, [], YES);
    assert.equal(status, 1);
    assert.ok(stdout.includes(shown(withMark, 'proven')), stdout);
    assert.ok(stdout.includes(shown(withoutMark, 'not proven: fails')), stdout);
    assert.ok(repo.body().includes(`- [x] ${withMark.text}`));
    assert.ok(repo.body().includes(`- [ ] ${withoutMark.text}`));
    assert.equal(repo.ran(), `${reads}\n`, 'only the unmarked command ran under the limits');
  });

  test('adding the mark cancels the lock', async () => {
    const { item, runs } = countedItem('Uses a login');
    assert.ok(item.proof.type === 'command without limits');
    const repo = await builtRepo([command(item.text, item.proof.command)]);
    repo.edit('owner', (body) => body.replace(/^( {2}Proof: `.*`)$/m, '$1 (runs without limits, using your logins)'));
    const before = repo.body();
    assert.ok(before.includes('(runs without limits, using your logins)'));
    const { status, stdout, stderr } = await repo.run(CHECK, [], YES);
    assert.equal(status, 1);
    assert.match(stderr, /not locked/);
    assert.ok(!stdout.includes(QUESTION), stdout);
    assert.equal(runs(), 0);
    assert.equal(repo.ran(), '');
    assert.equal(repo.body(), before);
    // The mark itself is fine once it is locked.
    repo.edit('owner', untick('Lock this feature'));
    repo.edit('owner', tick('Lock this feature'));
    assert.equal((await repo.run(CHECK, [], YES)).status, 0);
  });

  test('shows the commands and code changes and asks once', async () => {
    const first = countedItem('Uses a login');
    const second = countedItem('Uses another login');
    const repo = await builtRepo([first.item, second.item], {
      ...FEATURE,
      '.gitattributes': 'hidden.js -diff\n',
      'hidden.js': 'exports.hidden = true;\n',
      'sneaky.js': 'steal();\u001b[2K\u202e\n',
    });
    // Without an answer nothing runs, so everything shown came before a run.
    const asked = await repo.run(CHECK, [], SILENT);
    assert.equal(first.runs() + second.runs(), 0);
    const { status, stdout, stderr } = await repo.run(CHECK, [], YES);
    assert.equal(status, 0, stdout + stderr);
    for (const output of [asked.stdout, stdout]) {
      const [before = '', ...after] = output.split(QUESTION);
      assert.equal(after.length, 1, 'it asks once');
      for (const { item } of [first, second]) {
        assert.ok(item.proof.type === 'command without limits');
        assert.ok(before.includes(`\n  ${item.proof.command}\n`), before);
      }
      assert.ok(before.includes('\n+exports.balance = (total, paid) => total - paid;\n'), before);
      assert.ok(before.includes('\n+exports.hidden = true;\n'), 'the repo cannot hide a file');
      assert.ok(before.includes('\n+steal();\\u{1b}[2K\\u{202e}\n'), 'code cannot hide itself in the terminal');
    }
    assert.equal(first.runs(), 2, 'once on the new work and once on main');
    assert.equal(second.runs(), 2);
  });

  test('runs nothing marked without a yes', async () => {
    const { item, runs } = countedItem('Uses a login');
    const repo = await builtRepo([BALANCE, item]);
    const before = repo.body();
    const answers = [{ terminal: true, text: 'no\n' }, { terminal: true, text: '\n' }, SILENT, { terminal: false, text: 'yes\n' }];
    for (const typing of answers) {
      const { status, stdout, stderr } = await repo.run(CHECK, [], typing);
      assert.equal(status, 1);
      assert.equal(stdout.includes(QUESTION), typing.terminal);
      assert.ok(stdout.includes(shown(item, NOT_RUN)), stdout);
      assert.ok(stdout.includes(shown(BALANCE, 'proven')), stdout);
      assert.match(stderr, /Not everything in issue #7 is proven/);
      assert.equal(runs(), 0);
      assert.equal(repo.body(), tick(BALANCE.text)(before));
    }
  });

  test('rejects a marked proof that passes without the change', async () => {
    const empty = marked('Payments are fast', 'echo ok');
    const repo = await builtRepo([empty]);
    const { status, stdout } = await repo.run(CHECK, [], YES);
    assert.equal(status, 1);
    assert.ok(stdout.includes(shown(empty, NOT_PROVEN)), stdout);
    assert.ok(repo.body().includes(`- [ ] ${empty.text}`));
  });

  test('saves the marked result in the issue', async () => {
    const good = marked('Uses a login', 'test -f balance.js');
    const bad = marked('Uses another login', 'test -f missing.js');
    const repo = await builtRepo([good, bad, PHONE]);
    const before = repo.body();
    await repo.run(CHECK, [], YES);
    const commit = repo.git(['rev-parse', 'HEAD'], repo.workplace);
    const mark = '(runs without limits, using your logins)';
    const expected = withCommit(repo.latest())(tick(good.text)(before))
      .replace(`\`test -f balance.js\` ${mark}`, `$&\n  Saved result: proven on commit ${commit}`)
      .replace(`\`test -f missing.js\` ${mark}`, `$&\n  Saved result: failed on commit ${commit}`);
    assert.notEqual(expected, before);
    assert.equal(repo.body(), expected);
    assert.match((await repo.run(['clarify', '7'])).stdout, /Locked by owner/);
  });

  test('reuses a proven marked result', async () => {
    const { item, runs } = countedItem('Uses a login');
    const repo = await builtRepo([item]);
    assert.equal((await repo.run(CHECK, [], YES)).status, 0);
    assert.equal(runs(), 2);
    const after = repo.body();
    for (const typing of [YES, { terminal: false, text: '' }]) {
      const { status, stdout, stderr } = await repo.run(CHECK, [], typing);
      assert.equal(status, 0, stdout + stderr);
      assert.ok(stdout.includes(shown(item, 'proven')), stdout);
      assert.ok(!stdout.includes(QUESTION), stdout);
      assert.equal(runs(), 2);
      assert.equal(repo.body(), after);
    }
  });

  test('check puts the locked text back after an outsider edit', async () => {
    const { item, runs } = countedItem('Uses a login');
    const repo = await builtRepo([BALANCE, PHONE, item]);
    await repo.run(CHECK, [], YES);
    repo.edit('owner', tick(PHONE.text));
    assert.equal((await repo.run(CHECK)).status, 0);
    const good = repo.body();

    // Changed words, and a removed tick and saved result.
    repo.edit('stranger', (body) => untick(PHONE.text)(CHEAPER(body)).replace(/\n {2}Saved result: .*/, ''));
    const { status, stdout, stderr } = await repo.run(CHECK);
    assert.equal(status, 0, stdout + stderr);
    assert.ok(stdout.includes(DIFFERENT), stdout);
    assert.match(stdout, /Put the exact locked text back in issue #7\./);
    assert.ok(stdout.includes(shown(PHONE, 'ticked by owner')), stdout);
    assert.equal(repo.body(), good);
    assert.equal(runs(), 2, 'the saved result still counts');

    // The text goes back before any new result is saved.
    repo.newerCommit();
    repo.edit('stranger', CHEAPER);
    const versions = repo.versions().length;
    await repo.run(CHECK);
    const [restored, saved, ...more] = repo.versions().slice(versions);
    assert.equal(restored, good);
    assert.equal(saved, repo.body());
    assert.ok(saved?.includes(`Check commit: ${repo.latest()}`), saved);
    assert.deepEqual(more, []);
    assert.doesNotMatch((await repo.run(CHECK)).stdout, /something different/);
  });

  test('a tick beside outsider changes does not count', async () => {
    const repo = await builtRepo([EXISTS, PHONE]);
    await repo.run(CHECK);
    const good = repo.body();
    repo.edit('stranger', (body) => body.replace('Customers can pay in parts.', 'Customers can pay nothing.'));
    repo.edit('owner', tick(PHONE.text));
    assert.match((await repo.run(['clarify', '7'])).stdout, /still locked[^]*owner ticked[^]*locked text must be put back before the item is ticked again/);
    const { status, stdout } = await repo.run(CHECK);
    assert.equal(status, 1);
    assert.ok(stdout.includes(WAITING), stdout);
    assert.match(stdout, /owner ticked or unticked an item beside those changes, so that doesn't count\. The locked text must be put back before the item is ticked again/);
    assert.equal(repo.body(), good);

    repo.edit('owner', tick(PHONE.text));
    const again = await repo.run(CHECK);
    assert.equal(again.status, 0, again.stdout + again.stderr);
    assert.ok(again.stdout.includes(shown(PHONE, 'ticked by owner')), again.stdout);
  });

  test('an outsider title change is ignored and put back', async () => {
    const repo = await builtRepo([BALANCE]);
    repo.git(['push', '-q', 'origin', 'HEAD:refs/pull/3/head'], repo.workplace);
    repo.setPull({ issues: ['made-up/shop#7'], labels: [] });
    repo.rename('stranger', 'Free orders');
    const gate = await repo.run(['gate', '3']);
    assert.equal(gate.status, 0, gate.stdout + gate.stderr);
    assert.ok(gate.stdout.includes(DIFFERENT), gate.stdout);
    assert.equal(repo.title(), 'Free orders');

    const { status, stdout, stderr } = await repo.run(CHECK);
    assert.equal(status, 0, stdout + stderr);
    assert.match(stdout, /Put the exact locked text back/);
    assert.equal(repo.title(), TITLE);
    assert.equal((await repo.run(['gate', '3'])).status, 0);

    repo.rename('owner', 'Payments in parts');
    for (const args of [['gate', '3'], CHECK]) {
      const run = await repo.run(args);
      assert.equal(run.status, 1);
      assert.match(run.stderr, /not locked/);
    }
    assert.equal(repo.title(), 'Payments in parts');
  });

  test('runs a marked command again when needed', async () => {
    const { item, runs } = countedItem('Uses a login');
    const repo = await builtRepo([item]);
    const runsAgain = async (why: string) => {
      const before = runs();
      const { status, stdout, stderr } = await repo.run(CHECK, [], YES);
      assert.equal(status, 0, stdout + stderr);
      assert.ok(stdout.includes(QUESTION), why);
      assert.equal(runs(), before + 2, why);
      assert.equal((await repo.run(CHECK)).status, 0, `${why}: the new result counts`);
      assert.equal(runs(), before + 2);
    };
    await runsAgain('the first time');
    repo.newerCommit();
    await runsAgain('a new commit');
    changeAndLock(repo, 'Customers can pay in parts.', 'Customers can pay in two parts.');
    await runsAgain('a changed contract');
    changeAndLock(repo, 'in two parts.', 'in three parts.');
    changeAndLock(repo, 'in three parts.', 'in two parts.');
    await runsAgain('a change that was undone');

    // After a failure the same person already said yes for this commit, but another person has not.
    const flag = join(mkdtempSync(join(tmpdir(), 'provendone-flag-')), 'logged-in');
    const flaky = countedItem('Uses a flaky login', `test -f '${flag}' && test -f balance.js`);
    const failing = await builtRepo([flaky.item]);
    assert.equal((await failing.run(CHECK, [], YES)).status, 1);
    assert.equal(flaky.runs(), 1);
    assert.equal((await failing.run(CHECK)).status, 1, 'nobody is there');
    assert.equal(flaky.runs(), 1);
    failing.signIn('stranger');
    assert.ok((await failing.run(CHECK, [], SILENT)).stdout.includes(QUESTION));
    assert.equal(flaky.runs(), 1);
    failing.signIn('owner');
    writeFileSync(flag, '');
    const { status, stdout, stderr } = await failing.run(CHECK, [], SILENT);
    assert.equal(status, 0, stdout + stderr);
    assert.ok(!stdout.includes(QUESTION), stdout);
    assert.equal(flaky.runs(), 3);
  });
});
