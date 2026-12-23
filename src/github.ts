import { spawn } from 'node:child_process';
import { z } from 'zod';
import type { Ticket } from './contract.js';

const Issue = z.object({ title: z.string(), body: z.string() });

export type IssueResult = { success: true; ticket: Ticket } | { success: false; message: string };
export type GhResult = { success: true; stdout: string } | { success: false; message: string };

/** Reads an issue from the GitHub repo in `cwd`. Comments are ignored: the issue text is the only source. */
export async function readIssue(number: number, cwd: string): Promise<IssueResult> {
  const issue = await gh(['issue', 'view', String(number), '--json', 'title,body'], cwd);
  if (!issue.success) return { success: false, message: `Could not read issue #${number}: ${issue.message}` };
  const { title, body } = Issue.parse(JSON.parse(issue.stdout));
  return { success: true, ticket: { title, description: body } };
}

export function writeDescription(number: number, description: string, cwd: string): Promise<GhResult> {
  return gh(['issue', 'edit', String(number), '--body-file', '-'], cwd, description);
}

/** Runs the user's own `gh`, so we never handle a GitHub token. */
function gh(args: string[], cwd: string, input = ''): Promise<GhResult> {
  return new Promise((resolve) => {
    const child = spawn('gh', args, { cwd });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    child.on('error', (error) => resolve({ success: false, message: `Could not start gh: ${error.message}` }));
    child.on('close', (code) => resolve(code === 0 ? { success: true, stdout } : { success: false, message: stderr.trim() }));
    child.stdin.on('error', () => {}); // 'close' reports an early exit.
    child.stdin.end(input);
  });
}
