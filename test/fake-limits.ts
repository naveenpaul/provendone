import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SandboxManager } from '@anthropic-ai/sandbox-runtime';

// Loaded before the CLI in tests. Real limits may not start inside other limits, so this only records what would run under them, and hides one file.
const dir = process.env['PROVENDONE_TEST_DIR'] ?? '';
Object.assign(SandboxManager, {
  initialize: async () => {
    if (existsSync(join(dir, 'no-limits'))) throw new Error('made-up: the sandbox is missing');
  },
  wrapWithSandbox: async (command: string) => {
    if (command !== 'true') appendFileSync(join(dir, 'ran.txt'), `${command}\n`); // 'true' is the trial run.
    if (!existsSync(join(dir, 'hide'))) return command;
    const file = readFileSync(join(dir, 'hide'), 'utf8');
    return `mv '${file}' '${file}.hidden'; (${command}); code=$?; mv '${file}.hidden' '${file}'; exit $code`;
  },
  cleanupAfterCommand: () => {},
  reset: async () => {},
});
