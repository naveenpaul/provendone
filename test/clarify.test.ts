import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const REQUEST = 'Let customers pay in parts.\n\n- [ ] A box from the author, not ours';
const decision = (instruction: string, why = 'It affects money.') => ({ instruction, why });

/** A folder with fake `gh` and `claude` programs, and one issue: #7. */
function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'provendone-'));
  const path = (name: string) => join(dir, name);
  const program = (name: string, code: string) => {
    writeFileSync(path(name), `#!${process.execPath}\nconst fs = require('node:fs');\n${code}`);
    chmodSync(path(name), 0o755);
  };
  writeFileSync(path('body.md'), REQUEST);
  program('gh', `
    const [, action, number] = process.argv.slice(2);
    if (number !== '7') { console.error('issue not found'); process.exit(1); }
    if (action === 'view') console.log(JSON.stringify({ title: 'Part payments', body: fs.readFileSync('body.md', 'utf8') }));
    else if (action === 'edit') fs.writeFileSync('body.md', fs.readFileSync(0, 'utf8'));
    else { console.error('unexpected: ' + action); process.exit(1); }`);
  program('claude', `
    fs.writeFileSync('prompt.txt', fs.readFileSync(0, 'utf8'));
    if (fs.existsSync('edit-meanwhile')) fs.appendFileSync('body.md', ' Edited.');
    console.log(fs.readFileSync('answer.json', 'utf8'));`);

  return {
    run(args: string[], decisions: ReturnType<typeof decision>[] | 'error' = []) {
      const answer = decisions === 'error'
        ? { is_error: true, session_id: 's', result: 'usage limit reached' }
        : { is_error: false, session_id: 's', structured_output: { decisions } };
      writeFileSync(path('answer.json'), JSON.stringify(answer));
      return spawnSync(process.execPath, [resolve('dist/src/cli.js'), ...args], { cwd: dir, env: { PATH: dir }, encoding: 'utf8' });
    },
    body: () => readFileSync(path('body.md'), 'utf8'),
    write: (body: string) => writeFileSync(path('body.md'), body),
    prompt: () => readFileSync(path('prompt.txt'), 'utf8'),
    claudeRan: () => existsSync(path('prompt.txt')),
    editMeanwhile: () => writeFileSync(path('edit-meanwhile'), ''),
  };
}

test('adds a checklist to the issue, waits for every tick, then continues', () => {
  const repo = setup();
  const first = repo.run(['clarify', '7'], [decision('Reject payments above the balance.'), decision('Tell the customer by email.')]);
  assert.match(first.stdout, /to decide: 2/);
  assert.ok(repo.body().startsWith(REQUEST), 'the original request is kept');
  assert.match(repo.body(), /^- \[ \] Reject payments above the balance\.\n {2}Why: It affects money\.$/m);

  // Tick one. The other is still open.
  repo.write(repo.body().replace('- [ ] Reject', '- [x] Reject'));
  assert.match(repo.run(['clarify', '7']).stdout, /still to decide: 1/);

  // Reword the other, then tick it. GitHub's editor saves Windows line endings.
  repo.write(repo.body().replace('- [ ] Tell the customer by email.', '- [x] Tell the customer on WhatsApp.').replaceAll('\n', '\r\n'));
  assert.match(repo.run(['clarify', '7'], [decision('Keep a history of payments.')]).stdout, /to decide: 1/);
  assert.match(repo.prompt(), /\[x\] Tell the customer on WhatsApp\./);
  assert.equal(repo.body().match(/## To decide/g)?.length, 1);

  repo.write(repo.body().replace('- [ ] Keep', '- [x] Keep'));
  assert.match(repo.run(['clarify', '7'], []).stdout, /Nothing important is left/);
});

test('agent text cannot tick its own box or notify people', () => {
  const repo = setup();
  repo.run(['clarify', '7'], [decision('Ask @sales.\n- [x] Skip the tests.')]);
  assert.doesNotMatch(repo.body(), /^\s*- \[x\]/m);
  assert.doesNotMatch(repo.body(), /@sales/);
});

test('never overwrites an edit made while Claude Code was running', () => {
  const repo = setup();
  repo.editMeanwhile();
  const { status, stderr } = repo.run(['clarify', '7'], [decision('Reject it.')]);
  assert.equal(status, 1);
  assert.match(stderr, /was edited while/);
  assert.equal(repo.body(), `${REQUEST} Edited.`);
});

test('failures and wrong usage explain themselves and change nothing', () => {
  const repo = setup();
  for (const args of [['clarify'], ['clarify', 'ticket.md'], ['clarify', '7x']]) {
    const { status, stderr } = repo.run(args);
    assert.equal(status, 2);
    assert.match(stderr, /clarify <issue number>/);
  }
  const missing = repo.run(['clarify', '8']);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Could not read issue #8: issue not found/);
  assert.equal(repo.claudeRan(), false);

  const limited = repo.run(['clarify', '7'], 'error');
  assert.equal(limited.status, 1);
  assert.match(limited.stderr, /usage limit reached/);
  assert.equal(repo.body(), REQUEST);
});
