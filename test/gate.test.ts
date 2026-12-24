import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { BALANCE, BROKEN_PRICE, builtRepo, changeAndLock, CHEAPER, command, countedItem, DIFFERENT, FEATURE, finishedIssue, NOT_RUN, OLD_FEATURE, OLD_TESTS, PHONE, PRICE, repoWithOldWork, shown, tick, untick, YES } from './built-repo.js';
import type { Pull } from './fake.js';

const GATE = ['gate', '3'];
const LINKED: Pull = { issues: ['made-up/shop#7'], labels: [] };
const WAITING = shown(PHONE, 'waiting for a person');

type Repo = Awaited<ReturnType<typeof builtRepo>>;

/** Uploads the latest work as the latest commit of PR #3. Its labels stay as they are. */
function upload(repo: Repo) {
  repo.git(['push', '-q', '--force', 'origin', 'HEAD:refs/pull/3/head'], repo.workplace);
  repo.arrived(repo.git(['rev-parse', 'HEAD'], repo.workplace));
}

/** Uploads the latest work, and sets everything else about PR #3. */
function push(repo: Repo, pull: Pull = LINKED) {
  upload(repo);
  repo.setPull(pull);
}

const APPROVED = 'test changes approved';
const PRICE_TEST = 'test/price.test.js';
const OLD_TEST = OLD_TESTS[PRICE_TEST];
const CHANGED_TEST = OLD_TEST.replace('price(1), 100', 'price(1), price(1)');
const BROKEN = `Finished issue #5 no longer works:\n\n${shown(PRICE, 'not proven: fails')}`;

const ADD_AGAIN = 'It must be added after the latest commit, so if it is already there, remove it and add it again.';
const ALL_PROVEN = `All proven. Waiting for someone with write access to add the label 'test changes approved' on the PR page. ${ADD_AGAIN}`;
const RERUN = 'Open this check from the PR page and choose "Re-run jobs".';

/** The gate must block only because a person hasn't agreed to these changed tests yet. */
async function waitsForApproval(repo: Repo, ...tests: string[]) {
  await waitsFor(repo, ALL_PROVEN, ...tests);
}

async function waitsFor(repo: Repo, message: string, ...tests: string[]) {
  const { stdout, stderr } = await blocks(repo);
  for (const test of tests) assert.ok(stdout.includes(`  ${test}. Finished issue: #5\n`), stdout);
  assert.equal(stderr, `\n${message}\n`);
}

async function passes(repo: Repo) {
  const before = [repo.title(), ...repo.versions()];
  const run = await repo.run(GATE);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.deepEqual([repo.title(), ...repo.versions()], before, 'the issue is unchanged');
  return run;
}

