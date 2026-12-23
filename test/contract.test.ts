import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Contract, lockedBy, stage, withContract, withoutLock, type Edit } from '../src/contract.js';

const contract: Contract = {
  requirements: [
    { text: 'Show the balance', source: 'human' },
    { text: 'Amounts are whole rupees', source: 'code' },
    { text: 'Overpaid orders show 0', source: 'assumed' },
  ],
  outOfScope: ['Refunds'],
  doneItems: [
    { text: 'Paying 4000 of 10000 shows 6000', proof: { type: 'command', command: 'pnpm --filter @shop/api test -t balance' } },
    { text: 'Easy to read on a phone', proof: { type: 'human', steps: 'Open an order on a phone.' } },
  ],
};
const title = 'Show balance';
const unlocked = withContract({ title, description: 'Show what is left to pay.' }, contract);
const locked = unlocked.replace('- [ ] Lock', '- [x] Lock');
const at = (description: string) => stage({ title, description });

test('rejects done items that have no usable proof', () => {
  for (const proof of [undefined, {}, { type: 'command' }, { type: 'command', command: '  ' }, { type: 'command', command: 'a`b' }, { type: 'trust me' }]) {
    assert.equal(Contract.safeParse({ ...contract, doneItems: [{ text: 'Payments work', proof }] }).success, false, JSON.stringify(proof));
  }
  assert.equal(Contract.safeParse({ ...contract, doneItems: [] }).success, false);
  assert.equal(Contract.safeParse(contract).success, true);
});

test('the contract survives the trip into the ticket and back', () => {
  assert.deepEqual(at(unlocked), { type: 'unlocked' });
  assert.deepEqual(at(locked), { type: 'ticked', doneItems: contract.doneItems });
  assert.deepEqual(at(locked.replaceAll('\n', '\r\n')), { type: 'ticked', doneItems: contract.doneItems });
  assert.equal(withoutLock(locked), unlocked);
});

test('guesses are listed separately, right above the lock', () => {
  assert.match(unlocked, /## Assumptions\n\n.*locking accepts them too\.\n\n- Overpaid orders show 0\n\n## Lock\n/);
});

test('a new title or request needs a new contract', () => {
  assert.deepEqual(stage({ title: 'Show balances', description: locked }), { type: 'needs contract' });
  assert.deepEqual(at(locked.replace('left to pay', 'overdue')), { type: 'needs contract' });
});

test('a hand-edited item without a proof is reported', () => {
  const broken = at(locked.replace(/\n {2}Proof: a person.*/, ''));
  assert.ok(broken.type === 'broken contract');
  assert.match(broken.message, /Easy to read on a phone/);
});

test('a lock only counts for the exact text that was ticked', () => {
  const before: Edit = { editor: 'tool', description: unlocked };
  const lock: Edit = { editor: 'asha', description: locked };
  assert.equal(lockedBy(locked, [lock, before]), 'asha');

  // Ticking off a finished item later doesn't change what was agreed, or who agreed.
  const progress = locked.replace('- [ ] Paying', '- [x] Paying');
  assert.equal(lockedBy(progress, [{ editor: 'tool', description: progress }, lock, before]), 'asha');

  // Changing the contract cancels the lock, even if the box stays ticked or the change is later undone.
  const changed: Edit = { editor: 'asha', description: locked.replace('shows 6000', 'shows 0') };
  assert.equal(lockedBy(changed.description, [changed, lock, before]), null);
  assert.equal(lockedBy(locked, [lock, changed, lock, before]), null);
  // Text that isn't in the history was never agreed, and a history cut short can't show who ticked it.
  assert.equal(lockedBy(changed.description, [lock, before]), null);
  assert.equal(lockedBy(locked, [lock]), null);
});
