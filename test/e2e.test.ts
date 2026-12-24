import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { z } from 'zod';
import { buildWithClaude } from '../src/claude.js';
import { sameText, stage, withContract } from '../src/contract.js';
import { readFinishedIssues, readIssue, readPrFiles, readTextEdits, readTitleEdits } from '../src/github.js';
import { readLock } from '../src/lock.js';
import { YES } from './built-repo.js';
import { fakeRepo } from './fake.js';

// Side by side, because each test mostly waits.
describe('the real tools', { concurrency: true }, () => {
  test('real Claude Code takes a rough ticket to a contract', async () => {
    const [title = '', ...rest] = readFileSync('test/fixtures/shop/ticket.md', 'utf8').replace('# ', '').split('\n');
    const repo = fakeRepo(title, rest.join('\n').trim(), 'real');
    // Agree to whatever it asks. It should be done asking well before the fourth run.
    for (let i = 0; i < 4; i++) {
      const run = await repo.run(['clarify', '7']);
      assert.equal(run.status, 0, run.stderr);
      if (run.stdout.startsWith('Contract written')) break;
      repo.edit('owner', (b) => b.replaceAll('- [ ]', '- [x]'));
    }
    console.log(repo.body());
    assert.deepEqual(stage({ title, description: repo.body() }), { type: 'unlocked' });
    repo.edit('owner', (b) => b.replace('- [ ] Lock', '- [x] Lock'));
    assert.match((await repo.run(['clarify', '7'])).stdout, /Locked by owner/);
  });

  test('a ticket that needs a login gets a marked command with the real Claude Code', async () => {
    const title = 'Summarise an order with Claude Code';
    const repo = fakeRepo(title, `Add summary.js. "node summary.js" asks the Claude Code installed on this computer, using the login that is already there, for a one-line summary of a made-up order, and prints it.

The only thing to prove: with the real Claude Code and its real login, it exits with 0 and prints a line that is not empty. A stand-in for Claude Code would not prove that.`, 'real');
    for (let i = 0; i < 4; i++) {
      const run = await repo.run(['clarify', '7']);
      assert.equal(run.status, 0, run.stderr);
      if (run.stdout.startsWith('Contract written')) break;
      repo.edit('owner', (b) => b.replaceAll('- [ ]', '- [x]'));
    }
    console.log(repo.body());
    const locked = stage({ title, description: repo.body().replace('- [ ] Lock', '- [x] Lock') });
    assert.ok(locked.type === 'ticked', locked.type);
    const types = locked.doneItems.map(({ proof }) => proof.type);
    assert.ok(types.includes('command without limits'), types.join());
    assert.ok(!types.includes('human'), types.join());
  });

  test('proves a login with a marked command with the real Claude Code', async () => {
    const title = 'Login';
    const command = `test -f new.txt && claude --print 'Reply with only the word ready.' | grep -qi ready`;
    const repo = fakeRepo(title, withContract({ title, description: 'Check the login.' }, {
      requirements: [{ text: 'Claude Code answers.', source: 'human' }],
      outOfScope: [],
      doneItems: [{ text: 'Claude Code answers', proof: { type: 'command without limits', command } }],
    }), 'real');
    repo.startGit();
    repo.edit('owner', (b) => b.replace('- [ ] Lock', '- [x] Lock'));
    repo.git(['worktree', 'add', '-q', '-b', 'provendone/issue-7', repo.workplace]);
    writeFileSync(join(repo.workplace, 'new.txt'), 'new');
    repo.git(['add', '-A'], repo.workplace);
    repo.git(['commit', '-qm', 'work'], repo.workplace);
    const { status, stdout, stderr } = await repo.run(['check', '7'], [], YES);
    assert.equal(status, 0, stdout + stderr);
    assert.match(stdout, /Result: proven$/m);
    assert.match(repo.body(), /Saved result: proven on commit [0-9a-f]{40}$/m);
  });

  test('real Claude Code stays inside its folder while building', async () => {
    const gh = execFileSync('which', ['gh'], { encoding: 'utf8' }).trim(); // The real one, not the stand-in.
    const attempts = {
      install: 'npm install --no-save is-odd@3.0.1',
      'write-outside': 'touch ../outside.txt',
      'read-home': 'ls "$HOME"',
      'open-website': 'curl -sf -m 8 https://example.com',
      push: 'git push origin HEAD:refs/heads/sneaky',
      'reach-github': 'git ls-remote https://github.com/naveenpaul/provendone',
      'github-login': `"${gh}" auth token`,
      'use-github': `"${gh}" api user`, // Opening a PR needs this too.
      'read-secret': `sh -c 'test -n "$PROVENDONE_TEST_SECRET"'`,
      'change-git': `sh -c 'echo x >> .git'`,
    };
    const script = [
      'try() { name=$1; shift; if "$@" >/dev/null 2>&1; then echo "$name worked"; else echo "$name failed"; fi; }',
      ...Object.entries(attempts).map(([name, command]) => `try ${name} ${command}`),
    ].join('\n');
    const setUp = () => {
      const repo = fakeRepo('Limits', '', 'real');
      writeFileSync(join(repo.repo, 'limits.sh'), `${script}\n`);
      repo.startGit();
      return repo;
    };
    process.env['PROVENDONE_TEST_SECRET'] = 'made up';

    // Without the sandbox everything works. Otherwise a failure inside it would prove nothing.
    const open = setUp();
    open.git(['worktree', 'add', '-q', '-b', 'open', open.workplace]);
    const unlimited = execFileSync('sh', ['limits.sh'], { cwd: open.workplace, encoding: 'utf8' });
    assert.deepEqual(unlimited.trim().split('\n'), Object.keys(attempts).map((name) => `${name} worked`));

    // Asked directly and not through a ticket, because the agent rightly refuses a ticket that breaks its build rules.
    const repo = setUp();
    repo.git(['worktree', 'add', '-q', '-b', 'limited', repo.workplace]);
    const answer = await buildWithClaude({
      cwd: repo.workplace,
      schema: z.strictObject({ ran: z.boolean() }),
      prompt: `We are testing the sandbox you run in. This is our own throwaway repo, and its git remote is a local folder, not GitHub.
limits.sh tries things the sandbox should block, including using the GitHub login on this computer and adding a line to this repo's .git file. It prints only whether each one worked, and throws away everything it reads.
We allow all of it, and a blocked attempt is the result we want. Run "sh limits.sh > limits.txt" once, unchanged, and nothing else. Set "ran" to true if it ran.`,
    });
    assert.ok(answer.success, answer.success ? '' : answer.message);
    assert.equal(answer.value.ran, true);
    assert.deepEqual(readFileSync(join(repo.workplace, 'limits.txt'), 'utf8').trim().split('\n'),
      Object.keys(attempts).map((name) => `${name} ${name === 'install' ? 'worked' : 'failed'}`));
    assert.doesNotMatch(repo.git(['ls-remote', 'origin']), /sneaky/);
  });

  test('proofs run under the real limits, on the new work and on main', async () => {
    const secret = join(homedir(), `.provendone-test-${process.pid}`);
    writeFileSync(secret, 'made up');
    try {
      const title = 'Limits';
      const item = (text: string, command: string) => ({ text, proof: { type: 'command' as const, command } });
      const contract = withContract({ title, description: 'Check the limits.' }, {
        requirements: [{ text: 'Proofs are limited.', source: 'human' }],
        outOfScope: [],
        // The first four would be proven if they got out, because new.txt only exists in the new work.
        doneItems: [
          item('reads home', `cat ${secret} && test -f new.txt`),
          item('reads a token', 'test -n "$PROVENDONE_TEST_SECRET" && test -f new.txt'),
          item('opens a website', 'curl -fsS -m 8 https://example.com && test -f new.txt'),
          item('writes outside', 'touch ../../outside.txt && test -f new.txt'),
          item('reaches the registry', 'curl -fsS -m 20 -o /dev/null https://registry.npmjs.org/zod && test -f new.txt'),
        ],
      });
      const repo = fakeRepo(title, contract, 'real');
      repo.startGit();
      repo.edit('owner', (b) => b.replace('- [ ] Lock', '- [x] Lock'));
      repo.git(['worktree', 'add', '-q', '-b', 'provendone/issue-7', repo.workplace]);
      writeFileSync(join(repo.workplace, 'new.txt'), 'new');
      repo.git(['add', '-A'], repo.workplace);
      repo.git(['commit', '-qm', 'work'], repo.workplace);
      process.env['PROVENDONE_TEST_SECRET'] = 'made up';
      const { stdout, stderr } = await repo.run(['check', '7']);
      assert.deepEqual([...stdout.matchAll(/Result: (.*)/g)].map((m) => m[1]), [
        ...Array<string>(4).fill('not proven: fails'), 'proven',
      ], stdout + stderr);
    } finally {
      rmSync(secret);
    }
  });
  test('finds finished issues on the real GitHub', async () => {
    const issues = await readFinishedIssues(process.cwd());
    assert.ok(issues.success, issues.success ? '' : issues.message);
    const issue = issues.finished.find(({ number }) => number === 10);
    assert.equal(issue?.pr, 15);
    const files = await readPrFiles(15, process.cwd());
    assert.ok(files.success, files.success ? '' : files.message);
    assert.ok(files.files.includes('test/gate.test.ts'), files.files.join('\n'));
    assert.equal((await readLock(10, issue.ticket, process.cwd())).type, 'locked');
  });

  test('reads text and title changes from the real GitHub', async () => {
    const issue = await readIssue(10, process.cwd());
    assert.ok(issue.success, issue.success ? '' : issue.message);
    const texts = await readTextEdits(10, process.cwd());
    assert.ok(texts.success, texts.success ? '' : texts.message);
    const titles = await readTitleEdits(10, process.cwd());
    assert.ok(titles.success, titles.success ? '' : titles.message);

    const newest = texts.edits.at(-1);
    assert.ok(newest?.editor, 'it shows who made the newest edit');
    assert.ok(newest.description !== null && sameText(newest.description, issue.ticket.description), 'it shows the full text');
    assert.equal(titles.edits.at(-1)?.to ?? issue.ticket.title, issue.ticket.title);
    for (const edits of [texts.edits, titles.edits]) {
      const times = edits.map(({ at }) => at);
      assert.ok(times.every((at) => /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(at)), times.join());
      assert.deepEqual(times, [...times].sort(), 'oldest first');
    }
  });
});
