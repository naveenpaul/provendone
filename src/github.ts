import { spawn } from 'node:child_process';
import { z } from 'zod';
import type { Ticket } from './contract.js';

const Issue = z.object({
  title: z.string(),
  body: z.string(),
  comments: z.array(z.object({ author: z.object({ login: z.string() }).nullable(), body: z.string() })),
});

export type Comment = { author: string; body: string };
export type IssueResult =
  | { success: true; ticket: Ticket; comments: Comment[] }
  | { success: false; message: string };
export type GhResult = { success: true; stdout: string } | { success: false; message: string };

/** Reads an issue from the GitHub repo in `cwd`. Comments from people without write access are dropped. */
export async function readIssue(number: number, cwd: string): Promise<IssueResult> {
  const issue = await gh(['issue', 'view', String(number), '--json', 'title,body,comments'], cwd);
  if (!issue.success) return { success: false, message: `Could not read issue #${number}: ${issue.message}` };
  const { title, body, comments } = Issue.parse(JSON.parse(issue.stdout));

  const written = comments.flatMap((c) => (c.author === null ? [] : [{ author: c.author.login, body: c.body }]));
  const writers = new Set<string>();
  for (const login of new Set(written.map((c) => c.author))) {
    const path = `repos/{owner}/{repo}/collaborators/${encodeURIComponent(login)}/permission`;
    const permission = await gh(['api', path, '--jq', '.permission'], cwd);
    if (permission.success) {
      if (['admin', 'write'].includes(permission.stdout.trim())) writers.add(login);
    } else if (!permission.message.includes('HTTP 404')) {
      return { success: false, message: `Could not check what access ${login} has: ${permission.message}` };
    }
  }
  return { success: true, ticket: { title, description: body }, comments: written.filter((c) => writers.has(c.author)) };
}

export function postComment(number: number, body: string, cwd: string): Promise<GhResult> {
  return gh(['issue', 'comment', String(number), '--body-file', '-'], cwd, body);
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
