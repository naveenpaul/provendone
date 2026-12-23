#!/usr/bin/env node
import { clarify } from './clarify.js';

const [command, issue = ''] = process.argv.slice(2);
if (command !== 'clarify' || !/^\d+$/.test(issue)) {
  fail('Usage: provendone clarify <issue number>\nMoves the issue one step closer to a locked contract. Run it again after each step.', 2);
}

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

function fail(message: string, code = 1): never {
  console.error(message);
  process.exit(code);
}
