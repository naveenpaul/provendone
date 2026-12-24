#!/usr/bin/env node
import { createInterface } from 'node:readline';
import type { CheckedItem, OldProof, Person, Request } from './check.js';
import type { ChangedTest } from './finished.js';
import type { GateResult } from './gate.js';
import type { Workplace } from './git.js';
import { COMMANDS, findMissing, NO_WINDOWS } from './needs.js';

const USAGE = `Usage:
  provendone clarify <issue number>  Move the issue one step closer to a locked contract. Run it again after each step
  provendone build <issue number>    Let the agent build a locked contract in its own folder and branch
  provendone check <issue number>    Run the proof of every done item, and tick the proven ones in the issue
  provendone pr <issue number>       Prove everything again, then open a PR. If anything is missing, list it instead
  provendone gate <PR number>        Check that a PR meets its locked contract. GitHub runs this on every PR`;

if (process.platform === 'win32') fail(NO_WINDOWS);
const [name, number = ''] = process.argv.slice(2);
const command = COMMANDS.find((known) => known === name);
if (command === undefined || !/^\d+$/.test(number)) fail(USAGE, 2);
const missing = await findMissing(command);
if (missing.length > 0) fail(`${command === 'gate' ? 'Something failed.\n' : ''}Nothing was started. Fix this first:\n${missing.map((problem) => `  ${problem}`).join('\n')}`);

// Loaded only now, because an old Node can't load all of it.
const { build } = await import('./build.js');
const { check, describe } = await import('./check.js');
const { clarify } = await import('./clarify.js');
const { APPROVED, gate, NO_CONTRACT } = await import('./gate.js');
const { describeDifference } = await import('./lock.js');
const { pr } = await import('./pr.js');

const OLDER_THAN_MAIN = 'If the branch is older than that finished work, bring in the main branch first.';
const HOW_TO_APPROVE = `someone with write access must agree to the changed tests by adding the label "${APPROVED}".`;

switch (command) {
  case 'clarify':
    await runClarify();
    break;
  case 'build':
    await runBuild();
    break;
  case 'check':
    await runCheck();
    break;
  case 'pr':
    await runPr();
    break;
  case 'gate':
    await runGate();
    break;
}

async function runClarify(): Promise<void> {
  const result = await clarify(Number(number), process.cwd());
  switch (result.type) {
    case 'decisions added':
      console.log(`Added ${result.count} to decide. Tick them in issue #${number}, then run this again.`);
      break;
    case 'waiting for decisions':
      console.log(`Waiting: ${result.count} still to decide in issue #${number}.`);
      break;
    case 'contract written':
      console.log(`Contract written. Read it in issue #${number}, then tick "Lock this feature".`);
      break;
    case 'waiting for lock':
      console.log(`Waiting: tick "Lock this feature" in issue #${number}.`);
      break;
    case 'lock cancelled':
      console.log(`Lock cancelled: the text changed after it was ticked, or the person who ticked it can't write to this repo. Tick it again in issue #${number}.`);
      break;
    case 'locked':
      if (result.shows.type === 'something else') console.log(`Issue #${number} is still locked. ${describeDifference(Number(number), result.shows)}`);
      console.log(`Locked by ${result.by}. Ready to build.`);
      break;
    case 'failed':
      fail(result.message);
  }
}

async function runBuild(): Promise<void> {
  console.log('Building. This can take a while.');
  const result = await build(Number(number), console.log, process.cwd());
  switch (result.type) {
    case 'built':
      console.log(`${result.summary}\n\nNot proven yet. Review the changes, then commit them.${where(result.workplace)}`);
      break;
    case 'stopped':
      fail(`The build stopped: ${result.reason}\n\nAnything it changed is still there.${where(result.workplace)}`);
    case 'already exists':
      fail(`Issue #${number} already has work, so nothing was changed.${where(result.workplace)}${howToRemove(result.workplace)}`);
    case 'failed':
      fail(result.message);
  }
}

async function runCheck(): Promise<void> {
  console.log('Checking. This can take a while.');
  const result = await check(Number(number), person(), console.log, process.cwd());
  switch (result.type) {
    case 'all done':
    case 'not done':
      showItems(result.items);
      if (result.type === 'not done') fail(`\nNot everything in issue #${number} is proven.`);
      console.log(`\nEverything in issue #${number} is proven.`);
      break;
    case 'not committed':
      failNotCommitted(result);
    case 'failed':
      fail(result.message);
  }
}

