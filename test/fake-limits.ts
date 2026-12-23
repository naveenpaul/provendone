import { appendFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { SandboxManager } from '@anthropic-ai/sandbox-runtime';

// Loaded before the CLI in tests. Real limits may not start inside other limits, so this only records what would run under them.
const dir = process.env['PROVENDONE_TEST_DIR'] ?? '';
Object.assign(SandboxManager, {
  initialize: async () => {
    if (existsSync(join(dir, 'no-limits'))) throw new Error('made-up: the sandbox is missing');
  },
  wrapWithSandbox: async (command: string) => {
    if (command !== 'true') appendFileSync(join(dir, 'ran.txt'), `${command}\n`); // 'true' is the trial run.
    return command;
  },
  cleanupAfterCommand: () => {},
  reset: async () => {},
});
