import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, test } from 'node:test';
import { promisify } from 'node:util';
import { z } from 'zod';
import { askClaude } from '../src/claude.js';
import { Contract } from '../src/contract.js';

const shop = resolve('test/fixtures/shop');

// Side by side: each test waits on its own Claude Code run.
describe('real Claude Code', { concurrency: true }, () => {
  test('a made-up ticket becomes a valid contract', async () => {
    const { stdout } = await promisify(execFile)('node', [resolve('dist/src/cli.js'), 'draft', 'ticket.md'], { cwd: shop });
    const { id, ...contract } = z.looseObject({ id: z.string() }).parse(JSON.parse(stdout));
    assert.match(id, /^[0-9a-f]{16}$/);
    const { requirements } = Contract.parse(contract);
    // The ticket never says what happens on overpayment or to cancelled orders.
    assert.ok(requirements.some((r) => r.source === 'assumed'), 'expected at least one admitted assumption');
    console.log(stdout);
  });

  test('a conversation can be resumed', async () => {
    const Word = z.strictObject({ word: z.string() });
    const first = await askClaude({ prompt: 'Remember the word "mango". Answer with it.', schema: Word, cwd: shop });
    assert.ok(first.success, JSON.stringify(first));
    const second = await askClaude({ prompt: 'Which word did I ask you to remember?', schema: Word, cwd: shop, resume: first.sessionId });
    assert.ok(second.success, JSON.stringify(second));
    assert.equal(second.value.word.toLowerCase(), 'mango');
  });
});
