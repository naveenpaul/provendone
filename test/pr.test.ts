import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { BALANCE, builtRepo, command, countedItem, NOT_RUN, PHONE, QUESTION, shown, tick, TITLE, untick, YES } from './built-repo.js';

const PR = ['pr', '7'];
const BRANCH = 'provendone/issue-7';
const EXISTS = command('There is a balance file', 'test -f balance.js');

type Repo = Awaited<ReturnType<typeof builtRepo>>;

/** Every branch and tag on GitHub, with its commit. */
const uploaded = (repo: Repo) => repo.git(['ls-remote', '--heads', '--tags', 'origin']);
const uploadedWork = (repo: Repo) => repo.git(['ls-remote', 'origin', `refs/heads/${BRANCH}`]).split('\t')[0];
const head = (repo: Repo) => repo.git(['rev-parse', 'HEAD'], repo.workplace);

/** Runs `pr`, which must fail, upload nothing and open nothing. */
async function stops(repo: Repo) {
  const before = uploaded(repo);
  const run = await repo.run(PR);
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.equal(uploaded(repo), before);
  assert.deepEqual(repo.prs(), []);
  return run;
}

describe('pr', { concurrency: 4 }, () => {
  test('opens a PR when everything is proven', async () => {
    const repo = await builtRepo([BALANCE]);
    // Anyone can open a PR from a fork whose branch has the same name.
    const fork = { url: 'https://github.example.test/shop/pull/1', isCrossRepository: true, head: BRANCH, base: 'main', title: 'Fork', body: '', draft: false };
    repo.setPrs([fork]);
    const { status, stdout, stderr } = await repo.run(PR);
    assert.equal(status, 0, stdout + stderr);
    assert.equal(uploadedWork(repo), head(repo));
    const [, opened, ...others] = repo.prs();
    assert.ok(opened);
    assert.deepEqual(others, []);
    assert.equal(opened.head, BRANCH);
    assert.equal(opened.base, 'main');
    assert.equal(opened.draft, false);
    assert.ok(stdout.includes(opened.url), stdout);
    assert.ok(!stdout.includes(fork.url), stdout);
  });

  test('describes the proof in the PR', async () => {
    const repo = await builtRepo([BALANCE, PHONE]);
    await repo.run(['check', '7']);
    repo.edit('owner', tick(PHONE.text));
    const { status, stdout, stderr } = await repo.run(PR);
    assert.equal(status, 0, stdout + stderr);
    const [opened] = repo.prs();
    assert.ok(opened);
    assert.equal(opened.title, TITLE);
    assert.match(opened.body, /^Closes #7$/m);
    assert.ok(BALANCE.proof.type === 'command' && PHONE.proof.type === 'human');
    assert.ok(opened.body.includes(`- ${BALANCE.text}\n  Proof: \`${BALANCE.proof.command}\`\n  Result: proven\n`), opened.body);
    assert.ok(opened.body.includes(`- ${PHONE.text}\n  Proof: a person checks: ${PHONE.proof.steps}\n  Result: ticked by owner\n`), opened.body);
  });

  test('lists an unproven item and opens nothing', async () => {
    const repo = await builtRepo([EXISTS, BALANCE], { 'balance.js': 'exports.balance = () => 0;\n' });
    const { stdout, stderr } = await stops(repo);
    assert.ok(stdout.includes(shown(BALANCE, 'not proven: fails')), stdout);
    assert.ok(!stdout.includes(EXISTS.text), stdout);
    assert.match(stderr, /no PR was opened/);
  });

  test('lists an item waiting for a person and opens nothing', async () => {
    const repo = await builtRepo([EXISTS, PHONE]);
    const waits = async () => {
      const { stdout } = await stops(repo);
      assert.ok(stdout.includes(shown(PHONE, 'waiting for a person')), stdout);
      assert.ok(!stdout.includes(EXISTS.text), stdout);
    };
    await waits(); // No tick.

    repo.edit('stranger', tick(PHONE.text));
    await waits();

    repo.edit('owner', untick(PHONE.text));
    repo.edit('owner', tick(PHONE.text));
    repo.newerCommit();
    await waits(); // A tick for an older commit.
  });

  test('does not trust an old tick', async () => {
    const repo = await builtRepo([EXISTS, BALANCE]);
    assert.equal((await repo.run(['check', '7'])).status, 0);
    writeFileSync(join(repo.workplace, 'balance.js'), 'exports.balance = () => 0;\n');
    repo.commit();
    assert.ok(repo.body().includes(`- [x] ${BALANCE.text}`), 'the old tick is still there');
    const { stdout } = await stops(repo);
    assert.ok(stdout.includes(shown(BALANCE, 'not proven: fails')), stdout);
    assert.ok(!stdout.includes(EXISTS.text), stdout);
  });

  test('stops when work is not committed or not locked', async () => {
    const changed = await builtRepo([BALANCE]);
    writeFileSync(join(changed.workplace, 'brand-new.js'), '// new\n');
    const notCommitted = await stops(changed);
    assert.match(notCommitted.stderr, /Commit these files first[^]*^ {2}brand-new\.js$/m);
    assert.doesNotMatch(notCommitted.stderr, /not locked/);

    const unlocked = await builtRepo([BALANCE]);
    unlocked.edit('owner', untick('Lock this feature'));
    const notLocked = await stops(unlocked);
    assert.match(notLocked.stderr, /not locked/);
    assert.doesNotMatch(notLocked.stderr, /Commit these files/);
  });

  test('updates the PR that is already open', async () => {
    const repo = await builtRepo([BALANCE]);
    assert.equal((await repo.run(PR)).status, 0);
    const first = repo.prs();
    assert.equal(first.length, 1);

    repo.newerCommit();
    assert.notEqual(uploadedWork(repo), head(repo));
    const { status, stdout, stderr } = await repo.run(PR);
    assert.equal(status, 0, stdout + stderr);
    assert.equal(uploadedWork(repo), head(repo));
    assert.deepEqual(repo.prs(), first);
    assert.ok(stdout.includes(first[0]?.url ?? 'no PR'), stdout);
  });

  test('uses saved marked results before opening a PR', async () => {
    const { item, runs } = countedItem('Uses a login');
    const repo = await builtRepo([EXISTS, item]);
    const { stdout: missing } = await stops(repo); // No saved pass, and nobody to say yes.
    assert.ok(missing.includes(shown(item, NOT_RUN)), missing);
    assert.ok(!missing.includes(EXISTS.text), missing);
    assert.equal(runs(), 0);

    assert.equal((await repo.run(['check', '7'], [], YES)).status, 0);
    assert.equal(runs(), 2);
    const { status, stdout, stderr } = await repo.run(PR, [], YES);
    assert.equal(status, 0, stdout + stderr);
    assert.ok(!stdout.includes(QUESTION), stdout);
    assert.equal(runs(), 2);
    assert.equal(repo.prs().length, 1);
    assert.equal(uploadedWork(repo), head(repo));
  });
});
