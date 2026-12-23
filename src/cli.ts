#!/usr/bin/env node
import { build } from './build.js';
import { clarify } from './clarify.js';
import type { Workplace } from './git.js';

const USAGE = `Usage:
  provendone clarify <issue number>  Move the issue one step closer to a locked contract. Run it again after each step
  provendone build <issue number>    Let the agent build a locked contract in its own folder and branch`;

const [command, issue = ''] = process.argv.slice(2);
if (!/^\d+$/.test(issue)) fail(USAGE, 2);
switch (command) {
  case 'clarify':
    await runClarify();
    break;
  case 'build':
    await runBuild();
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
