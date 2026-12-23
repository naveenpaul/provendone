import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { withContract, type DoneItem } from '../src/contract.js';
import { fakeRepo } from './fake.js';

export const TITLE = 'Part payments';
export const FEATURE = { 'balance.js': 'exports.balance = (total, paid) => total - paid;\n' };

export const command = (text: string, command: string): DoneItem => ({ text, proof: { type: 'command', command } });
/** How the CLI shows an item and its result. */
export const shown = ({ text, proof }: DoneItem, result: string) =>
  `${text}\n  ${proof.type === 'command' ? `Proof: ${proof.command}` : `A person checks: ${proof.steps}`}\n  Result: ${result}\n`;
export const tick = (text: string) => (body: string) => body.replace(`- [ ] ${text}`, `- [x] ${text}`);
export const untick = (text: string) => (body: string) => body.replace(`- [x] ${text}`, `- [ ] ${text}`);

export const BALANCE = command('Paying 4000 of 10000 leaves 6000', `node -e "process.exit(require('./balance.js').balance(10000, 4000) === 6000 ? 0 : 1)"`);
export const PHONE: DoneItem = { text: 'Easy to read on a phone', proof: { type: 'human', steps: 'Open an order on a phone.' } };

/** A repo whose contract is locked and built, with `files` committed as the new work. */
export async function builtRepo(doneItems: DoneItem[], files: Record<string, string> = FEATURE, onMain: Record<string, string> = {}) {
  const repo = fakeRepo(TITLE, withContract({ title: TITLE, description: 'Let customers pay in parts.' }, {
    requirements: [{ text: 'Customers can pay in parts.', source: 'human' }],
    outOfScope: [],
    doneItems,
  }));
  const write = (folder: string, all: Record<string, string>) => {
    for (const [name, text] of Object.entries(all)) {
      mkdirSync(dirname(join(folder, name)), { recursive: true });
      writeFileSync(join(folder, name), text);
    }
  };
  write(repo.repo, onMain);
  repo.startGit();
  repo.edit('owner', tick('Lock this feature'));
  const built = await repo.run(['build', '7'], [{ finished: true, summary: 'Added the balance.' }]);
  assert.equal(built.status, 0, built.stderr);
  const commit = () => {
    repo.git(['add', '-A'], repo.workplace);
    repo.git(['commit', '-qm', 'work'], repo.workplace);
  };
  write(repo.workplace, files);
  commit();
  const latest = () => repo.git(['rev-parse', 'HEAD'], repo.workplace).slice(0, 7);
  const newerCommit = () => {
    const old = latest();
    write(repo.workplace, { 'notes.txt': `After ${old}\n` });
    commit();
    assert.notEqual(latest(), old);
  };
  return { ...repo, commit, latest, newerCommit };
}