async function runPr(): Promise<void> {
  console.log('Checking everything before opening a PR. This can take a while.');
  const result = await pr(Number(number), person(), console.log, process.cwd());
  switch (result.type) {
    case 'opened':
      console.log(`\nEverything in issue #${number} is proven. Opened a PR:\n  ${result.url}`);
      showWaiting(result.changed);
      break;
    case 'updated':
      console.log(`\nEverything in issue #${number} is proven. The PR that was already open has the checked commit:\n  ${result.url}`);
      showWaiting(result.changed);
      break;
    case 'not done':
      console.log('\nStill missing:');
      showItems(result.missing);
      fail(`\nNot everything in issue #${number} is proven, so nothing was uploaded and no PR was opened.`);
    case 'breaks finished issues':
      showBroken(result.broken);
      fail(`\nThe new work breaks finished work, so nothing was uploaded and no PR was opened.\n${OLDER_THAN_MAIN}`);
    case 'not committed':
      failNotCommitted(result);
    case 'failed':
      fail(result.message);
  }
}

async function runGate(): Promise<void> {
  console.log(`Checking PR #${number}. This can take a while.`);
  const result = await gate(Number(number), console.log, process.cwd());
  switch (result.type) {
    case 'not one issue': {
      const linked = result.issues.length === 0 ? 'no issue' : result.issues.map((issue) => `${issue.repo}#${issue.number}`).join(', ');
      fail(`Something failed.\nBlocked: a PR must link exactly one issue from this repo, for example with "Closes #7" in its description. This one links ${linked}.\nIf it needs no contract, someone with write access can add the label "${NO_CONTRACT}".`);
    }
    case 'passed':
    case 'blocked':
      showGate(result);
      break;
    case 'failed':
      fail(`Something failed.\nBlocked: ${result.message}`);
  }
}

type Decided = Extract<GateResult, { type: 'passed' | 'blocked' }>;

function showGate(result: Decided): void {
  const { type, commit, own, broken, oldTests } = result;
  if (own.type !== 'no contract needed') showItems(own.items);
  showBroken(broken);
  if (oldTests.type !== 'unchanged') {
    console.log(`\nThis PR changes tests of finished issues:\n${listTests(oldTests.tests)}`);
    if (oldTests.type === 'approved') console.log(`  ${oldTests.by} added the label "${APPROVED}".`);
  }

  if (type === 'blocked') fail(`\n${explainBlocked(result)}`);
  console.log(own.type === 'no contract needed'
    ? `\nPassed: ${own.by} added the label "${NO_CONTRACT}", and finished work still works.`
    : `\nPassed: everything in issue #${own.issue} is proven for commit ${commit}.`);
}

/** The last thing a blocked check says: whether something failed, and what a person must do and where. */
function explainBlocked({ commit, own, broken, oldTests }: Decided): string {
  const { failures, steps } = own.type === 'no contract needed' ? { failures: [], steps: [] } : explainItems(own.issue, own.items, commit);
  failures.push(...broken.map(({ issue, item }) => `Commit ${commit} breaks finished work: "${item.text}" in finished issue #${issue}. ${OLDER_THAN_MAIN}`));
  const rerun = steps.length > 0 ? ['Open this check from the PR page and choose "Re-run jobs".'] : []; // A new label already runs it again.
  if (oldTests.type === 'waiting for approval') {
    const addAgain = 'It must be added after the latest commit, so if it is already there, remove it and add it again.';
    if (own.type === 'all done' && failures.length === 0) {
      return `All proven. Waiting for someone with write access to add the label '${APPROVED}' on the PR page. ${addAgain}`;
    }
    steps.push(`Someone with write access must add the label '${APPROVED}' on the PR page. ${addAgain}`);
  }
  const todo = [...steps, ...rerun].map((step, index) => `\n  ${index + 1}. ${step}`).join('');
  if (failures.length === 0) return `Nothing failed. Waiting for a person:${todo}`;
  return `Something failed:${failures.map((failure) => `\n  - ${failure}`).join('')}${todo === '' ? '' : `\nOnce that is fixed, a person must do this:${todo}`}`;
}

