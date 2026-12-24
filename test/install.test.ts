import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, test } from 'node:test';

const COMMANDS = ['clarify', 'build', 'check', 'pr', 'gate'];
const FROM_GITHUB = 'npm install --global --allow-git=root --install-links github:naveenpaul/provendone';
const README = readFileSync('README.md', 'utf8');

const newFolder = () => realpathSync(mkdtempSync(join(tmpdir(), 'provendone-install-')));

/** Your own npm and git settings can't change the results, and a sandbox may hide them. */
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', npm_config_userconfig: '/dev/null' };
const inFolder = (cwd: string, program: string, args: string[]) => execFileSync(program, args, { cwd, env: ENV, encoding: 'utf8', stdio: 'pipe' });

/** This repo without anything that was installed or built. */
function copyOfRepo(): string {
  const copy = newFolder();
  for (const name of readdirSync('.')) {
    if (!['.git', '.claude', 'node_modules', 'dist'].includes(name)) cpSync(name, join(copy, name), { recursive: true });
  }
  return copy;
}

/** A copy that is ready to build, like the owner's. */
function ownersCopy(): string {
  const copy = copyOfRepo();
  symlinkSync(resolve('node_modules'), join(copy, 'node_modules'));
  return copy;
}

/** Runs one npm install command in an empty folder, then the installed command alone. */
function assertInstalls(args: string[]) {
  const computer = newFolder(); // Stands in for the place where npm keeps global commands.
  inFolder(newFolder(), 'npm', [...args, '--prefix', computer]);
  const { stderr, error } = spawnSync(join(computer, 'bin', 'provendone'), { cwd: newFolder(), encoding: 'utf8' });
  assert.equal(error, undefined);
  for (const command of COMMANDS) assert.match(stderr, new RegExp(`^  provendone ${command} <`, 'm'));
}

type Computer = { platform: 'darwin' | 'linux' | 'win32'; node?: string; programs: Record<string, string> };

