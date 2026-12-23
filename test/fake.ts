import { spawn } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

type State = { title: string; edits: { editor: string; body: string }[] }; // Newest first, like GitHub.
export type Run = { status: number | null; stdout: string; stderr: string };

/** A copy of the shop repo with one issue, #7, behind a fake `gh`. "owner" can write, "stranger" can't. */
export function fakeRepo(title: string, body: string, claude: 'fake' | 'real' = 'fake') {
  const dir = mkdtempSync(join(tmpdir(), 'provendone-'));
  cpSync(resolve('test/fixtures/shop'), dir, { recursive: true });
  const path = (name: string) => join(dir, name);
  const program = (name: string, code: string) => {
    writeFileSync(path(name), `#!${process.execPath}\nconst fs = require('node:fs');\n${code}`);
    chmodSync(path(name), 0o755);
  };
  const read = () => JSON.parse(readFileSync(path('issue.json'), 'utf8')) as State;
  const write = (state: State) => writeFileSync(path('issue.json'), JSON.stringify(state));
  write({ title, edits: [{ editor: 'owner', body }] });

  writeFileSync(path('package.json'), '{ "name": "shop", "private": true, "scripts": { "test": "node --test" } }');
  program('gh', `
    const args = process.argv.slice(2);
    const issue = JSON.parse(fs.readFileSync('issue.json', 'utf8'));
    if (args[1] === 'graphql') {
      const nodes = issue.edits.map((e) => ({ editor: { login: e.editor }, diff: e.body }));
      console.log(JSON.stringify({ data: { repository: { issue: { userContentEdits: { nodes } } } } }));
    } else if (args[0] === 'api') console.log(args[1].includes('/owner/') ? 'admin' : 'read');
    else if (args[2] !== '7') { console.error('issue not found'); process.exit(1); }
    else if (args[1] === 'view') console.log(JSON.stringify({ title: issue.title, body: issue.edits[0].body }));
    else if (args[1] === 'edit') {
      issue.edits.unshift({ editor: 'owner', body: fs.readFileSync(0, 'utf8') });
      fs.writeFileSync('issue.json', JSON.stringify(issue));
    } else { console.error('unexpected: ' + args.join(' ')); process.exit(1); }`);
  if (claude === 'fake') {
    program('claude', `
      fs.appendFileSync('prompts.txt', fs.readFileSync(0, 'utf8'));
      if (fs.existsSync('edit-meanwhile')) {
        const issue = JSON.parse(fs.readFileSync('issue.json', 'utf8'));
        issue.edits.unshift({ editor: 'owner', body: issue.edits[0].body + ' Edited.' });
        fs.writeFileSync('issue.json', JSON.stringify(issue));
      }
      const answers = JSON.parse(fs.readFileSync('answers.json', 'utf8'));
      console.log(JSON.stringify(answers.shift()));
      fs.writeFileSync('answers.json', JSON.stringify(answers));`);
  }

  return {
    /** `answers` are what the fake Claude Code returns, in order. */
    run(args: string[], answers: unknown[] = []): Promise<Run> {
      const outputs = answers.map((a) =>
        a === 'usage limit' ? { is_error: true, session_id: 's', result: 'usage limit reached' } : { is_error: false, session_id: 's', structured_output: a });
      writeFileSync(path('answers.json'), JSON.stringify(outputs));
      return new Promise((done) => {
        const env = { ...process.env, PATH: claude === 'fake' ? dir : `${dir}:${process.env['PATH']}` };
        const child = spawn(process.execPath, [resolve('dist/src/cli.js'), ...args], { cwd: dir, env });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (chunk) => (stdout += chunk));
        child.stderr.on('data', (chunk) => (stderr += chunk));
        child.on('close', (status) => done({ status, stdout, stderr }));
      });
    },
    body: () => read().edits[0]?.body ?? '',
    edit(editor: string, change: (body: string) => string) {
      const state = read();
      write({ ...state, edits: [{ editor, body: change(state.edits[0]?.body ?? '') }, ...state.edits] });
    },
    rename: (title: string) => write({ ...read(), title }),
    prompts: () => (existsSync(path('prompts.txt')) ? readFileSync(path('prompts.txt'), 'utf8') : ''),
    editMeanwhile: () => writeFileSync(path('edit-meanwhile'), ''),
  };
}