function explainItems(issue: number, items: CheckedItem[], commit: string): { failures: string[]; steps: string[] } {
  const failures: string[] = [];
  const notRun: string[] = [];
  const toTick: string[] = [];
  for (const { item, result } of items) {
    switch (result.type) {
      case 'fails':
      case 'passes without the change':
        failures.push(`"${item.text}" in issue #${issue} is ${describe(result)}.`);
        break;
      case 'not run':
        notRun.push(`"${item.text}"`);
        break;
      case 'waiting for a person':
        toTick.push(`"${item.text}"`);
        break;
      case 'proven':
      case 'ticked by a person':
        break;
    }
  }
  const check = `run "provendone check ${issue}"`;
  // Checking also makes the issue show the latest commit, so it comes before the ticks.
  const older = notRun.length > 0 ? '' : ` If the issue shows an older commit than ${commit.slice(0, 7)}, or none, first ${check} on your own computer.`;
  return {
    failures,
    steps: [
      ...(notRun.length > 0 ? [`Someone with write access must ${check} in a terminal on their own computer and type yes, to save a pass for ${notRun.join(', ')}.`] : []),
      ...(toTick.length > 0 ? [`Someone with write access must check and tick ${toTick.join(', ')} in issue #${issue}.${older}`] : []),
    ],
  };
}

function showBroken(broken: OldProof[]): void {
  for (const { issue, item } of broken) {
    console.log(`\nFinished issue #${issue} no longer works:`);
    showItems([{ item, result: { type: 'fails' } }]);
  }
}

function showWaiting(changed: ChangedTest[]): void {
  if (changed.length > 0) console.log(`\nIt changes tests of finished issues:\n${listTests(changed)}\nBefore it can be merged, ${HOW_TO_APPROVE}`);
}

function listTests(tests: ChangedTest[]): string {
  return tests.map(({ file, change, issues }) => `  ${visible(file)} was ${change}. Finished issue: ${issues.map((issue) => `#${issue}`).join(', ')}`).join('\n');
}

/** Only an answer typed in a terminal counts, after the person could read the question there. */
function person(): Person {
  return process.stdin.isTTY && process.stdout.isTTY ? { type: 'at a terminal', ask } : { type: 'nobody' };
}

function ask({ commands, commit, changes }: Request): Promise<boolean> {
  console.log(`\nThe code changes in commit ${commit}:\n\n${visible(changes)}`);
  console.log(`\nThe locked contract runs these commands without limits. They can use all your files and logins:\n${commands.map((command) => `  ${visible(command)}`).join('\n')}\n`);
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    terminal.on('close', () => resolve(false)); // Closed without an answer.
    terminal.question('Run them on the code changes above? Type yes to agree: ', (answer) => {
      resolve(/^y(es)?$/i.test(answer.trim()));
      terminal.close();
    });
  });
}

/** Shows control and invisible characters as codes, so untrusted text can't hide part of itself in the terminal. */
function visible(text: string): string {
  return text.replace(/(?![\n\t])[\p{Cc}\p{Cf}]/gu, (char) => `\\u{${char.codePointAt(0)?.toString(16)}}`);
}

function showItems(items: CheckedItem[]): void {
  for (const { item, result } of items) {
    const { proof } = item;
    const how = proof.type === 'human' ? `A person checks: ${proof.steps}` : `Proof: ${proof.command}`;
    console.log(`\n${item.text}\n  ${how}\n  Result: ${describe(result)}`);
  }
}

function failNotCommitted({ files, workplace }: { files: string[]; workplace: Workplace }): never {
  fail(`Commit these files first. No proof was run.\n${files.map((file) => `  ${file}`).join('\n')}\n${where(workplace)}`);
}

function where({ path, branch }: Workplace): string {
  return `\n  Folder: ${path}\n  Branch: ${branch}`;
}

function howToRemove({ path, branch }: Workplace): string {
  return `\n\nTo throw it away and start again:\n  git worktree remove --force "${path}"\n  git branch -D ${branch}`;
}

function fail(message: string, code = 1): never {
  console.error(message);
  process.exit(code);
}
