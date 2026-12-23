import { spawn } from 'node:child_process';
import { z } from 'zod';
import type { Edit, Ticket } from './contract.js';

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

/** Replaces the description, unless someone edited the issue since we read it. */
export async function replaceDescription(number: number, before: Ticket, after: string, cwd: string): Promise<GhResult> {
  const latest = await readIssue(number, cwd);
  if (!latest.success) return latest;
  if (latest.ticket.title !== before.title || latest.ticket.description !== before.description) {
    return { success: false, message: `Issue #${number} was edited while this was running. Run it again.` };
  }
  return gh(['issue', 'edit', String(number), '--body-file', '-'], cwd, after);
}

const History = z.object({
  data: z.object({
    repository: z.object({
      issue: z.object({
        userContentEdits: z.object({
          nodes: z.array(z.object({ editor: z.object({ login: z.string() }).nullable(), diff: z.string().nullable() })),
        }),
      }),
    }),
  }),
});

export type HistoryResult = { success: true; edits: Edit[] } | { success: false; message: string };

/** Saved versions of the description, newest first. GitHub's `diff` field holds the full text. */
export async function readHistory(number: number, cwd: string): Promise<HistoryResult> {
  const query = `query($owner: String!, $name: String!, $number: Int!) {
    repository(owner: $owner, name: $name) { issue(number: $number) {
      userContentEdits(first: 100) { nodes { editor { login } diff } } } } }`;
  const args = ['api', 'graphql', '-F', 'owner={owner}', '-F', 'name={repo}', '-F', `number=${number}`, '-f', `query=${query}`];
  const history = await gh(args, cwd);
  if (!history.success) return { success: false, message: `Could not read the history of issue #${number}: ${history.message}` };
  const { nodes } = History.parse(JSON.parse(history.stdout)).data.repository.issue.userContentEdits;
  return { success: true, edits: nodes.map((n) => ({ editor: n.editor?.login ?? '', description: n.diff ?? '' })) };
}

export type AccessResult = { success: true; canWrite: boolean } | { success: false; message: string };

export async function readAccess(login: string, cwd: string): Promise<AccessResult> {
  const path = `repos/{owner}/{repo}/collaborators/${encodeURIComponent(login)}/permission`;
  const permission = await gh(['api', path, '--jq', '.permission'], cwd);
  if (permission.success) return { success: true, canWrite: ['admin', 'write'].includes(permission.stdout.trim()) };
  if (permission.message.includes('HTTP 404')) return { success: true, canWrite: false };
  return { success: false, message: `Could not check what access ${login} has: ${permission.message}` };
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
