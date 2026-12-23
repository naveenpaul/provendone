import { spawn } from 'node:child_process';
import { z } from 'zod';

const Output = z.object({
  is_error: z.boolean(),
  session_id: z.string(),
  result: z.string().optional(),
  structured_output: z.unknown().optional(), // Missing when is_error is true.
});

export type Answer<T> =
  | { success: true; value: T; sessionId: string }
  | { success: false; message: string };

/** Asks the user's own Claude Code a question about the repo in `cwd`. It can read files there, nothing else. */
export async function askClaude<T>(options: {
  prompt: string;
  schema: z.ZodType<T>;
  cwd: string;
  resume?: string;
}): Promise<Answer<T>> {
  const args = [
    '--print',
    '--restricted',
    '--strict-mcp-config',
    '--tools', 'Read,Grep,Glob',
    '--output-format', 'json',
    '--json-schema', JSON.stringify(z.toJSONSchema(options.schema, { target: 'draft-7' })), // Claude Code rejects zod's default, 2020-12
    ...(options.resume === undefined ? [] : ['--resume', options.resume]),
  ];
  const run = await runClaude(args, options.prompt, options.cwd);
  if (!run.success) return run;

  let json: unknown;
  try {
    json = JSON.parse(run.stdout);
  } catch {
    return { success: false, message: `Claude Code did not return JSON. ${run.stderr || run.stdout}`.trim() };
  }
  const output = Output.safeParse(json);
  if (!output.success) return { success: false, message: `Unexpected Claude Code output: ${output.error.message}` };
  if (output.data.is_error) return { success: false, message: output.data.result ?? 'Claude Code reported an error.' };

  const value = options.schema.safeParse(output.data.structured_output);
  if (!value.success) return { success: false, message: `Claude Code gave an invalid answer: ${z.prettifyError(value.error)}` };
  return { success: true, value: value.data, sessionId: output.data.session_id };
}

type Run = { success: true; stdout: string; stderr: string } | { success: false; message: string };

function runClaude(args: string[], prompt: string, cwd: string): Promise<Run> {
  return new Promise((resolve) => {
    const child = spawn('claude', args, { cwd });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    child.on('error', (error) => resolve({ success: false, message: `Could not start Claude Code: ${error.message}` }));
    child.on('close', () => resolve({ success: true, stdout, stderr }));
    // If claude exits early, 'close' reports it. Without this, the broken pipe would crash us.
    child.stdin.on('error', () => {});
    child.stdin.end(prompt);
  });
}
