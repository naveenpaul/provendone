import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { withContract } from '../src/contract.js';
import { fakeRepo, type Work } from './fake.js';

const TITLE = 'Part payments';
const BUILD = ['build', '7'];
const contract = withContract({ title: TITLE, description: 'Let customers pay in parts.' }, {
  requirements: [{ text: 'Customers can pay in parts.', source: 'human' }],
  outOfScope: [],
  doneItems: [{ text: 'Paying 4000 of 10000 leaves 6000', proof: { type: 'command', command: 'npm test -- balance' } }],
});
const lock = (body: string) => body.replace('- [ ] Lock', '- [x] Lock');
const work: Work = { files: { 'balance.js': 'export const balance = 1;\n' }, answer: { finished: true, summary: 'Added the balance.' } };

function unlockedRepo() {
  const repo = fakeRepo(TITLE, contract);
  repo.startGit();
  return repo;
}
function lockedRepo() {
  const repo = unlockedRepo();
  repo.edit('owner', lock);
  return repo;
}

describe('build', { concurrency: 4 }, () => {
  test('builds a locked contract in a separate worktree', async () => {
    const repo = lockedRepo();
    const { status, stdout, stderr } = await repo.run(BUILD, [work]);
    assert.equal(status, 0, stderr);
    assert.match(stdout, /Added the balance\./);
    assert.match(stdout, /Not proven yet/);
    assert.ok(stdout.includes(repo.workplace));
    assert.equal(repo.git(['branch', '--show-current'], repo.workplace), 'provendone/issue-7');
    assert.ok(existsSync(join(repo.workplace, 'balance.js')));
    assert.ok(!existsSync(join(repo.repo, 'balance.js')));
    assert.match(repo.prompts(), /Paying 4000 of 10000 leaves 6000/);
  });

  test('refuses to build without a valid lock', async () => {
    const changed = lockedRepo();
    changed.edit('owner', (b) => b.replace('leaves 6000', 'leaves 0'));
    const stranger = unlockedRepo();
    stranger.edit('stranger', lock);
    for (const repo of [unlockedRepo(), changed, stranger]) {
      const before = repo.body();
      const { status, stderr } = await repo.run(BUILD, [work]);
      assert.equal(status, 1);
      assert.match(stderr, /not locked\. Run: provendone clarify 7/);
      assert.equal(repo.prompts(), '');
      assert.equal(existsSync(repo.workplace), false);
      assert.equal(repo.git(['branch', '--list', 'provendone/*']), '');
      assert.equal(repo.body(), before);
    }
  });

  test('builds the locked text after an outsider edit', async () => {
    const repo = lockedRepo();
    repo.edit('stranger', (b) => b.replace('leaves 6000', 'leaves 0'));
    repo.rename('stranger', 'Free orders');
    const before = repo.versions();
    const { status, stdout, stderr } = await repo.run(BUILD, [work]);
    assert.equal(status, 0, stderr);
    assert.match(stdout, /Issue #7 shows something different from its locked text/);
    assert.ok(repo.prompts().includes(JSON.stringify({ title: TITLE, description: lock(contract) })), repo.prompts());
    assert.doesNotMatch(repo.prompts(), /leaves 0|Free orders/);
    assert.deepEqual(repo.versions(), before);
    assert.equal(repo.title(), 'Free orders');
  });

  test('starts from the latest default branch on GitHub', async () => {
    const repo = lockedRepo();
    // Someone else pushed a commit. Here there is an unpushed commit and an unsaved file.
    writeFileSync(join(repo.repo, 'newer.txt'), 'from GitHub');
    repo.git(['add', 'newer.txt']);
    repo.git(['commit', '-qm', 'newer']);
    repo.git(['push', '-q', 'origin', 'main']);
    repo.git(['reset', '-q', '--hard', 'HEAD~1']);
    writeFileSync(join(repo.repo, 'unpushed.txt'), 'mine');
    repo.git(['add', 'unpushed.txt']);
    repo.git(['commit', '-qm', 'unpushed']);
    writeFileSync(join(repo.repo, 'unsaved.txt'), 'mine');

    assert.equal((await repo.run(BUILD, [work])).status, 0);
    const has = (folder: string) => ['newer.txt', 'unpushed.txt', 'unsaved.txt'].map((f) => existsSync(join(folder, f)));
    assert.deepEqual(has(repo.workplace), [true, false, false]);
    assert.deepEqual(has(repo.repo), [false, true, true]);
  });

  test('never overwrites an earlier build', async () => {
    const repo = lockedRepo();
    await repo.run(BUILD, [work]);
    writeFileSync(join(repo.workplace, 'balance.js'), 'my own edits');
    const again = await repo.run(BUILD, [work]);
    assert.equal(again.status, 1);
    assert.ok(again.stderr.includes(repo.workplace));
    assert.match(again.stderr, /git worktree remove --force .*\n +git branch -D provendone\/issue-7/);
    assert.equal(readFileSync(join(repo.workplace, 'balance.js'), 'utf8'), 'my own edits');

    const onlyBranch = lockedRepo();
    onlyBranch.git(['branch', 'provendone/issue-7']);
    assert.match((await onlyBranch.run(BUILD, [work])).stderr, /already has work/);
    assert.equal(existsSync(onlyBranch.workplace), false);
  });

  test('keeps the worktree when a build fails', async () => {
    const repo = lockedRepo();
    const { status, stderr } = await repo.run(BUILD, [{ ...work, answer: { finished: false, summary: 'The contract contradicts itself.' } }]);
    assert.equal(status, 1);
    assert.match(stderr, /The contract contradicts itself\./);
    assert.ok(stderr.includes(repo.workplace));
    assert.ok(existsSync(join(repo.workplace, 'balance.js')));
  });

  test('stops when the limits cannot be enforced', async () => {
    const repo = lockedRepo();
    repo.setVersion('2.1.356 (Claude Code)');
    const { status, stderr } = await repo.run(BUILD, [work]);
    assert.equal(status, 1);
    assert.match(stderr, /2\.1\.357 or newer is needed to limit what the agent can do/);
    assert.equal(repo.prompts(), '', 'the agent never starts');
  });
});
