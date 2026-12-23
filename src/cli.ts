#!/usr/bin/env node
import { build } from './build.js';
import { check, type ItemResult } from './check.js';
import { clarify } from './clarify.js';
import type { Workplace } from './git.js';

const USAGE = `Usage:
  provendone clarify <issue number>  Move the issue one step closer to a locked contract. Run it again after each step
  provendone build <issue number>    Let the agent build a locked contract in its own folder and branch
  provendone check <issue number>    Run the proof of every done item, and tick the proven ones in the issue`;

const [command, issue = ''] = process.argv.slice(2);
if (!/^\d+$/.test(issue)) fail(USAGE, 2);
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
  default:
    fail(USAGE, 2);
}

async function runClarify(): Promise<void> {
  const result = await clarify(Number(issue), process.cwd());
  switch (result.type) {
    case 'decisions added':
      console.log(`Added ${result.count} to decide. Tick them in issue #${issue}, then run this again.`);
      break;
    case 'waiting for decisions':
      console.log(`Waiting: ${result.count} still to decide in issue #${issue}.`);
      break;
    case 'contract written':
      console.log(`Contract written. Read it in issue #${issue}, then tick "Lock this feature".`);
      break;
    case 'waiting for lock':
      console.log(`Waiting: tick "Lock this feature" in issue #${issue}.`);
      break;
    case 'lock cancelled':
      console.log(`Lock cancelled: the text changed after it was ticked, or the person who ticked it can't write to this repo. Tick it again in issue #${issue}.`);
      break;
    case 'locked':
      console.log(`Locked by ${result.by}. Ready to build.`);
      break;
    case 'failed':
      fail(result.message);
  }
}

async function runBuild(): Promise<void> {
  console.log('Building. This can take a while.');
  const result = await build(Number(issue), process.cwd());
  switch (result.type) {
    case 'built':
      console.log(`${result.summary}\n\nNot proven yet. Review the changes, then commit them.${where(result.workplace)}`);
      break;
    case 'stopped':
      fail(`The build stopped: ${result.reason}\n\nAnything it changed is still there.${where(result.workplace)}`);
    case 'already exists':
      fail(`Issue #${issue} already has work, so nothing was changed.${where(result.workplace)}${howToRemove(result.workplace)}`);
    case 'failed':
      fail(result.message);
  }
}

async function runCheck(): Promise<void> {
  console.log('Checking. This can take a while.');
  const result = await check(Number(issue), process.cwd());
  switch (result.type) {
    case 'all done':
    case 'not done': {
      for (const { item, result: found } of result.items) {
        const { proof } = item;
        const how = proof.type === 'command' ? `Proof: ${proof.command}` : `A person checks: ${proof.steps}`;
        console.log(`\n${item.text}\n  ${how}\n  Result: ${describe(found)}`);
      }
      if (result.type === 'not done') fail(`\nNot everything in issue #${issue} is proven.`);
      console.log(`\nEverything in issue #${issue} is proven.`);
      break;
    }
    case 'not committed':
      fail(`Commit these files first. No proof was run.\n${result.files.map((file) => `  ${file}`).join('\n')}\n${where(result.workplace)}`);
    case 'failed':
      fail(result.message);
  }
}

function describe(result: ItemResult): string {
  switch (result.type) {
    case 'proven':
      return 'proven';
    case 'passes without the change':
      return 'not proven: passes without the change';
    case 'fails':
      return 'not proven: fails';
    case 'ticked by a person':
      return `ticked by ${result.by}`;
    case 'waiting for a person':
      return 'waiting for a person';
  }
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
