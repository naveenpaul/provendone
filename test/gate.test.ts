import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { BALANCE, builtRepo, changeAndLock, command, countedItem, NOT_RUN, PHONE, shown, tick, untick, YES } from './built-repo.js';
import type { Pull } from './fake.js';

const GATE = ['gate', '3'];
const LINKED: Pull = { issues: ['made-up/shop#7'], labels: [] };
const WAITING = shown(PHONE, 'waiting for a person');

type Repo = Awaited<ReturnType<typeof builtRepo>>;

/** Uploads the latest work as the latest commit of PR #3. */
function push(repo: Repo, pull: Pull = LINKED) {
  repo.git(['push', '-q', '--force', 'origin', 'HEAD:refs/pull/3/head'], repo.workplace);
  repo.setPull(pull);
}

async function passes(repo: Repo) {
  const before = repo.body();
  const run = await repo.run(GATE);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.equal(repo.body(), before, 'the issue is unchanged');
  return run;
}

async function blocks(repo: Repo) {
  const before = repo.body();
  const run = await repo.run(GATE);
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.equal(repo.body(), before, 'the issue is unchanged');
  return run;
}

describe('gate', { concurrency: 4 }, () => {
  test('passes a PR that meets its contract', async () => {
    const repo = await builtRepo([BALANCE, PHONE]);
    await repo.run(['check', '7']);
    repo.edit('owner', tick(PHONE.text));
    push(repo);
    // GitHub's machine has no build folder.
    repo.git(['worktree', 'remove', '--force', repo.workplace]);
    repo.git(['branch', '-D', 'provendone/issue-7']);
    const { stdout } = await passes(repo);
    assert.ok(stdout.includes(shown(BALANCE, 'proven')), stdout);
    assert.ok(stdout.includes(shown(PHONE, 'ticked by owner')), stdout);
  });

  test('blocks a PR without exactly one linked issue', async () => {
    const repo = await builtRepo([BALANCE]);
    for (const issues of [[], ['made-up/shop#7', 'made-up/shop#8'], ['made-up/other#7']]) {
      push(repo, { issues, labels: [] });
      const { stderr } = await blocks(repo);
      assert.match(stderr, /must link exactly one issue/);
      assert.equal(repo.ran(), '');
    }
  });

  test('blocks a PR without a valid lock', async () => {
    const never = await builtRepo([BALANCE]);
    never.edit('owner', untick('Lock this feature'));
    const edited = await builtRepo([BALANCE]);
    edited.edit('owner', (body) => body.replace('leaves 6000', 'leaves 0'));
    const stranger = await builtRepo([BALANCE]);
    stranger.edit('owner', untick('Lock this feature'));
    stranger.edit('stranger', tick('Lock this feature'));
    for (const repo of [never, edited, stranger]) {
      push(repo);
      const { stderr } = await blocks(repo);
      assert.match(stderr, /not locked/);
      assert.equal(repo.ran(), '');
    }
  });

  test('accepts the label from someone with write access', async () => {
    const repo = await builtRepo([BALANCE]);
    push(repo, { issues: [], labels: [{ name: 'no contract needed', by: 'owner' }] });
    const { stdout } = await passes(repo);
    assert.match(stdout, /owner added the label "no contract needed"/);
  });

  test('ignores the label from someone without write access', async () => {
    const repo = await builtRepo([BALANCE]);
    push(repo, { issues: [], labels: [{ name: 'bug', by: 'owner' }, { name: 'no contract needed', by: 'stranger' }] });
    const { stderr } = await blocks(repo);
    assert.match(stderr, /must link exactly one issue/);
  });

  test('blocks a PR when a proof fails on its latest commit', async () => {
    const repo = await builtRepo([BALANCE]);
    assert.equal((await repo.run(['check', '7'])).status, 0);
    push(repo);
    await passes(repo);

    writeFileSync(join(repo.workplace, 'balance.js'), 'exports.balance = () => 0;\n');
    repo.commit();
    push(repo);
    assert.ok(repo.body().includes(`- [x] ${BALANCE.text}`), 'the item is still ticked');
    const { stdout } = await blocks(repo);
    assert.ok(stdout.includes(shown(BALANCE, 'not proven: fails')), stdout);
  });

  test('blocks a proof that passes without the change', async () => {
    const empty = command('Payments are fast', 'echo ok');
    const repo = await builtRepo([BALANCE, empty]);
    push(repo);
    const { stdout } = await blocks(repo);
    assert.ok(stdout.includes(shown(BALANCE, 'proven')), stdout);
    assert.ok(stdout.includes(shown(empty, 'not proven: passes without the change')), stdout);
  });

  test('blocks a PR when a person has not checked the latest commit', async () => {
    const repo = await builtRepo([BALANCE, PHONE]);
    const waits = async () => {
      push(repo);
      const { stdout } = await blocks(repo);
      assert.ok(stdout.includes(WAITING), stdout);
    };
    await repo.run(['check', '7']);
    await waits(); // No tick.

    repo.edit('stranger', tick(PHONE.text));
    await waits();

    repo.edit('owner', untick(PHONE.text));
    repo.edit('owner', tick(PHONE.text));
    push(repo);
    await passes(repo);
    repo.newerCommit();
    await waits(); // A tick for an older commit.
  });

  test('fails when GitHub cannot be read', async () => {
    const repo = await builtRepo([BALANCE]);
    push(repo);
    // The PR, the issue, its history, who can write, and the main branch.
    for (const call of ['pullRequest(', 'issue view', 'issue(number', 'collaborators/', 'repo view']) {
      repo.breakGitHub(call);
      const { stderr } = await blocks(repo);
      assert.match(stderr, /HTTP 502: made-up outage/, call);
      assert.equal(repo.ran(), '');
    }
  });

  test('accepts a saved pass without running the marked command', async () => {
    const { item, runs } = countedItem('Uses a login');
    const repo = await builtRepo([BALANCE, item]);
    assert.equal((await repo.run(['check', '7'], [], YES)).status, 0);
    assert.equal(runs(), 2);
    push(repo);
    const { stdout } = await passes(repo);
    assert.ok(stdout.includes(shown(item, 'proven')), stdout);
    assert.equal(runs(), 2);
  });

  test('blocks when no saved pass counts', async () => {
    const rejects = async (repo: Repo, { item, runs }: ReturnType<typeof countedItem>, why: string) => {
      push(repo);
      const before = runs();
      const run = await repo.run(GATE, [], YES); // Even with someone there, it never asks or runs it.
      assert.equal(run.status, 1, why);
      assert.ok(run.stdout.includes(`${item.text}\n`) && run.stdout.includes(NOT_RUN), `${why}: ${run.stdout}`);
      assert.equal(runs(), before, why);
    };
    const check = (repo: Repo) => repo.run(['check', '7'], [], YES);

    const good = countedItem('Uses a login');
    const repo = await builtRepo([good.item]);
    await rejects(repo, good, 'missing');
    repo.signIn('stranger');
    assert.equal((await check(repo)).status, 0);
    assert.match(repo.body(), /Saved result: proven/);
    await rejects(repo, good, 'saved without write access');
    repo.signIn('owner');
    assert.equal((await check(repo)).status, 0);
    push(repo);
    await passes(repo);
    repo.newerCommit();
    await rejects(repo, good, 'an older commit');
    assert.equal((await check(repo)).status, 0);
    changeAndLock(repo, '; test -f balance.js`', '; test -s balance.js`');
    assert.match(repo.body(), /test -s balance\.js/);
    assert.ok(repo.body().includes(`Saved result: proven on commit ${repo.git(['rev-parse', 'HEAD'], repo.workplace)}`));
    await rejects(repo, good, 'another command');

    const bad = countedItem('Uses a login', 'test -f missing.js');
    const failing = await builtRepo([bad.item]);
    assert.equal((await check(failing)).status, 1);
    assert.match(failing.body(), /Saved result: failed/);
    await rejects(failing, bad, 'a failure');
  });
});
