import { check, describe, isDone, runOldProofs, type CheckedItem, type CheckResult, type OldProof, type Person } from './check.js';
import { readOldWork, type ChangedTest } from './finished.js';
import { APPROVED } from './gate.js';
import { gitWithoutHooks } from './git.js';
import { createPr, findOpenPr, readDefaultBranch, replacePrBody } from './github.js';
import type { Tell } from './lock.js';

export type PrResult =
  | { type: 'opened' | 'updated'; url: string; changed: ChangedTest[] }
  | { type: 'not done'; missing: CheckedItem[] }
  | { type: 'breaks finished issues'; broken: OldProof[] }
  | Extract<CheckResult, { type: 'not committed' | 'failed' }>;

/** Proves everything again, also for finished issues. Then uploads exactly the commit that was checked and opens its PR, or updates the open one. */
export async function pr(number: number, person: Person, tell: Tell, cwd: string): Promise<PrResult> {
  const checked = await check(number, person, tell, cwd);
  if (checked.type === 'not done') return { type: 'not done', missing: checked.items.filter(({ result }) => !isDone(result)) };
  if (checked.type !== 'all done') return checked;
  const { title, commits, items } = checked;
  const { branch } = checked.workplace;

  const old = await readOldWork(commits, tell, cwd);
  if (old.type === 'failed') return old;
  const { changed } = old;
  const ran = await runOldProofs(old.proofs, commits.work, cwd);
  if (ran.type === 'failed') return ran;
  if (ran.broken.length > 0) return { type: 'breaks finished issues', broken: ran.broken };

  // Everything that can fail without uploading comes first.
  const base = await readDefaultBranch(cwd);
  if (!base.success) return { type: 'failed', message: base.message };
  const open = await findOpenPr(branch, cwd);
  if (!open.success) return { type: 'failed', message: open.message };

  // Never forced, so it can't replace work that someone else uploaded.
  const uploaded = await gitWithoutHooks(['push', '--quiet', 'origin', `${commits.work}:refs/heads/${branch}`], cwd);
  if (!uploaded.success) return { type: 'failed', message: uploaded.message };
  if (open.pr !== null) {
    const body = withChangedTests(open.pr.body, changed);
    const saved = body === open.pr.body ? null : await replacePrBody(open.pr.number, body, cwd);
    if (saved?.success === false) return { type: 'failed', message: `The work was uploaded, but the list of changed tests in the PR could not be updated: ${saved.message}` };
    return { type: 'updated', url: open.pr.url, changed };
  }

  const created = await createPr({ title, body: withChangedTests(prBody(number, items), changed), base: base.stdout.trim(), head: branch }, cwd);
  if (!created.success) return { type: 'failed', message: `The work was uploaded, but the PR could not be opened: ${created.message}` };
  return { type: 'opened', url: created.stdout.trim(), changed };
}

function prBody(number: number, items: CheckedItem[]): string {
  const done = items.map(({ item: { text, proof }, result }) => {
    const how = proof.type === 'human' ? `a person checks: ${proof.steps}` : `\`${proof.command}\``;
    return `- ${text}\n  Proof: ${how}\n  Result: ${describe(result)}`;
  });
  return `Closes #${number}\n\n## Done\n\n${done.join('\n')}\n`;
}

const LIST_START = '<!-- provendone:changed-tests -->';
const LIST_END = '<!-- provendone:changed-tests-end -->';

/** Puts the current list of changed tests in a PR's description, in place of an older list. Everything else stays as it is. */
function withChangedTests(body: string, changed: ChangedTest[]): string {
  const list = changed.map(({ file, change, issues }) => {
    const name = file.replace(/[`<\p{Cc}]/gu, '?'); // A file name can't end the list or the code marks around it.
    return `- \`${name}\` was ${change}. Finished issue: ${issues.map((issue) => `#${issue}`).join(', ')}`;
  });
  const section = changed.length === 0 ? '' : `${LIST_START}
## Changed tests of finished issues

Merging waits until someone with write access adds the label \`${APPROVED}\`. After a newer commit, remove the label and add it again.

${list.join('\n')}
${LIST_END}`;
  const start = body.indexOf(LIST_START);
  const end = body.indexOf(LIST_END, start);
  if (start !== -1 && end !== -1) return body.slice(0, start) + section + body.slice(end + LIST_END.length);
  return section === '' ? body : `${body.trimEnd()}\n\n${section}\n`;
}
