import { z } from 'zod';
import { sameText, type Ticket } from './contract.js';
import type { TextEdit, TitleEdit } from './history.js';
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

/** Replaces the title and description, unless someone edited the issue since we read it. */
export async function replaceTicket(number: number, before: Ticket, after: Ticket, cwd: string): Promise<GhResult> {
  const latest = await readIssue(number, cwd);
  if (!latest.success) return latest;
  if (latest.ticket.title !== before.title || !sameText(latest.ticket.description, before.description)) {
    return { success: false, message: `Issue #${number} was edited while this was running. Run it again.` };
  }
  const title = after.title === before.title ? [] : ['--title', after.title];
  return gh(['issue', 'edit', String(number), ...title, '--body-file', '-'], cwd, after.description);
}

const Person = z.object({ login: z.string() }).nullable();
const SavedText = z.object({ editor: Person, editedAt: z.string(), deletedAt: z.string().nullable(), diff: z.string().nullable() });
const SavedTitle = z.object({ actor: Person, createdAt: z.string(), previousTitle: z.string(), currentTitle: z.string() });

export type TextEditsResult = { success: true; edits: TextEdit[] } | { success: false; message: string };
export type TitleEditsResult = { success: true; edits: TitleEdit[] } | { success: false; message: string };

/** Saved versions of the description, oldest first. GitHub's `diff` field holds the full text, until someone deletes that version. */
export async function readTextEdits(number: number, cwd: string): Promise<TextEditsResult> {
  const history = await readIssueList(number, 'userContentEdits', 'first: 100', 'editor { login } editedAt deletedAt diff', cwd);
  if (!history.success) return { success: false, message: `Could not read the history of issue #${number}: ${history.message}` };
  const edits = parseLines(SavedText, history.stdout).reverse().map(({ editor, editedAt, deletedAt, diff }) => (
    { type: 'text' as const, at: editedAt, editor: editor?.login ?? null, description: deletedAt === null ? diff : null }));
  return { success: true, edits };
}

/** Every change of the title, oldest first. */
export async function readTitleEdits(number: number, cwd: string): Promise<TitleEditsResult> {
  const fields = '... on RenamedTitleEvent { actor { login } createdAt previousTitle currentTitle }';
  const history = await readIssueList(number, 'timelineItems', 'first: 100, itemTypes: [RENAMED_TITLE_EVENT]', fields, cwd);
  if (!history.success) return { success: false, message: `Could not read the title history of issue #${number}: ${history.message}` };
  const edits = parseLines(SavedTitle, history.stdout).map(({ actor, createdAt, previousTitle, currentTitle }) => (
    { type: 'title' as const, at: createdAt, editor: actor?.login ?? null, from: previousTitle, to: currentTitle }));
  return { success: true, edits };
}

