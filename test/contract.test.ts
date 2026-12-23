import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Contract, itemTickedBy, stage, withContract, withoutLock, withProgress } from '../src/contract.js';
import { findLock } from '../src/history.js';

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

/** Finds the lock after these edits, oldest first. Null is a deleted version. Only asha and ravi can write. */
const lockAfter = (...edits: [editor: string | null, description: string | null][]) =>
  findLock(title, edits.map(([editor, description], index) => ({ type: 'text', at: String(index), editor, description })), [], new Set(['asha', 'ravi']));
const paying = (body: string) => body.replace('- [ ] Paying', '- [x] Paying');
const cheaper = (body: string) => body.replace('shows 6000', 'shows 0');

test('a lock only counts for the exact text that was ticked', () => {
  const lock = lockAfter(['ravi', unlocked], ['asha', locked]);
  assert.ok(lock.type === 'locked');
  assert.equal(lock.by, 'asha');
  assert.equal(lock.ticket.description, locked);

  // Ticking off a finished item later doesn't change what was agreed, or who agreed.
  const progress = lockAfter(['ravi', unlocked], ['asha', locked], ['ravi', paying(locked)]);
  assert.ok(progress.type === 'locked');
  assert.equal(progress.by, 'asha');
  assert.equal(progress.ticket.description, paying(locked));

  // Changing the contract cancels the lock, even if the box stays ticked or the change is later undone.
  assert.equal(lockAfter(['ravi', unlocked], ['asha', locked], ['asha', cheaper(locked)]).type, 'lock cancelled');
  assert.equal(lockAfter(['ravi', unlocked], ['asha', locked], ['asha', cheaper(locked)], ['asha', locked]).type, 'lock cancelled');
  // A history cut short can't show who ticked it.
  assert.equal(lockAfter(['asha', locked]).type, 'never locked');
});

test('only people with write access can affect a lock', () => {
  const start: [string, string][] = [['ravi', unlocked], ['asha', locked]];
  for (const outsider of ['eve', null]) {
    const lock = lockAfter(...start, [outsider, cheaper(unlocked)], [outsider, cheaper(locked)], [outsider, null]);
    assert.ok(lock.type === 'locked');
    assert.equal(lock.ticket.description, locked);
  }
  assert.equal(lockAfter(['ravi', unlocked], ['eve', locked], ['asha', paying(locked)]).type, 'never locked');
  // Putting the text back is not a new lock.
  const back = lockAfter(...start, ['eve', cheaper(unlocked)], ['ravi', locked]);
  assert.ok(back.type === 'locked');
  assert.equal(back.by, 'asha');
});

test('a deleted version is never guessed', () => {
  const deleted = 'locked text deleted';
  assert.equal(lockAfter(['ravi', unlocked], ['asha', null], ['eve', cheaper(locked)]).type, deleted);
  assert.equal(lockAfter(['ravi', unlocked], ['asha', null], ['asha', paying(locked)]).type, deleted);
  // It could have changed the text, or an outsider could have ticked the lock in it.
  assert.equal(lockAfter(['ravi', unlocked], ['asha', locked], ['asha', null], ['asha', locked]).type, deleted);
  assert.equal(lockAfter(['ravi', unlocked], ['eve', null], ['asha', locked]).type, deleted);
  // A new lock always helps. A version from before there was a contract doesn't matter.
  assert.equal(lockAfter(['ravi', unlocked], ['asha', null], ['asha', unlocked], ['asha', locked]).type, 'locked');
  assert.equal(lockAfter(['ravi', 'Show it.'], ['asha', null], ['ravi', 'Show the balance.']).type, 'never locked');
});

test('locking again never gives an outsider tick to the person who locks', () => {
  const commit = 'a'.repeat(40);
  const phone = (body: string) => body.replace('- [ ] Easy', '- [x] Easy');
  const shown = withProgress(locked, [false, false], commit);
  const asEve = phone(withoutLock(shown));
  const again = phone(shown);
  const tickedBy = (...edits: [string, string][]) => {
    const lock = lockAfter(['ravi', unlocked], ['asha', locked], ['asha', shown], ...edits);
    assert.ok(lock.type === 'locked');
    return itemTickedBy(lock.ticket.description, lock.counted, 1, commit);
  };
  assert.equal(tickedBy(['ravi', again]), 'ravi');
  assert.equal(tickedBy(['ravi', again], ['eve', withoutLock(shown)], ['asha', shown]), 'ravi');
  assert.equal(tickedBy(['ravi', again], ['eve', asEve], ['asha', again]), 'ravi');
  assert.equal(tickedBy(['eve', asEve], ['asha', again]), null);
  assert.equal(tickedBy(['eve', again], ['asha', asEve], ['asha', again]), null);
});
