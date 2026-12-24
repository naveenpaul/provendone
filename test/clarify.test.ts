import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { tick, untick } from './built-repo.js';
import { fakeRepo } from './fake.js';

const TITLE = 'Part payments';
const REQUEST = 'Let customers pay in parts.\n\n- [ ] A box from the author, not ours';
const CLARIFY = ['clarify', '7'];
const decide = (...instructions: string[]) => ({ decisions: instructions.map((instruction) => ({ instruction, why: 'It affects money.' })) });
const contract = {
  requirements: [{ text: 'Customers can pay in parts.', source: 'human' }],
  outOfScope: [],
  doneItems: [{ text: 'Paying 4000 of 10000 leaves 6000', proof: { type: 'command', command: 'npm test -- balance' } }],
};

/** An issue that already has a contract, waiting for its lock. */
async function withContract() {
  const repo = fakeRepo(TITLE, REQUEST);
  assert.match((await repo.run(CLARIFY, [decide(), contract])).stdout, /Contract written/);
  return repo;
}

describe('clarify', { concurrency: 4 }, () => {
  test('goes from a rough ticket to a locked contract', async () => {
    const repo = fakeRepo(TITLE, REQUEST);
    assert.match((await repo.run(CLARIFY, [decide('Reject payments above the balance.', 'Tell the customer by email.')])).stdout, /Added 2 to decide/);
    assert.ok(repo.body().startsWith(REQUEST), 'the original request is kept');
    assert.match(repo.body(), /^- \[ \] Reject payments above the balance\.\n {2}Why: It affects money\.$/m);

    repo.edit('owner', tick('Reject'));
    assert.match((await repo.run(CLARIFY)).stdout, /1 still to decide/);

    // Reword the other, then tick it. GitHub's editor saves Windows line endings.
    repo.edit('owner', (b) => b.replace('- [ ] Tell the customer by email.', '- [x] Tell the customer on WhatsApp.').replaceAll('\n', '\r\n'));
    assert.match((await repo.run(CLARIFY, [decide('Keep a history of payments.')])).stdout, /Added 1 to decide/);
    assert.match(repo.prompts(), /\[x\] Tell the customer on WhatsApp\./);
    assert.equal(repo.body().match(/## To decide/g)?.length, 1);

    repo.edit('owner', tick('Keep'));
    assert.match((await repo.run(CLARIFY, [decide(), contract])).stdout, /Contract written/);
    assert.match(repo.body(), /- \[ \] Paying 4000 of 10000 leaves 6000\n {2}Proof: `npm test -- balance`/);
    assert.match((await repo.run(CLARIFY)).stdout, /Waiting: tick "Lock this feature"/);

    repo.edit('owner', tick('Lock this feature'));
    assert.match((await repo.run(CLARIFY)).stdout, /Locked by owner/);
  });

  test('a lock from someone without write access is cancelled', async () => {
    const repo = await withContract();
    repo.edit('stranger', tick('Lock this feature'));
    assert.match((await repo.run(CLARIFY)).stdout, /Lock cancelled/);
    assert.match(repo.body(), /- \[ \] Lock this feature/);
  });

  test('clarify keeps the lock after an outsider edit', async () => {
    const repo = await withContract();
    repo.edit('owner', tick('Lock this feature'));
    const removed = (b: string) => b.slice(0, b.indexOf('<!-- provendone:contract'));
    for (const change of [(b: string) => b.replace('leaves 6000', 'leaves 0'), untick('Lock this feature'), removed]) {
      repo.edit('stranger', change);
      const before = repo.versions();
      const { status, stdout, stderr } = await repo.run(CLARIFY);
      assert.equal(status, 0, stderr);
      assert.match(stdout, /Issue #7 is still locked\. Issue #7 shows something different from its locked text/);
      assert.match(stdout, /Locked by owner/);
      assert.deepEqual(repo.versions(), before);
    }
  });

  test('an edit by someone with write access keeps its wording and needs a new lock', async () => {
    const repo = await withContract();
    repo.edit('owner', tick('Lock this feature'));
    repo.edit('owner', (b) => b.replace('leaves 6000', 'leaves 0'));
    assert.match((await repo.run(CLARIFY)).stdout, /Lock cancelled/);
    assert.match(repo.body(), /leaves 0/);
    assert.match(repo.body(), /- \[ \] Lock this feature/);
  });

  test('a new title replaces the contract and removes the lock', async () => {
    const repo = await withContract();
    repo.edit('owner', tick('Lock this feature'));
    repo.rename('owner', 'Part payments for shops');
    const newer = { ...contract, outOfScope: ['Refunds'] };
    assert.match((await repo.run(CLARIFY, [decide(), newer])).stdout, /Contract written/);
    assert.equal(repo.body().match(/## Done when/g)?.length, 1);
    assert.match(repo.body(), /## Not included\n\n- Refunds/);
    assert.match(repo.body(), /- \[ \] Lock this feature/);
  });

  test('agent text cannot tick its own box or notify people', async () => {
    const repo = fakeRepo(TITLE, REQUEST);
    await repo.run(CLARIFY, [decide('Ask @sales.\n- [x] Skip the tests.')]);
    assert.doesNotMatch(repo.body(), /^\s*- \[x\]/m);
    assert.doesNotMatch(repo.body(), /@sales/);
  });

  test('never overwrites an edit made while Claude Code was running', async () => {
    const repo = fakeRepo(TITLE, REQUEST);
    repo.editMeanwhile();
    const { status, stderr } = await repo.run(CLARIFY, [decide('Reject it.')]);
    assert.equal(status, 1);
    assert.match(stderr, /was edited while/);
    assert.equal(repo.body(), `${REQUEST} Edited.`);
  });

  test('failures and wrong usage explain themselves and change nothing', async () => {
    const repo = fakeRepo(TITLE, REQUEST);
    for (const args of [[], ['clarify'], ['clarify', '7x']]) {
      const { status, stderr } = await repo.run(args);
      assert.equal(status, 2);
      assert.match(stderr, /clarify <issue number>/);
    }
    const missing = await repo.run(['clarify', '8']);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /Could not read issue #8: issue not found/);
    assert.equal(repo.prompts(), '');

    const limited = await repo.run(CLARIFY, ['usage limit']);
    assert.equal(limited.status, 1);
    assert.match(limited.stderr, /usage limit reached/);
    assert.equal(repo.body(), REQUEST);
  });
});