async function blocks(repo: Repo) {
  const before = [repo.title(), ...repo.versions()];
  const run = await repo.run(GATE);
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.deepEqual([repo.title(), ...repo.versions()], before, 'the issue is unchanged');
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
    // The PR, the issue, its history, its titles, who can write, and the main branch.
    for (const call of ['pullRequest(', 'issue view', 'issue(number', 'RENAMED_TITLE_EVENT', 'collaborators/', 'repo view']) {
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
  test('blocks a PR that breaks a finished issue', async () => {
    const repo = await repoWithOldWork({ 'price.js': BROKEN_PRICE });
    push(repo);
    const { stdout, stderr } = await blocks(repo);
    assert.ok(stdout.includes(BROKEN), stdout);
    assert.ok(stdout.includes(shown(BALANCE, 'proven')), stdout);
    assert.match(stderr, /breaks finished work/);

    repo.change({ 'price.js': 'exports.price = (count) => 100 * count;\n' });
    upload(repo);
    await passes(repo);
  });

  test('only counts issues completed by a merged PR', async () => {
    const repo = await repoWithOldWork({ 'price.js': BROKEN_PRICE });
    push(repo);
    repo.changeOld(5, () => ({ state: 'OPEN', stateReason: null }));
    await passes(repo);
    repo.changeOld(5, () => ({ state: 'CLOSED', stateReason: 'NOT_PLANNED' }));
    await passes(repo);
    for (const closedBy of ['person', 'closed PR', 'commit without a PR'] as const) {
      repo.changeOld(5, () => ({ stateReason: 'COMPLETED', closedBy }));
      await passes(repo);
    }
    for (const closedBy of ['merged PR', 'commit of a merged PR'] as const) {
      repo.changeOld(5, () => ({ closedBy }));
      assert.ok((await blocks(repo)).stdout.includes(BROKEN), closedBy);
    }
  });

  test('changed old tests wait for approval', async () => {
    const skipped = OLD_TEST.replace(`test('one costs 100', () => {\n`, `test('one costs 100', (t) => {\n  t.skip();\n`);
    const inside = OLD_TEST.replace('  assert', '  return;\n  assert');
    assert.ok(new Set([OLD_TEST, CHANGED_TEST, skipped, inside]).size === 4);
    const repo = await repoWithOldWork();
    push(repo);
    await passes(repo);
    for (const text of [CHANGED_TEST, skipped, inside]) {
      repo.change({ [PRICE_TEST]: text });
      upload(repo);
      await waitsForApproval(repo, `${PRICE_TEST} was changed`);
    }
    repo.change({ [PRICE_TEST]: CHANGED_TEST, 'test/total.js': null });
    upload(repo);
    await waitsForApproval(repo, `${PRICE_TEST} was changed`, 'test/total.js was deleted');

    repo.label(APPROVED, 'stranger');
    await waitsForApproval(repo, `${PRICE_TEST} was changed`, 'test/total.js was deleted');
    repo.unlabel(APPROVED);
    repo.label(APPROVED, 'owner');
    const { stdout } = await passes(repo);
    assert.match(stdout, /owner added the label "test changes approved"/);
    assert.match(stdout, /test\/total\.js was deleted/);
  });

  test('only adding new tests needs no approval', async () => {
    const added = `${OLD_TEST}\ntest('two cost 200', () => {\n  assert.equal(price(2), 200);\n});\n`;
    const repo = await repoWithOldWork({ [PRICE_TEST]: added });
    push(repo);
    await passes(repo);
    repo.change({ [PRICE_TEST]: added.replace('price(1), 100', 'price(1), price(1)') });
    upload(repo);
    await waitsForApproval(repo, `${PRICE_TEST} was changed`);
  });

  test('a newer commit cancels the approval', async () => {
    const repo = await repoWithOldWork({ [PRICE_TEST]: CHANGED_TEST });
    push(repo);
    repo.label(APPROVED, 'owner');
    await passes(repo);

    process.env['GIT_COMMITTER_DATE'] = process.env['GIT_AUTHOR_DATE'] = '2001-01-01T00:00:00Z';
    repo.newerCommit();
    delete process.env['GIT_COMMITTER_DATE'];
    delete process.env['GIT_AUTHOR_DATE'];
    assert.match(repo.git(['log', '-1', '--format=%aI %cI'], repo.workplace), /^2001-01-01\S+ 2001-01-01/);
    upload(repo);
    await waitsForApproval(repo, `${PRICE_TEST} was changed`);

    repo.unlabel(APPROVED);
    await waitsForApproval(repo, `${PRICE_TEST} was changed`);
    repo.label(APPROVED, 'owner');
    await passes(repo);
  });

  test('a retired issue is neither run nor flagged', async () => {
    const repo = await repoWithOldWork({ 'price.js': BROKEN_PRICE, [PRICE_TEST]: CHANGED_TEST });
    push(repo);
    const isBlocked = async () => {
      const { stdout } = await blocks(repo);
      assert.ok(stdout.includes(BROKEN), stdout);
      assert.ok(stdout.includes(`${PRICE_TEST} was changed`), stdout);
    };
    await isBlocked();
    repo.changeOld(5, () => ({ labels: [{ name: 'retired', by: 'owner' }] }));
    const { stdout } = await passes(repo);
    assert.doesNotMatch(stdout, /#5|price/);
    repo.changeOld(5, () => ({ labels: [] }));
    await isBlocked();
    repo.changeOld(5, () => ({ labels: [{ name: 'retired', by: 'stranger' }] }));
    await isBlocked();
  });

  test('no contract needed still protects finished issues', async () => {
    const repo = await repoWithOldWork();
    push(repo, { issues: [], labels: [{ name: 'no contract needed', by: 'owner' }] });
    await passes(repo);
    repo.change({ 'price.js': BROKEN_PRICE });
    upload(repo);
    assert.ok((await blocks(repo)).stdout.includes(BROKEN));
    repo.change({ 'price.js': OLD_FEATURE['price.js'], [PRICE_TEST]: CHANGED_TEST });
    upload(repo);
    await waitsFor(repo, `Nothing failed. Waiting for a person:\n  1. Someone with write access must add the label 'test changes approved' on the PR page. ${ADD_AGAIN}`, `${PRICE_TEST} was changed`);
    repo.label(APPROVED, 'owner');
    await passes(repo);
  });

  test('a finished issue with a broken lock blocks every PR', async () => {
    const edited = (body: string) => body.replace('Two cost 200', 'Two cost something');
    const removed = (body: string) => body.slice(0, body.indexOf('<!-- provendone:contract'));
    for (const change of [edited, removed]) {
      const repo = await repoWithOldWork();
      const locked = repo.oldBody(5);
      repo.editOld(5, 'owner', change);
      for (const pull of [LINKED, { issues: [], labels: [{ name: 'no contract needed', by: 'owner' }] }]) {
        push(repo, pull);
        const { stderr } = await blocks(repo);
        assert.match(stderr, /finished issue #5 was edited after it was locked/);
        assert.equal(repo.ran(), '');
      }
      repo.changeOld(5, () => ({ labels: [{ name: 'retired', by: 'owner' }] }));
      await passes(repo);
      assert.ok(!repo.ran().includes('price.js'), repo.ran());

      repo.changeOld(5, () => ({ labels: [] }));
      repo.editOld(5, 'owner', () => untick('Lock this feature')(locked));
      assert.match((await blocks(repo)).stderr, /finished issue #5/);
      repo.editOld(5, 'stranger', tick('Lock this feature'));
      assert.match((await blocks(repo)).stderr, /finished issue #5/);
      repo.editOld(5, 'owner', untick('Lock this feature'));
      repo.editOld(5, 'owner', tick('Lock this feature'));
      await passes(repo);
      assert.ok(repo.ran().includes('price.js'), repo.ran());
    }

    // Nobody with write access ever locked this one, so there is nothing to protect.
    const never = await repoWithOldWork({ 'price.js': BROKEN_PRICE });
    push(never);
    never.changeOld(5, ({ edits }) => ({ edits: edits.slice(-1) }));
    await passes(never);
    never.editOld(5, 'stranger', tick('Lock this feature'));
    await passes(never);
  });

  test('gate uses the locked text after an outsider edit', async () => {
    const repo = await builtRepo([BALANCE]);
    repo.edit('stranger', CHEAPER);
    assert.match(repo.body(), /leaves 0[^]*=== 0/);
    push(repo);
    const { stdout } = await passes(repo);
    assert.ok(stdout.includes(DIFFERENT), stdout);
    assert.ok(stdout.includes(shown(BALANCE, 'proven')), stdout);

    repo.change({ 'balance.js': 'exports.balance = () => 0;\n' });
    upload(repo);
    const blocked = await blocks(repo);
    assert.ok(blocked.stdout.includes(shown(BALANCE, 'not proven: fails')), blocked.stdout);
  });

  test('an outsider edit to a finished issue blocks no PR', async () => {
    const removed = (body: string) => body.slice(0, body.indexOf('<!-- provendone:contract'));
    const free = (body: string) => body.replace('Two cost 200', 'Two cost 0').replace('=== 200', '=== 0');
    const repo = await repoWithOldWork();
    push(repo);
    for (const change of [free, untick('Lock this feature'), removed]) {
      repo.editOld(5, 'stranger', change);
      const { stdout } = await passes(repo);
      assert.match(stdout, /Issue #5 shows something different from its locked text/);
    }
    assert.ok(PRICE.proof.type === 'command');
    assert.equal(repo.ran().split(PRICE.proof.command).length - 1, 3, 'the locked proof ran each time');

    repo.change({ 'price.js': BROKEN_PRICE });
    upload(repo);
    assert.ok((await blocks(repo)).stdout.includes(BROKEN));
  });

  test('a trusted text change after an outsider edit cancels the lock', async () => {
    const repo = await builtRepo([BALANCE]);
    push(repo);
    repo.edit('stranger', CHEAPER);
    await passes(repo);
    const ran = repo.ran();
    repo.edit('owner', (body) => body.replace('Customers can pay in parts.', 'Customers can pay in two parts.'));
    assert.match((await blocks(repo)).stderr, /Issue #7 is not locked/);
    assert.equal(repo.ran(), ran, 'nothing ran');
  });

  test('locking again after an outsider edit locks the text shown', async () => {
    const repo = await builtRepo([BALANCE]);
    push(repo);
    repo.edit('stranger', (body) => untick('Lock this feature')(CHEAPER(body)));
    const { stdout } = await passes(repo);
    assert.ok(stdout.includes(DIFFERENT), stdout);
    assert.ok(stdout.includes(shown(BALANCE, 'proven')), stdout);

    repo.edit('owner', tick('Lock this feature'));
    const again = await blocks(repo);
    assert.ok(!again.stdout.includes(DIFFERENT), again.stdout);
    assert.match(again.stdout, /leaves 0\n.*=== 0 .*\n {2}Result: not proven: fails/);
    repo.change({ 'balance.js': 'exports.balance = () => 0;\n' });
    upload(repo);
    await passes(repo);
  });

  test('deleted locked text blocks the PR and says what to do', async () => {
    const own = await builtRepo([BALANCE]);
    push(own);
    const locked = own.body();
    own.edit('stranger', CHEAPER);
    own.deleteVersion(locked);
    const { stderr } = await blocks(own);
    assert.match(stderr, /locked text of issue #7 can't be read, because it was deleted[^]*Someone with write access must .*untick "Lock this feature" and tick it again\./);
    assert.equal(own.ran(), '');
    own.edit('owner', untick('Lock this feature'));
    assert.match((await blocks(own)).stderr, /not locked/);
    own.edit('owner', (body) => tick('Lock this feature')(body.replace('leaves 0', 'leaves 6000').replace('=== 0', '=== 6000')));
    await passes(own);

    const old = await repoWithOldWork();
    push(old);
    const oldLocked = old.oldBody(5);
    old.editOld(5, 'stranger', () => 'Nothing to see here.');
    old.deleteOldVersion(5, oldLocked);
    const blocked = await blocks(old);
    assert.match(blocked.stderr, /finished issue #5 can't be read, because it was deleted[^]*tick it again, or add the label "retired"/);
    assert.equal(old.ran(), '');
    old.changeOld(5, () => ({ labels: [{ name: 'retired', by: 'owner' }] }));
    await passes(old);
  });

  test('runs old proofs once and several at a time', async () => {
    const log = join(mkdtempSync(join(tmpdir(), 'provendone-log-')), 'log.txt');
    const names = ['a', 'b', 'c', 'd', 'e', 'f'];
    const repo = await builtRepo([BALANCE]);
    // Three proofs in each of two issues. Each notes when it starts and ends, where, and whether the new work is there.
    const proof = (name: string) =>
      command(`Proof ${name}`, `echo "start ${name} $(test -f balance.js && echo new || echo main) $PWD" >> '${log}'; sleep 1; echo "end ${name}" >> '${log}'`);
    finishedIssue(repo, 5, names.slice(0, 3).map(proof));
    finishedIssue(repo, 6, names.slice(3).map(proof));
    push(repo);
    await passes(repo);

    const events = readFileSync(log, 'utf8').trim().split('\n').map((line) => line.split(' '));
    const started = events.filter(([event]) => event === 'start');
    assert.deepEqual(started.map(([, name]) => name).sort(), names);
    assert.ok(started.every(([, , code]) => code === 'new'), 'never on main');
    const running = new Map<string, string>();
    let most = 0;
    for (const [event, name = '', , folder = ''] of events) {
      if (event === 'end') running.delete(name);
      else {
        assert.ok(![...running.values()].includes(folder), 'each has its own copy');
        running.set(name, folder);
      }
      most = Math.max(most, running.size);
    }
    assert.ok(most > 1 && most <= 4, `${most} at a time`);
    assert.equal(repo.git(['worktree', 'list']).split('\n').length, 2, 'the temporary copies are gone');
  });

  test('flags but never runs old marked commands', async () => {
    const { item, runs } = countedItem('Uses a login', 'false');
    const repo = await builtRepo([BALANCE], { ...FEATURE, [PRICE_TEST]: CHANGED_TEST }, OLD_FEATURE);
    finishedIssue(repo, 5, [item]);
    push(repo);
    await waitsForApproval(repo, `${PRICE_TEST} was changed`);
    repo.label(APPROVED, 'owner');
    await passes(repo);
    assert.equal((await repo.run(GATE, [], YES)).status, 0);
    assert.equal(runs(), 0);
  });

  test('blocks when finished issues cannot be read', async () => {
    const repo = await repoWithOldWork({ [PRICE_TEST]: CHANGED_TEST });
    push(repo);
    repo.label(APPROVED, 'owner');
    // The list, the history of #5, the files of its PR, and when the latest commit arrived.
    for (const call of ['issues(', 'number=5', 'pulls/105/files', '/activity']) {
      repo.breakGitHub(call);
      const { stderr } = await blocks(repo);
      assert.match(stderr, /HTTP 502: made-up outage/, call);
      assert.equal(repo.ran(), '');
    }
  });

  test('says all proven when only the label is missing', async () => {
    const repo = await builtRepo([BALANCE, PHONE], { ...FEATURE, [PRICE_TEST]: CHANGED_TEST }, OLD_FEATURE);
    finishedIssue(repo);
    await repo.run(['check', '7']);
    repo.edit('owner', tick(PHONE.text));
    push(repo);
    await waitsForApproval(repo, `${PRICE_TEST} was changed`);
    repo.label(APPROVED, 'owner');
    await passes(repo);
    upload(repo); // The label is now older than the latest upload.
    await waitsForApproval(repo, `${PRICE_TEST} was changed`);
  });

  test('says which item a person must tick', async () => {
    const repo = await builtRepo([BALANCE, PHONE]);
    await repo.run(['check', '7']);
    repo.newerCommit();
    push(repo);
    const { stderr } = await blocks(repo);
    assert.equal(stderr, `
Nothing failed. Waiting for a person:
  1. Someone with write access must check and tick "Easy to read on a phone" in issue #7. If the issue shows an older commit than ${repo.latest()}, or none, first run "provendone check 7" on your own computer.
  2. ${RERUN}
`);
  });

  test('says where to run a command that has no saved pass', async () => {
    const { item, runs } = countedItem('Uses a login');
    const repo = await builtRepo([BALANCE, item]);
    push(repo);
    const { stderr } = await blocks(repo);
    assert.equal(stderr, `
Nothing failed. Waiting for a person:
  1. Someone with write access must run "provendone check 7" in a terminal on their own computer and type yes, to save a pass for "Uses a login".
  2. ${RERUN}
`);
    assert.equal(runs(), 0);
  });

  test('lists every step a person must take', async () => {
    const { item } = countedItem('Uses a login');
    const repo = await builtRepo([BALANCE, PHONE, item], { ...FEATURE, [PRICE_TEST]: CHANGED_TEST }, OLD_FEATURE);
    finishedIssue(repo);
    push(repo);
    await waitsFor(repo, `Nothing failed. Waiting for a person:
  1. Someone with write access must run "provendone check 7" in a terminal on their own computer and type yes, to save a pass for "Uses a login".
  2. Someone with write access must check and tick "Easy to read on a phone" in issue #7.
  3. Someone with write access must add the label 'test changes approved' on the PR page. ${ADD_AGAIN}
  4. ${RERUN}`, `${PRICE_TEST} was changed`);
  });

  test('says something failed and names it', async () => {
    const saysFailed = async (repo: Repo, ...parts: string[]) => {
      push(repo);
      const { stderr } = await blocks(repo);
      assert.ok(stderr.startsWith('\nSomething failed:\n'), stderr);
      let from = 0;
      for (const part of parts) {
        const at = stderr.indexOf(part, from);
        assert.ok(at >= 0, `${part} is missing or too early: ${stderr}`);
        from = at + part.length;
      }
      assert.doesNotMatch(stderr, /All proven|Nothing failed/);
      return stderr;
    };
    const fails = `"${BALANCE.text}" in issue #7 is not proven: fails.`;
    const wrong = { 'balance.js': 'exports.balance = () => 0;\n' };
    const alone = await saysFailed(await builtRepo([BALANCE], wrong), fails);
    assert.doesNotMatch(alone, /a person must/);
    await saysFailed(await builtRepo([BALANCE, PHONE], wrong), fails, 'a person must do this:', `tick "${PHONE.text}" in issue #7.`, RERUN);
    await saysFailed(await builtRepo([BALANCE, command('Payments are fast', 'echo ok')]), '"Payments are fast" in issue #7 is not proven: passes without the change.');

    const broken = `breaks finished work: "${PRICE.text}" in finished issue #5.`;
    await saysFailed(await repoWithOldWork({ 'price.js': BROKEN_PRICE }), broken);
    await saysFailed(await repoWithOldWork({ 'price.js': BROKEN_PRICE, [PRICE_TEST]: CHANGED_TEST }), broken, 'a person must do this:', `add the label '${APPROVED}' on the PR page.`);
  });

  test('says something failed when the PR cannot be checked', async () => {
    const repo = await builtRepo([BALANCE]);
    push(repo, { issues: [], labels: [] });
    assert.match((await blocks(repo)).stderr, /^Something failed\.\nBlocked: a PR must link exactly one issue from this repo, .* This one links no issue\.\nIf it needs no contract, .*\n$/);
    push(repo);
    repo.edit('owner', untick('Lock this feature'));
    assert.equal((await blocks(repo)).stderr, 'Something failed.\nBlocked: Issue #7 is not locked. Run: provendone clarify 7\n');
    repo.breakGitHub('pullRequest(');
    assert.equal((await blocks(repo)).stderr, 'Something failed.\nBlocked: Could not read PR #3: HTTP 502: made-up outage\n');
  });

  test('does not say all proven without a contract', async () => {
    const repo = await repoWithOldWork({ [PRICE_TEST]: CHANGED_TEST });
    push(repo, { issues: [], labels: [{ name: 'no contract needed', by: 'owner' }] });
    const { stderr } = await blocks(repo);
    assert.equal(stderr, `
Nothing failed. Waiting for a person:
  1. Someone with write access must add the label 'test changes approved' on the PR page. ${ADD_AGAIN}
`);
  });
});