/** Every entry of one of an issue's lists, one JSON value per line. */
function readIssueList(number: number, list: string, options: string, fields: string, cwd: string): Promise<GhResult> {
  const query = `query($owner: String!, $name: String!, $number: Int!, $endCursor: String) {
    repository(owner: $owner, name: $name) { issue(number: $number) {
      ${list}(${options}, after: $endCursor) { nodes { ${fields} } pageInfo { hasNextPage endCursor } } } } }`;
  return gh(['api', 'graphql', '--paginate', '-F', 'owner={owner}', '-F', 'name={repo}', '-F', `number=${number}`, '-f', `query=${query}`,
    '--jq', `.data.repository.issue.${list}.nodes[]`], cwd);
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

const OpenPrs = z.array(z.object({ number: z.number(), url: z.string(), isCrossRepository: z.boolean(), body: z.string() }));

export type OpenPr = { number: number; url: string; body: string };
export type OpenPrResult = { success: true; pr: OpenPr | null } | { success: false; message: string };

/** The open PR of this repo's own branch. A fork can have a branch with the same name, so its PRs don't count. */
export async function findOpenPr(branch: string, cwd: string): Promise<OpenPrResult> {
  const list = await gh(['pr', 'list', '--head', branch, '--state', 'open', '--json', 'number,url,isCrossRepository,body'], cwd);
  if (!list.success) return { success: false, message: `Could not look for an open PR: ${list.message}` };
  const own = OpenPrs.parse(JSON.parse(list.stdout)).find((pr) => !pr.isCrossRepository);
  return { success: true, pr: own ?? null };
}

const Labels = z.object({ nodes: z.array(z.object({ name: z.string() })) }).nullable();
/** Oldest first, like GitHub's timeline. */
const LabelEvents = z.object({
  nodes: z.array(z.object({ createdAt: z.string(), actor: z.object({ login: z.string() }).nullable(), label: z.object({ name: z.string() }) })),
});
const LABEL_FIELDS = `labels(first: 100) { nodes { name } }
      labelEvents: timelineItems(last: 100, itemTypes: [LABELED_EVENT]) { nodes { ... on LabeledEvent { createdAt actor { login } label { name } } } }`;

const PrData = z.object({
  data: z.object({
    repository: z.object({
      nameWithOwner: z.string(),
      pullRequest: z.object({
        closingIssuesReferences: z.object({
          nodes: z.array(z.object({ number: z.number(), repository: z.object({ nameWithOwner: z.string() }) })),
        }),
        headRefName: z.string(),
        headRepository: z.object({ nameWithOwner: z.string() }).nullable(),
        labels: Labels,
        labelEvents: LabelEvents,
      }),
    }),
  }),
});

export type LinkedIssue = { number: number; repo: string; inThisRepo: boolean };
export type Added = { by: string; at: Date };
/** `added` is null when GitHub no longer shows who added the label. */
export type Label = { name: string; added: Added | null };
/** The branch a PR comes from. `repo` is null when that repo was deleted. */
export type Source = { repo: string | null; branch: string };
export type PrDataResult = { success: true; issues: LinkedIssue[]; labels: Label[]; source: Source } | { success: false; message: string };

/** The issues GitHub will close with this PR, and the labels it has now. */
export async function readPr(number: number, cwd: string): Promise<PrDataResult> {
  const query = `query($owner: String!, $name: String!, $number: Int!) {
    repository(owner: $owner, name: $name) { nameWithOwner pullRequest(number: $number) {
      closingIssuesReferences(first: 100) { nodes { number repository { nameWithOwner } } }
      headRefName headRepository { nameWithOwner }
      ${LABEL_FIELDS} } } }`;
  const args = ['api', 'graphql', '-F', 'owner={owner}', '-F', 'name={repo}', '-F', `number=${number}`, '-f', `query=${query}`];
  const read = await gh(args, cwd);
  if (!read.success) return { success: false, message: `Could not read PR #${number}: ${read.message}` };
  const { nameWithOwner, pullRequest } = PrData.parse(JSON.parse(read.stdout)).data.repository;
  const issues = pullRequest.closingIssuesReferences.nodes.map((issue) => {
    const repo = issue.repository.nameWithOwner;
    return { number: issue.number, repo, inThisRepo: repo === nameWithOwner };
  });
  const source = { repo: pullRequest.headRepository?.nameWithOwner ?? null, branch: pullRequest.headRefName };
  return { success: true, issues, labels: toLabels(pullRequest.labels, pullRequest.labelEvents), source };
}

function toLabels(labels: z.infer<typeof Labels>, events: z.infer<typeof LabelEvents>): Label[] {
  return (labels?.nodes ?? []).map(({ name }) => {
    const event = events.nodes.findLast(({ label }) => label.name === name); // The last one put the label there.
    return { name, added: event?.actor ? { by: event.actor.login, at: new Date(event.createdAt) } : null };
  });
}

export type TrustedLabelResult = { success: true; added: Added | null } | { success: false; message: string };

/** Who added this label and when. Null if it isn't there, or if someone without write access added it. */
export async function findTrustedLabel(labels: Label[], name: string, cwd: string): Promise<TrustedLabelResult> {
  const added = labels.find((label) => label.name === name)?.added ?? null;
  if (added === null) return { success: true, added };
  const access = await readAccess(added.by, cwd);
  return access.success ? { success: true, added: access.canWrite ? added : null } : access;
}

const Pushes = z.array(z.object({ after: z.string(), timestamp: z.string() }));

export type PushedResult = { success: true; at: Date | null } | { success: false; message: string };

/** When this commit last became the latest one of its branch, from GitHub's own records. A date inside a commit can be made up. */
export async function readPushedAt({ repo, branch }: Source, commit: string, cwd: string): Promise<PushedResult> {
  if (repo === null) return { success: true, at: null };
  const pushes = await gh(['api', '-X', 'GET', `repos/${repo}/activity`, '-f', `ref=refs/heads/${branch}`, '-f', 'per_page=100'], cwd); // Newest first.
  if (!pushes.success) return { success: false, message: `Could not read when commit ${commit} was uploaded: ${pushes.message}` };
  const push = Pushes.parse(JSON.parse(pushes.stdout)).find(({ after }) => after === commit);
  return { success: true, at: push === undefined ? null : new Date(push.timestamp) };
}

const ClosingPr = z.object({ number: z.number(), merged: z.boolean(), repository: z.object({ nameWithOwner: z.string() }) });
const ClosedIssue = z.object({
  repo: z.string(),
  number: z.number(),
  title: z.string(),
  body: z.string(),
  stateReason: z.string().nullable(),
  labels: Labels,
  labelEvents: LabelEvents,
  closedEvents: z.object({
    nodes: z.array(z.object({
      closer: z.discriminatedUnion('__typename', [
        ClosingPr.extend({ __typename: z.literal('PullRequest') }),
        z.object({ __typename: z.literal('Commit'), associatedPullRequests: z.object({ nodes: z.array(ClosingPr) }).nullable() }),
        z.object({ __typename: z.literal('ProjectV2') }),
      ]).nullable(),
    })),
  }),
});

/** An issue that is closed as completed, and the merged PR that closed it. */
export type FinishedIssue = { number: number; ticket: Ticket; labels: Label[]; pr: number };
export type FinishedIssuesResult = { success: true; finished: FinishedIssue[] } | { success: false; message: string };

export async function readFinishedIssues(cwd: string): Promise<FinishedIssuesResult> {
  const pr = 'number merged repository { nameWithOwner }';
  const query = `query($owner: String!, $name: String!, $endCursor: String) {
    repository(owner: $owner, name: $name) { nameWithOwner issues(first: 50, states: CLOSED, after: $endCursor) { nodes {
      number title body stateReason
      ${LABEL_FIELDS}
      closedEvents: timelineItems(last: 1, itemTypes: [CLOSED_EVENT]) { nodes { ... on ClosedEvent { closer { __typename
        ... on PullRequest { ${pr} }
        ... on Commit { associatedPullRequests(first: 10) { nodes { ${pr} } } } } } } }
    } pageInfo { hasNextPage endCursor } } } }`;
  const args = ['api', 'graphql', '--paginate', '-F', 'owner={owner}', '-F', 'name={repo}', '-f', `query=${query}`,
    '--jq', '.data.repository | .nameWithOwner as $repo | .issues.nodes[] | . + {repo: $repo}'];
  const read = await gh(args, cwd);
  if (!read.success) return { success: false, message: `Could not read the finished issues: ${read.message}` };
  const finished = parseLines(ClosedIssue, read.stdout).flatMap(({ repo, number, title, body, stateReason, labels, labelEvents, closedEvents }) => {
    const closer = closedEvents.nodes[0]?.closer ?? null;
    // GitHub can name the commit that closed the issue instead of the PR that brought it in.
    const prs = closer?.__typename === 'PullRequest' ? [closer] : closer?.__typename === 'Commit' ? (closer.associatedPullRequests?.nodes ?? []) : [];
    const merged = prs.find((pr) => pr.merged && pr.repository.nameWithOwner === repo);
    if (stateReason !== 'COMPLETED' || merged === undefined) return [];
    return [{ number, ticket: { title, description: body }, labels: toLabels(labels, labelEvents), pr: merged.number }];
  });
  return { success: true, finished };
}

export type PrFilesResult = { success: true; files: string[] } | { success: false; message: string };

/** The files a PR added or changed, under their new names. */
export async function readPrFiles(number: number, cwd: string): Promise<PrFilesResult> {
  const args = ['api', '--paginate', `repos/{owner}/{repo}/pulls/${number}/files?per_page=100`, '--jq', '.[] | select(.status != "removed") | .filename | @json'];
  const read = await gh(args, cwd);
  if (!read.success) return { success: false, message: `Could not read the files of PR #${number}: ${read.message}` };
  return { success: true, files: parseLines(z.string(), read.stdout) };
}

/** Opens a PR for a branch that is already on GitHub, and returns its link. */
export function createPr({ title, body, base, head }: { title: string; body: string; base: string; head: string }, cwd: string): Promise<GhResult> {
  return gh(['pr', 'create', '--title', title, '--base', base, '--head', head, '--body-file', '-'], cwd, body);
}

export function replacePrBody(number: number, body: string, cwd: string): Promise<GhResult> {
  return gh(['api', '-X', 'PATCH', `repos/{owner}/{repo}/pulls/${number}`, '--input', '-'], cwd, JSON.stringify({ body }));
}

/** What `gh` prints for a list: one JSON value per line. */
function parseLines<T>(schema: z.ZodType<T>, stdout: string): T[] {
  return stdout.split('\n').filter((line) => line !== '').map((line) => schema.parse(JSON.parse(line)));
}

/** Runs the user's own `gh`, so we never handle a GitHub token. */
async function gh(args: string[], cwd: string, input = ''): Promise<GhResult> {
  const done = await run('gh', args, input, cwd);
  if (!done.success) return done;
  return done.code === 0 ? { success: true, stdout: done.stdout } : { success: false, message: done.stderr.trim() };
}
