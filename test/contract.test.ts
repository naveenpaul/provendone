import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Contract, contractId } from '../src/contract.js';

const ticket = { title: 'Show balance', description: 'Show what is left to pay.' };
const contract: Contract = {
  requirements: [{ text: 'Show the balance', source: 'human' }],
  outOfScope: ['Refunds'],
  doneItems: [{ text: 'Paying 4000 of 10000 shows 6000', proof: { type: 'command', command: 'npm test' } }],
};

test('rejects done items that have no usable proof', () => {
  const withProof = (proof: unknown) => ({ ...contract, doneItems: [{ text: 'Payments work', proof }] });
  for (const proof of [undefined, {}, { type: 'command' }, { type: 'command', command: '  ' }, { type: 'trust me' }]) {
    assert.equal(Contract.safeParse(withProof(proof)).success, false, JSON.stringify(proof));
  }
  assert.equal(Contract.safeParse({ ...contract, doneItems: [] }).success, false);
  assert.equal(Contract.safeParse(contract).success, true);
});

test('contract ID changes when the ticket or any part of the contract changes', () => {
  const ids = [
    contractId(ticket, contract),
    contractId({ ...ticket, title: 'Show balances' }, contract),
    contractId({ ...ticket, description: 'Changed' }, contract),
    contractId(ticket, { ...contract, requirements: [{ text: 'Show the balance', source: 'assumed' }] }),
    contractId(ticket, { ...contract, outOfScope: [] }),
    contractId(ticket, { ...contract, doneItems: [{ text: 'Other', proof: { type: 'command', command: 'npm test' } }] }),
    contractId(ticket, { ...contract, doneItems: [{ text: 'Paying 4000 of 10000 shows 6000', proof: { type: 'command', command: 'echo ok' } }] }),
    contractId(ticket, { ...contract, doneItems: [{ text: 'Paying 4000 of 10000 shows 6000', proof: { type: 'human', steps: 'npm test' } }] }),
  ];
  assert.equal(new Set(ids).size, ids.length);
});

test('contract ID ignores key order', () => {
  const reordered: Contract = {
    doneItems: [{ proof: { command: 'npm test', type: 'command' }, text: 'Paying 4000 of 10000 shows 6000' }],
    outOfScope: ['Refunds'],
    requirements: [{ source: 'human', text: 'Show the balance' }],
  };
  assert.equal(contractId({ description: ticket.description, title: ticket.title }, reordered), contractId(ticket, contract));
});
