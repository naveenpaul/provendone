import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { stage } from '../src/contract.js';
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
