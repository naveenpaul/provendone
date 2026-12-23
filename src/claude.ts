import { mkdtemp, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { run } from './run.js';

const Output = z.object({
  is_error: z.boolean(),
  session_id: z.string(),
  result: z.string().optional(),
  structured_output: z.unknown().optional(), // Missing when is_error is true.
});

export type Answer<T> =
  | { success: true; value: T; sessionId: string }
  | { success: false; message: string };

type Question<T> = { prompt: string; schema: z.ZodType<T>; cwd: string };

/** Asks the user's own Claude Code a question about the repo in `cwd`. It can read files there, nothing else. */
export function askClaude<T>(question: Question<T> & { resume?: string }): Promise<Answer<T>> {
  const resume = question.resume === undefined ? [] : ['--resume', question.resume];
  return claude(question, ['--tools', 'Read,Grep,Glob', ...resume], process.env);
}

/** The version these limits were tested on. An older one could silently ignore a setting it doesn't know. */
const SANDBOX_TESTED = [2, 1, 357] as const;

/**
 * Lets Claude Code change files and run commands in `cwd` only.
 * It can't read the rest of the home folder or saved logins, and can only reach the package registry.
 */
export async function buildWithClaude<T>(question: Question<T>): Promise<Answer<T>> {
  const version = await run('claude', ['--version'], '', question.cwd);
  if (!version.success) return version;
  const [major = 0, minor = 0, patch = 0] = (version.stdout.match(/\d+/g) ?? []).map(Number);
  const [a, b, c] = SANDBOX_TESTED;
  if (major < a || (major === a && (minor < b || (minor === b && patch < c)))) {
    return { success: false, message: `Claude Code ${SANDBOX_TESTED.join('.')} or newer is needed to limit what the agent can do. You have ${version.stdout.trim() || 'an unknown version'}.` };
  }

  const cwd = await realpath(question.cwd);
  const caches = await realpath(await mkdtemp(join(tmpdir(), 'provendone-'))); // The usual ones are in the home folder.
  const settings = {
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      autoAllowBashIfSandboxed: true,
      filesystem: {
        denyRead: ['~'],
        allowRead: [cwd, dirname(dirname(process.execPath))], // Node may be installed in the home folder.
        allowWrite: [caches],
        denyWrite: [join(cwd, '.git')], // Changing it could make our own git run the agent's code.
      },
      network: { strictAllowlist: true, allowedDomains: ['registry.npmjs.org'] },
      credentials: {
        envVars: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'].map((name) => ({ name, mode: 'deny' })),
      },
    },
    permissions: { deny: [`Edit(/${join(cwd, '.git')})`] }, // Two slashes mean an absolute path here.
  };
  // Only what Claude Code needs, so no other token in the environment reaches the agent.
  const kept = Object.entries(process.env).filter(([name]) => /^(PATH|HOME|USER|SHELL|LANG|LC_\w+|TERM|ANTHROPIC_\w+|CLAUDE_\w+)$/.test(name));
  const env = {
    ...Object.fromEntries(kept),
    npm_config_cache: join(caches, 'npm'),
    npm_config_store_dir: join(caches, 'pnpm'),
  };
  const args = [
    '--tools', 'Bash,Read,Edit,Write,Grep,Glob',
    '--allowedTools', 'Bash,Edit,Write',
    '--permission-mode', 'dontAsk',
    '--settings', JSON.stringify(settings),
  ];
  return claude(question, args, env);
}

async function claude<T>({ prompt, schema, cwd }: Question<T>, args: string[], env: NodeJS.ProcessEnv): Promise<Answer<T>> {
  const common = [
    '--print',
    '--restricted', // Keeps file tools inside cwd and ignores the repo's own settings and hooks.
    '--strict-mcp-config',
    '--output-format', 'json',
    '--json-schema', JSON.stringify(z.toJSONSchema(schema, { target: 'draft-7' })), // Claude Code rejects zod's default, 2020-12
  ];
  const done = await run('claude', [...common, ...args], prompt, cwd, env);
  if (!done.success) return done;

  let json: unknown;
  try {
    json = JSON.parse(done.stdout);
  } catch {
    return { success: false, message: `Claude Code did not return JSON. ${done.stderr || done.stdout}`.trim() };
  }
  const output = Output.safeParse(json);
  if (!output.success) return { success: false, message: `Unexpected Claude Code output: ${output.error.message}` };
  if (output.data.is_error) return { success: false, message: output.data.result ?? 'Claude Code reported an error.' };

  const value = schema.safeParse(output.data.structured_output);
  if (!value.success) return { success: false, message: `Claude Code gave an invalid answer: ${z.prettifyError(value.error)}` };
  return { success: true, value: value.data, sessionId: output.data.session_id };
}