/** Runs the CLI on a made-up computer that only has `programs`, given with their versions. `ran` lists every call to them. */
function runOn({ platform, node = '20.18.0', programs }: Computer, args: string[]) {
  const folder = newFolder();
  const bin = join(folder, 'bin');
  const log = join(folder, 'ran.txt');
  mkdirSync(bin);
  for (const [name, version] of Object.entries(programs)) {
    writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> '${log}'\necho '${version}'\n`);
    chmodSync(join(bin, name), 0o755);
  }
  const env = { PATH: bin, PROVENDONE_TEST_PLATFORM: platform, PROVENDONE_TEST_NODE: node };
  const { status, stdout, stderr } = spawnSync(process.execPath, ['--import', resolve('dist/test/fake-computer.js'), resolve('dist/src/cli.js'), ...args], { cwd: folder, env, encoding: 'utf8' });
  const ran = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
  return { status, stdout, stderr, ran };
}

/** It stopped, and asked programs for nothing but their version. */
function assertDidNothing({ status, stdout, ran }: ReturnType<typeof runOn>) {
  assert.equal(status, 1);
  assert.equal(stdout, '');
  assert.deepEqual(ran.filter((call) => !/^\S+ (--version|-V)$/.test(call)), []);
}

const GIT = { git: 'git version 2.50.0' };
const GH = { gh: 'gh version 2.80.0' };
const CLAUDE = { claude: '2.1.357 (Claude Code)' };

describe('install', () => {
  test('installs from the npm package', () => {
    const files = newFolder();
    inFolder(ownersCopy(), 'npm', ['pack', '--pack-destination', files]);
    const [file = '', ...others] = readdirSync(files);
    assert.deepEqual(others, []);
    assertInstalls(['install', '--global', join(files, file)]);
  });

  test('installs straight from Git', () => {
    const copy = copyOfRepo();
    inFolder(copy, 'git', ['init', '-q', '-b', 'main']);
    inFolder(copy, 'git', ['add', '-A']);
    inFolder(copy, 'git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit', '-qm', 'start']);
    assert.ok(README.includes(`\n${FROM_GITHUB}\n`), 'the README has the command that is tested here');
    assertInstalls(FROM_GITHUB.replace('github:naveenpaul/provendone', `git+file://${copy}`).split(' ').slice(1));
  });

  test('is ready to publish', () => {
    const copy = ownersCopy();
    // Nothing answers at this address, so a real upload would fail.
    const output = inFolder(copy, 'npm', ['publish', '--dry-run', '--json', '--registry', 'http://127.0.0.1:9', '--fetch-retries', '0']);
    type Report = { id: string; files: { path: string }[] };
    const report = JSON.parse(output.slice(output.search(/^\{/m))) as Report | { provendone: Report }; // Build output comes first.
    const { id, files } = 'provendone' in report ? report.provendone : report; // Newer versions of npm list it by name.
    assert.equal(id, 'provendone@0.1.0');
    const paths = files.map(({ path }) => path);
    for (const path of ['LICENSE', 'README.md', 'dist/src/cli.js']) assert.ok(paths.includes(path), path);
    assert.deepEqual(paths.filter((path) => /test/.test(path) && path !== 'dist/src/added-tests.js'), []);
    assert.equal((JSON.parse(readFileSync('package.json', 'utf8')) as { license: string }).license, 'MIT');
    assert.match(readFileSync('LICENSE', 'utf8'), /^MIT License/);
  });

  test('lists every missing tool', () => {
    const result = runOn({ platform: 'darwin', programs: GIT }, ['clarify', '12']);
    assertDidNothing(result);
    assert.match(result.stderr, /gh, is missing\. Get it from https:\/\/cli\.github\.com/);
    assert.match(result.stderr, /Claude Code is missing\. Get it from https:\/\/claude\.com\/claude-code/);
    assert.doesNotMatch(result.stderr, /Git is missing|Node/);

    assert.match(runOn({ platform: 'darwin', programs: {} }, ['clarify', '12']).stderr, /Git is missing\. Get it from https:\/\/git-scm\.com/);
  });

  test('asks only for tools the command uses', () => {
    const result = runOn({ platform: 'darwin', programs: GIT }, ['gate', '5']);
    assertDidNothing(result);
    assert.match(result.stderr, /gh, is missing/);
    assert.equal(result.stderr.match(/missing/g)?.length, 1);
    assert.doesNotMatch(result.stderr, /Claude/);
  });

  test('names missing Linux tools', () => {
    const result = runOn({ platform: 'linux', programs: { ...GIT, ...GH } }, ['check', '12']);
    assertDidNothing(result);
    for (const tool of ['bubblewrap', 'socat', 'ripgrep']) {
      assert.match(result.stderr, new RegExp(`${tool} is missing\\. .*sudo apt-get install ${tool}$`, 'm'));
    }
  });

  test('explains versions that are too old', () => {
    const oldNode = runOn({ platform: 'darwin', node: '18.20.8', programs: { ...GIT, ...GH, ...CLAUDE } }, ['build', '12']);
    assertDidNothing(oldNode);
    assert.match(oldNode.stderr, /Node 20 or newer is needed\. You have 18\.20\.8\. Get it from https:\/\/nodejs\.org/);
    assert.doesNotMatch(oldNode.stderr, /Claude/);

    const oldClaude = runOn({ platform: 'darwin', programs: { ...GIT, ...GH, claude: '2.1.0 (Claude Code)' } }, ['build', '12']);
    assertDidNothing(oldClaude);
    assert.match(oldClaude.stderr, /Claude Code 2\.1\.357 or newer is needed.* You have 2\.1\.0 .*Update it with: claude update/);
    assert.doesNotMatch(oldClaude.stderr, /Node/);
  });

  test('stops on Windows and suggests WSL', () => {
    for (const command of COMMANDS) {
      const result = runOn({ platform: 'win32', programs: { ...GIT, ...GH, ...CLAUDE } }, [command, '12']);
      assertDidNothing(result);
      assert.deepEqual(result.ran, []);
      assert.match(result.stderr, /Windows isn't supported yet\. Use WSL/);
    }
    assert.match(README, /Windows isn't supported yet: use \[WSL\]/);
  });
});
