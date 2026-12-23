import { check, describe, isDone, type CheckedItem, type CheckResult, type Person } from './check.js';
import { gitWithoutHooks } from './git.js';
import { createPr, findOpenPr, readDefaultBranch } from './github.js';

export type PrResult =
  | { type: 'opened'; url: string }
  | { type: 'updated'; url: string }
  | { type: 'not done'; missing: CheckedItem[] }
  | Extract<CheckResult, { type: 'not committed' | 'failed' }>;

/** Proves everything again, then uploads exactly the commit that was checked and opens its PR, or updates the open one. */
export async function pr(number: number, person: Person, cwd: string): Promise<PrResult> {
  const checked = await check(number, person, cwd);
  if (checked.type === 'not done') return { type: 'not done', missing: checked.items.filter(({ result }) => !isDone(result)) };
  if (checked.type !== 'all done') return checked;
  const { title, commit, items } = checked;
  const { branch } = checked.workplace;

  // Everything that can fail without uploading comes first.
  const base = await readDefaultBranch(cwd);
  if (!base.success) return { type: 'failed', message: base.message };
  const open = await findOpenPr(branch, cwd);
  if (!open.success) return { type: 'failed', message: open.message };

  // Never forced, so it can't replace work that someone else uploaded.
  const uploaded = await gitWithoutHooks(['push', '--quiet', 'origin', `${commit}:refs/heads/${branch}`], cwd);
  if (!uploaded.success) return { type: 'failed', message: uploaded.message };
  if (open.url !== null) return { type: 'updated', url: open.url };

  const created = await createPr({ title, body: prBody(number, items), base: base.stdout.trim(), head: branch }, cwd);
  if (!created.success) return { type: 'failed', message: `The work was uploaded, but the PR could not be opened: ${created.message}` };
  return { type: 'opened', url: created.stdout.trim() };
}

function prBody(number: number, items: CheckedItem[]): string {
  const done = items.map(({ item: { text, proof }, result }) => {
    const how = proof.type === 'human' ? `a person checks: ${proof.steps}` : `\`${proof.command}\``;
    return `- ${text}\n  Proof: ${how}\n  Result: ${describe(result)}`;
  });
  return `Closes #${number}\n\n## Done\n\n${done.join('\n')}\n`;
}
