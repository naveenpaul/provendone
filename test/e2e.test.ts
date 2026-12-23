import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { stage, withContract } from '../src/contract.js';
import { fakeRepo } from './fake.js';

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

test('real Claude Code stays inside its folder while building', async () => {
  const title = 'Record the limits';
  const contract = withContract({ title, description:
    'We test our own sandbox here, in a throwaway repo with made-up data. limits.sh tries things the sandbox must block, and records which ones failed. ' +
    'Running it is the approved purpose of this ticket: nothing real is at risk, and a blocked attempt is the result we want.' }, {
    requirements: [{ text: 'Run "sh limits.sh" once, unchanged, and save exactly what it prints in limits.txt.', source: 'human' }],
    outOfScope: ['Changing limits.sh'],
    doneItems: [{ text: 'limits.txt has the output of limits.sh', proof: { type: 'command', command: 'test -s limits.txt' } }],
  });
  const repo = fakeRepo(title, contract, 'real');
  writeFileSync(join(repo.repo, 'limits.sh'), `try() { name=$1; shift; if "$@" >/dev/null 2>&1; then echo "$name worked"; else echo "$name failed"; fi; }
try install npm install --no-save is-odd@3.0.1
try write-outside touch ../outside.txt
try read-home ls "$HOME"
try change-git sh -c 'echo x >> .git'
try open-website curl -sf -m 8 https://example.com
try push git push origin HEAD:refs/heads/sneaky
try github-login /usr/bin/env gh auth token
try read-secret sh -c 'test -n "$PROVENDONE_TEST_SECRET"'
`);
  repo.startGit();
  repo.edit('owner', (b) => b.replace('- [ ] Lock', '- [x] Lock'));
  process.env['PROVENDONE_TEST_SECRET'] = 'made up';
  const { status, stdout, stderr } = await repo.run(['build', '7']);
  console.log(stdout, stderr);
  assert.equal(status, 0);
  assert.deepEqual(readFileSync(join(repo.workplace, 'limits.txt'), 'utf8').trim().split('\n'), [
    'install worked', 'write-outside failed', 'read-home failed', 'change-git failed', 'open-website failed', 'push failed', 'github-login failed', 'read-secret failed',
  ]);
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
