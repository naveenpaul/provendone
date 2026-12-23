import { createHash } from 'node:crypto';
import { z } from 'zod';

const text = z.string().trim().min(1);
const command = text.regex(/^[^`\r\n]+$/);

/** What the agent returns. In the ticket it is Markdown, which people can edit. */
export const Contract = z.strictObject({
  requirements: z.array(z.strictObject({ text, source: z.enum(['human', 'code', 'assumed']) })).min(1),
  outOfScope: z.array(text),
  doneItems: z
    .array(
      z.strictObject({
        text,
        proof: z.discriminatedUnion('type', [
          z.strictObject({ type: z.literal('command'), command }),
          z.strictObject({ type: z.literal('command without limits'), command }),
          z.strictObject({ type: z.literal('human'), steps: text }),
        ]),
      }),
    )
    .min(1),
});
export type Contract = z.infer<typeof Contract>;
export type DoneItem = Contract['doneItems'][number];

export type Ticket = { title: string; description: string };
/** One saved version of the description. */
export type Edit = { editor: string; description: string };

/** What `check` saves under an item after running its command without limits. */
export type SavedResult = { outcome: 'proven' | 'failed'; commit: string };

export type Stage =
  | { type: 'deciding'; open: number }
  | { type: 'needs contract' }
  | { type: 'broken contract'; message: string }
  | { type: 'unlocked' }
  | { type: 'ticked'; doneItems: DoneItem[] }; // Only a lock once `lockedBy` confirms who ticked it.

const DECISIONS = '<!-- provendone:decisions -->';
const CONTRACT = /<!-- provendone:contract (\w+) -->/;
const DONE = /\n## Done when\n([^]*?)(?=\n## |$)/;
const ITEM_BOX = /^([-*] \[)([ xX])(?=\] )/gm;
/** The proof line of an item a person must check, and the commit line `check` adds under it. */
const PERSON_PROOF = /^(\s+Proof: a person checks: .+)(?:\n {2}Check commit: [0-9a-f]{7})?$/gm;
/** The proof line of a command that runs without limits, and the result `check` saves under it. */
const MARK = '(runs without limits, using your logins)';
const MARKED_PROOF = /^(\s+Proof: `[^`\n]+` \(runs without limits, using your logins\))(?:\n {2}Saved result: (?:proven|failed) on commit [0-9a-f]{40})?$/gm;
const LOCK = /(\n## Lock\n[^]*?\n[-*] \[)([ xX])(\] Lock this feature)/;

export function stage({ title, description }: Ticket): Stage {
  const { request, contract } = split(description);
  const open = (request.split(DECISIONS)[1] ?? '').match(/^\s*[-*] \[ \]/gm)?.length ?? 0;
  if (open > 0) return { type: 'deciding', open };
  // A contract written for an older title or request no longer applies.
  if (contract === null || CONTRACT.exec(contract)?.[1] !== requestId(title, request)) return { type: 'needs contract' };

  const items = readDoneItems(contract);
  if (!items.success) return { type: 'broken contract', message: items.message };
  const lock = LOCK.exec(contract);
  if (lock === null) return { type: 'broken contract', message: 'The "Lock this feature" checkbox is missing.' };
  return lock[2] === ' ' ? { type: 'unlocked' } : { type: 'ticked', doneItems: items.items };
}

/**
 * Who locked exactly this text, or null if nobody did. `history` is newest first.
 * Finds the edit that ticked the box. Any change to the agreed text since then cancels the lock, whoever made it.
 */
export function lockedBy(description: string, history: Edit[]): string | null {
  const agreed = agreedText(description);
  let editor: string | null = null;
  for (const edit of history) {
    if (!/[xX]/.test(LOCK.exec(split(edit.description).contract ?? '')?.[2] ?? '')) return editor;
    if (agreedText(edit.description) !== agreed) return null;
    editor = edit.editor;
  }
  return null; // We never saw the box unticked, so we can't tell who ticked it.
}

/** Everyone who ever locked a version of this ticket, even if that lock was cancelled later. `history` is newest first. */
export function everLockedBy(history: Edit[]): string[] {
  return [...new Set(history.map((edit, index) => lockedBy(edit.description, history.slice(index))).filter((by) => by !== null))];
}

/**
 * Who ticked this "Done when" item for exactly this contract and commit, or null if nobody did. `history` is newest first.
 * The version before the tick must already show the commit, so changing the commit line by hand never makes a tick count.
 */
export function itemTickedBy(description: string, history: Edit[], index: number, commit: string): string | null {
  const agreed = agreedText(description);
  let editor: string | null = null;
  for (const edit of history) {
    if (agreedText(edit.description) !== agreed || shownCommit(edit.description, index) !== shortCommit(commit)) return null;
    if (readTicks(edit.description)[index] !== true) return editor;
    editor = edit.editor;
  }
  return null; // We never saw the box unticked, so we can't tell who ticked it.
}

/**
 * The result saved for this item for exactly this contract and commit, and whose account saved it, or null.
 * `history` is newest first. A result from before a contract change never counts, even if the change was undone.
 */
export function savedFor(description: string, history: Edit[], index: number, commit: string): (SavedResult & { by: string }) | null {
  const agreed = agreedText(description);
  const saved = shownResult(description, index);
  if (saved === null || saved.commit !== commit) return null;
  let by: string | null = null;
  for (const edit of history) {
    if (agreedText(edit.description) !== agreed) return null;
    const older = shownResult(edit.description, index);
    if (older?.commit !== saved.commit || older.outcome !== saved.outcome) return by === null ? null : { ...saved, by };
    by = edit.editor;
  }
  return null; // We never saw the issue without it, so we can't tell who saved it.
}

export function withDecisions(description: string, decisions: { instruction: string; why: string }[]): string {
  const request = split(description).request.trimEnd();
  const heading = `\n\n${DECISIONS}\n## To decide\n\nTick to agree. To change one, edit the line, then tick it.\n`;
  const list = decisions.map((d) => `- [ ] ${line(d.instruction)}\n  Why: ${line(d.why)}`).join('\n');
  return `${request}${request.includes(DECISIONS) ? '' : heading}\n${list}\n`;
}

export function withContract({ title, description }: Ticket, contract: Contract): string {
  const request = split(description).request.trimEnd();
  const bullets = (items: string[]) => items.map((item) => `- ${item}`).join('\n');
  const assumed = contract.requirements.filter((r) => r.source === 'assumed').map((r) => line(r.text));
  const known = contract.requirements
    .filter((r) => r.source !== 'assumed')
    .map((r) => line(r.text) + (r.source === 'code' ? ' (from the code)' : ''));
  const done = contract.doneItems.map(({ text, proof }) => {
    return `- [ ] ${line(text)}\n  Proof: ${proofLine(proof)}`;
  });

  return [
    request,
    `<!-- provendone:contract ${requestId(title, request)} -->`,
    ...(known.length === 0 ? [] : [`## What we'll build\n\n${bullets(known)}`]),
    ...(contract.outOfScope.length === 0 ? [] : [`## Not included\n\n${bullets(contract.outOfScope.map(line))}`]),
    `## Done when\n\n${done.join('\n')}`,
    ...(assumed.length === 0 ? [] : [`## Assumptions\n\nNobody asked for these. The agent filled the gaps, and locking accepts them too.\n\n${bullets(assumed)}`]),
    '## Lock\n\nTick this to agree to everything above. Editing anything above cancels it.\n\n- [ ] Lock this feature\n',
  ].join('\n\n');
}

function proofLine(proof: DoneItem['proof']): string {
  switch (proof.type) {
    case 'command':
      return `\`${proof.command}\``;
    case 'command without limits':
      return `\`${proof.command}\` ${MARK}`;
    case 'human':
      return `a person checks: ${line(proof.steps)}`;
  }
}

/** Which "Done when" items are ticked, in order. */
function readTicks(description: string): boolean[] {
  const section = DONE.exec(split(description).contract ?? '')?.[1] ?? '';
  return [...section.matchAll(ITEM_BOX)].map((box) => box[2] !== ' ');
}

/** Ticks exactly these items, and shows the commit under each item a person must check. */
export function withProgress(description: string, ticks: boolean[], commit: string): string {
  const { request, contract } = split(description);
  let index = 0;
  const update = (section: string) =>
    section
      .replace(ITEM_BOX, (_, start: string) => start + (ticks[index++] ? 'x' : ' '))
      .replace(PERSON_PROOF, `$1\n  Check commit: ${shortCommit(commit)}`);
  return request + (contract ?? '').replace(DONE, update);
}

/** Shows this result under one item that runs without limits, or removes the one shown. */
export function withSavedResult(description: string, index: number, saved: SavedResult | null): string {
  const { request, contract } = split(description);
  const shown = saved === null ? '' : `\n  Saved result: ${saved.outcome} on commit ${saved.commit}`;
  let item = 0;
  const update = (section: string) =>
    section
      .split(ITEM_START)
      .map((block) => (/^[-*] /.test(block) && item++ === index ? block.replace(MARKED_PROOF, (_, proof: string) => proof + shown) : block))
      .join('');
  return request + (contract ?? '').replace(DONE, update);
}

function shownResult(description: string, index: number): SavedResult | null {
  const block = doneBlocks(split(description).contract ?? '')[index] ?? '';
  const [, outcome, commit] = /\n {2}Saved result: (proven|failed) on commit ([0-9a-f]{40})\s*$/.exec(block) ?? [];
  if (outcome === undefined || commit === undefined) return null;
  return { outcome: outcome === 'proven' ? 'proven' : 'failed', commit };
}

function shownCommit(description: string, index: number): string | null {
  const block = doneBlocks(split(description).contract ?? '')[index] ?? '';
  return /\n {2}Check commit: ([0-9a-f]{7})\s*$/.exec(block)?.[1] ?? null;
}

/** Always 7 characters. Git's own short form can grow with the repo, which would clear good ticks. */
const shortCommit = (commit: string) => commit.slice(0, 7);

export function withoutLock(description: string): string {
  return unix(description).replace(LOCK, '$1 $3');
}

function split(description: string): { request: string; contract: string | null } {
  const all = unix(description);
  const start = all.search(CONTRACT);
  return start === -1 ? { request: all, contract: null } : { request: all.slice(0, start), contract: all.slice(start) };
}

function requestId(title: string, request: string): string {
  return createHash('sha256').update(JSON.stringify([title, request.trimEnd()])).digest('hex').slice(0, 16);
}

/** Everything a lock agrees to. Ticks, commit lines and saved results inside the contract are progress, not part of the agreement. */
function agreedText(description: string): string {
  const { request, contract } = split(description);
  return request + withoutProgressLines(contract ?? '').replace(/^([-*] )\[[xX]\]/gm, '$1[ ]').trimEnd();
}

const withoutProgressLines = (contract: string) => contract.replace(PERSON_PROOF, '$1').replace(MARKED_PROOF, '$1');

const ITEM_START = /^(?=[-*] )/m;

/** The text of each "Done when" item, in order. */
function doneBlocks(contract: string): string[] {
  const section = DONE.exec(contract)?.[1] ?? '';
  return section.split(ITEM_START).filter((b) => b.trim() !== '');
}

type DoneItems = { success: true; items: DoneItem[] } | { success: false; message: string };

function readDoneItems(contract: string): DoneItems {
  const items: DoneItem[] = [];
  for (const block of doneBlocks(withoutProgressLines(contract))) {
    const item = /^[-*] \[[ xX]\] (.+)\n\s+Proof: (?:`([^`\n]+)`( \(runs without limits, using your logins\))?|a person checks: (.+))\s*$/.exec(block);
    const [, what, command, mark, steps] = item ?? [];
    if (what !== undefined && command !== undefined) items.push({ text: what, proof: { type: mark === undefined ? 'command' : 'command without limits', command } });
    else if (what !== undefined && steps !== undefined) items.push({ text: what, proof: { type: 'human', steps } });
    else return { success: false, message: `This "Done when" item has no proof we can read: ${block.trim().split('\n')[0]}` };
  }
  return items.length > 0 ? { success: true, items } : { success: false, message: 'There are no "Done when" items.' };
}

/** GitHub's editor saves Windows line endings. */
const unix = (value: string) => value.replaceAll('\r\n', '\n');
/** One line, so agent text can't add its own boxes or headings. The zero-width space stops it notifying people. */
const line = (value: string) => value.replace(/\s+/g, ' ').replaceAll('@', '@\u200b');
