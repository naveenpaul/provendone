import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/** An answer from the agent, plus the files it writes first. */
export type Work = { files: Record<string, string>; answer: unknown };
const asWork = (a: unknown) =>
  typeof a === 'object' && a !== null && 'files' in a && 'answer' in a ? { files: a.files, structured_output: a.answer } : { structured_output: a };

type State = { title: string; edits: { editor: string; body: string }[] }; // Newest first, like GitHub.
/** An open PR on the fake GitHub. */
export type Pr = { url: string; isCrossRepository: boolean; head: string; base: string; title: string; body: string; draft: boolean };
/** What the fake GitHub knows about PR #3. Labels are listed in the order they were added. */
export type Pull = { issues: string[]; labels: { name: string; by: string }[] };
/** What the person types into the CLI, and whether that is in a terminal. */
export type Typing = { terminal: boolean; text: string };
export type Run = { status: number | null; stdout: string; stderr: string };

/** Your own git settings can't change the results, and a sandbox may hide them. */
const GIT_ENV = { GIT_CONFIG_GLOBAL: '/dev/null' };

/** A copy of the shop repo with one issue, #7, behind a fake `gh`. "owner" can write, "stranger" can't. */
export function fakeRepo(title: string, body: string, claude: 'fake' | 'real' = 'fake') {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'provendone-'))); // Fake programs and their state.
  const repo = join(dir, 'shop');
  cpSync(resolve('test/fixtures/shop'), repo, { recursive: true });
  const path = (name: string) => join(dir, name);
  const program = (name: string, code: string) => {
    writeFileSync(path(name), `#!${process.execPath}\nconst fs = require('node:fs');\nconst at = (name) => ${JSON.stringify(dir)} + '/' + name;\n${code}`);
    chmodSync(path(name), 0o755);
  };
  const read = () => JSON.parse(readFileSync(path('issue.json'), 'utf8')) as State;
  const write = (state: State) => writeFileSync(path('issue.json'), JSON.stringify(state));
  write({ title, edits: [{ editor: 'owner', body }] });
  const setPrs = (prs: Pr[]) => writeFileSync(path('prs.json'), JSON.stringify(prs));
  setPrs([]);
  const signIn = (login: string) => writeFileSync(path('login'), login);
  signIn('owner');
  const setPull = (pull: Pull) => writeFileSync(path('pull.json'), JSON.stringify(pull));

  writeFileSync(join(repo, 'package.json'), '{ "name": "shop", "private": true, "scripts": { "test": "node --test" } }');
  program('gh', `
    const args = process.argv.slice(2);
    const issue = JSON.parse(fs.readFileSync(at('issue.json'), 'utf8'));
    const down = fs.existsSync(at('down')) ? fs.readFileSync(at('down'), 'utf8') : null;
    if (down !== null && args.join(' ').includes(down)) { console.error('HTTP 502: made-up outage'); process.exit(1); }
    if (args[0] === 'repo') console.log('main');
    else if (args[0] === 'pr') {
      const prs = JSON.parse(fs.readFileSync(at('prs.json'), 'utf8'));
      const value = (name) => args[args.indexOf(name) + 1];
      if (args[1] === 'list') console.log(JSON.stringify(prs.filter((pr) => pr.head === value('--head'))));
      else if (args[1] === 'create') {
        require('node:child_process').execFileSync('git', ['--git-dir', at('github.git'), 'rev-parse', '--verify', 'refs/heads/' + value('--head')]);
        const url = 'https://github.example.test/shop/pull/' + (prs.length + 1);
        const pr = { url, isCrossRepository: false, head: value('--head'), base: value('--base'), title: value('--title'), body: fs.readFileSync(0, 'utf8'), draft: args.includes('--draft') || args.includes('-d') };
        fs.writeFileSync(at('prs.json'), JSON.stringify([...prs, pr]));
        console.log(url);
      } else { console.error('unexpected: ' + args.join(' ')); process.exit(1); }
    }
    else if (args[1] === 'graphql' && args.join(' ').includes('pullRequest(')) {
      if (!args.includes('number=3')) { console.error('PR not found'); process.exit(1); }
      const { issues, labels } = JSON.parse(fs.readFileSync(at('pull.json'), 'utf8'));
      const pullRequest = {
        closingIssuesReferences: { nodes: issues.map((issue) => ({ number: Number(issue.split('#')[1]), repository: { nameWithOwner: issue.split('#')[0] } })) },
        labels: { nodes: labels.map(({ name }) => ({ name })) },
        timelineItems: { nodes: labels.map(({ name, by }) => ({ actor: { login: by }, label: { name } })) },
      };
      console.log(JSON.stringify({ data: { repository: { nameWithOwner: 'made-up/shop', pullRequest } } }));
    }
    else if (args[1] === 'graphql') {
      const nodes = issue.edits.map((e) => ({ editor: { login: e.editor }, diff: e.body }));
      console.log(JSON.stringify({ data: { repository: { issue: { userContentEdits: { nodes } } } } }));
    } else if (args[1] === 'user') console.log(fs.readFileSync(at('login'), 'utf8'));
    else if (args[0] === 'api') console.log(args[1].includes('/owner/') ? 'admin' : 'read');
    else if (args[2] !== '7') { console.error('issue not found'); process.exit(1); }
    else if (args[1] === 'view') console.log(JSON.stringify({ title: issue.title, body: issue.edits[0].body }));
    else if (args[1] === 'edit') {
      issue.edits.unshift({ editor: fs.readFileSync(at('login'), 'utf8'), body: fs.readFileSync(0, 'utf8') });
      fs.writeFileSync(at('issue.json'), JSON.stringify(issue));
    } else { console.error('unexpected: ' + args.join(' ')); process.exit(1); }`);
  if (claude === 'fake') {
    symlinkSync(process.execPath, path('node'));
    program('npm', `
      if (fs.readFileSync('package-lock.json', 'utf8').includes('made-up-missing')) { console.error('404: made-up-missing'); process.exit(1); }
      fs.mkdirSync('node_modules');`);
    program('claude', `
      if (process.argv[2] === '--version') { console.log(fs.readFileSync(at('version'), 'utf8')); process.exit(); }
      fs.appendFileSync(at('prompts.txt'), fs.readFileSync(0, 'utf8'));
      if (fs.existsSync(at('edit-meanwhile'))) {
        const issue = JSON.parse(fs.readFileSync(at('issue.json'), 'utf8'));
        issue.edits.unshift({ editor: 'owner', body: issue.edits[0].body + ' Edited.' });
        fs.writeFileSync(at('issue.json'), JSON.stringify(issue));
      }
      const answers = JSON.parse(fs.readFileSync(at('answers.json'), 'utf8'));
      const { files = {}, ...answer } = answers.shift();
      for (const [name, text] of Object.entries(files)) fs.writeFileSync(name, text);
      console.log(JSON.stringify(answer));
      fs.writeFileSync(at('answers.json'), JSON.stringify(answers));`);
  }

  /** Makes the folder a git repo whose `origin` is a local copy of GitHub. */
  const git = (args: string[], cwd = repo) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8', stdio: 'pipe' }).trim();
  const startGit = () => {
    git(['init', '-q', '-b', 'main']);
    git(['add', '-A']);
    git(['commit', '-qm', 'start']);
    git(['clone', '-q', '--bare', repo, path('github.git')]);
    git(['remote', 'add', 'origin', path('github.git')]);
  };
  const setVersion = (version: string) => writeFileSync(path('version'), version);
  setVersion('2.1.357 (Claude Code)');

  return {
    repo,
    workplace: `${repo}-issue-7`,
    git,
    startGit,
    setVersion,
    /** `answers` are what the fake Claude Code returns, in order. */
    run(args: string[], answers: unknown[] = [], typing: Typing = { terminal: false, text: '' }): Promise<Run> {
      const outputs = answers.map((a) =>
        a === 'usage limit' ? { is_error: true, session_id: 's', result: 'usage limit reached' } : { is_error: false, session_id: 's', ...asWork(a) });
      writeFileSync(path('answers.json'), JSON.stringify(outputs));
      return new Promise((done) => {
        const env = { ...process.env, ...GIT_ENV, PROVENDONE_TEST_DIR: dir, PATH: claude === 'fake' ? `${dir}:/usr/bin:/bin` : `${dir}:${process.env['PATH']}` };
        const preload = [...(claude === 'fake' ? ['fake-limits'] : []), ...(typing.terminal ? ['fake-terminal'] : [])];
        const child = spawn(process.execPath, [...preload.flatMap((name) => ['--import', resolve(`dist/test/${name}.js`)]), resolve('dist/src/cli.js'), ...args], { cwd: repo, env });
        child.stdin.on('error', () => {}); // It may exit without reading.
        child.stdin.end(typing.text);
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
    /** The GitHub account the CLI uses from now on. */
    signIn,
    /** Commands under the stand-in limits can't read this file. */
    hide: (file: string) => writeFileSync(path('hide'), file),
    setPrs,
    setPull,
    /** Every `gh` call that contains this text fails. */
    breakGitHub: (call: string) => writeFileSync(path('down'), call),
    prs: () => JSON.parse(readFileSync(path('prs.json'), 'utf8')) as Pr[],
    prompts: () => (existsSync(path('prompts.txt')) ? readFileSync(path('prompts.txt'), 'utf8') : ''),
    /** Every command that ran under the stand-in limits, one per line. */
    ran: () => (existsSync(path('ran.txt')) ? readFileSync(path('ran.txt'), 'utf8') : ''),
    breakLimits: () => writeFileSync(path('no-limits'), ''),
    editMeanwhile: () => writeFileSync(path('edit-meanwhile'), ''),
  };
}
