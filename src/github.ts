import { z } from 'zod';
import type { Edit, Ticket } from './contract.js';
import { run } from './run.js';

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

/** The GitHub account `gh` is logged in to. */
export async function readLogin(cwd: string): Promise<GhResult> {
  const login = await gh(['api', 'user', '--jq', '.login'], cwd);
  return login.success ? { success: true, stdout: login.stdout.trim() } : { success: false, message: `Could not read your GitHub account: ${login.message}` };
}

export function readDefaultBranch(cwd: string): Promise<GhResult> {
  return gh(['repo', 'view', '--json', 'defaultBranchRef', '--jq', '.defaultBranchRef.name'], cwd);
}

const OpenPrs = z.array(z.object({ url: z.string(), isCrossRepository: z.boolean() }));

export type OpenPrResult = { success: true; url: string | null } | { success: false; message: string };

/** The open PR of this repo's own branch. A fork can have a branch with the same name, so its PRs don't count. */
export async function findOpenPr(branch: string, cwd: string): Promise<OpenPrResult> {
  const list = await gh(['pr', 'list', '--head', branch, '--state', 'open', '--json', 'url,isCrossRepository'], cwd);
  if (!list.success) return { success: false, message: `Could not look for an open PR: ${list.message}` };
  const own = OpenPrs.parse(JSON.parse(list.stdout)).find((pr) => !pr.isCrossRepository);
  return { success: true, url: own?.url ?? null };
}

const PrData = z.object({
  data: z.object({
    repository: z.object({
      nameWithOwner: z.string(),
      pullRequest: z.object({
        closingIssuesReferences: z.object({
          nodes: z.array(z.object({ number: z.number(), repository: z.object({ nameWithOwner: z.string() }) })),
        }),
        labels: z.object({ nodes: z.array(z.object({ name: z.string() })) }).nullable(),
        timelineItems: z.object({
          nodes: z.array(z.object({ actor: z.object({ login: z.string() }).nullable(), label: z.object({ name: z.string() }) })),
        }),
      }),
    }),
  }),
});

export type LinkedIssue = { number: number; repo: string; inThisRepo: boolean };
/** `addedBy` is null when GitHub no longer shows who added the label. */
export type Label = { name: string; addedBy: string | null };
export type PrDataResult = { success: true; issues: LinkedIssue[]; labels: Label[] } | { success: false; message: string };

/** The issues GitHub will close with this PR, and the labels it has now. */
export async function readPr(number: number, cwd: string): Promise<PrDataResult> {
  const query = `query($owner: String!, $name: String!, $number: Int!) {
    repository(owner: $owner, name: $name) { nameWithOwner pullRequest(number: $number) {
      closingIssuesReferences(first: 100) { nodes { number repository { nameWithOwner } } }
      labels(first: 100) { nodes { name } }
      timelineItems(last: 100, itemTypes: [LABELED_EVENT]) { nodes { ... on LabeledEvent { actor { login } label { name } } } } } } }`;
  const args = ['api', 'graphql', '-F', 'owner={owner}', '-F', 'name={repo}', '-F', `number=${number}`, '-f', `query=${query}`];
  const read = await gh(args, cwd);
  if (!read.success) return { success: false, message: `Could not read PR #${number}: ${read.message}` };
  const { nameWithOwner, pullRequest } = PrData.parse(JSON.parse(read.stdout)).data.repository;
  const issues = pullRequest.closingIssuesReferences.nodes.map((issue) => {
    const repo = issue.repository.nameWithOwner;
    return { number: issue.number, repo, inThisRepo: repo === nameWithOwner };
  });
  const added = pullRequest.timelineItems.nodes; // Oldest first, so the last one put the label there.
  const labels = (pullRequest.labels?.nodes ?? []).map(({ name }) => ({ name, addedBy: added.findLast(({ label }) => label.name === name)?.actor?.login ?? null }));
  return { success: true, issues, labels };
}

/** Opens a PR for a branch that is already on GitHub, and returns its link. */
export function createPr({ title, body, base, head }: { title: string; body: string; base: string; head: string }, cwd: string): Promise<GhResult> {
  return gh(['pr', 'create', '--title', title, '--base', base, '--head', head, '--body-file', '-'], cwd, body);
}

/** Runs the user's own `gh`, so we never handle a GitHub token. */
async function gh(args: string[], cwd: string, input = ''): Promise<GhResult> {
  const done = await run('gh', args, input, cwd);
  if (!done.success) return done;
  return done.code === 0 ? { success: true, stdout: done.stdout } : { success: false, message: done.stderr.trim() };
}
