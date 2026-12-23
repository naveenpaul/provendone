import { lockBox, sameText, stage, type DoneItem, type Edit, type Ticket } from './contract.js';
import { readAccess, readIssue, readTextEdits, readTitleEdits } from './github.js';
import { findLock } from './history.js';

export const RETIRED = 'retired';

type Failed = { type: 'failed'; message: string };
/** Shows the person at the terminal something they should know, whatever the result will be. */
export type Tell = (message: string) => void;

/** What the issue shows now. `uncountedTickBy` is who last ticked or unticked an item beside an outsider's changes. */
export type Shows = { type: 'locked text' } | SomethingElse;
type SomethingElse = { type: 'something else'; ticket: Ticket; uncountedTickBy: string | null };
/** `ticket` is the exact locked text, whatever the issue shows. `counted` is the history that counts for its ticks and saved results. */
export type Locked = { type: 'locked'; by: string; ticket: Ticket; doneItems: DoneItem[]; counted: Edit[]; shows: Shows };
export type Lock = Locked | { type: 'never locked' } | { type: 'lock cancelled' } | { type: 'locked text deleted' } | Failed;

/** The lock of an issue that shows `ticket` now. Only people who have write access now can affect it. */
export async function readLock(number: number, ticket: Ticket, cwd: string): Promise<Lock> {
  const texts = await readTextEdits(number, cwd);
  if (!texts.success) return { type: 'failed', message: texts.message };
  if (texts.edits.every(({ description }) => description !== null && lockBox(description) !== 'ticked')) return { type: 'never locked' };
  const titles = await readTitleEdits(number, cwd);
  if (!titles.success) return { type: 'failed', message: titles.message };

  const writers = new Set<string>();
  for (const editor of new Set([...texts.edits, ...titles.edits].map((edit) => edit.editor))) {
    if (editor === null) continue;
    const access = await readAccess(editor, cwd);
    if (!access.success) return { type: 'failed', message: access.message };
    if (access.canWrite) writers.add(editor);
  }

  const lock = findLock(ticket.title, texts.edits, titles.edits, writers);
  if (lock.type !== 'locked') return lock;
  const { by, counted, uncountedTickBy } = lock;
  const now = stage(lock.ticket);
  if (now.type !== 'ticked') return { type: 'lock cancelled' }; // The contract doesn't fit its title or request, or can't be read.
  const { doneItems } = now;
  return ticket.title === lock.ticket.title && sameText(ticket.description, lock.ticket.description)
    ? { type: 'locked', by, ticket, doneItems, counted, shows: { type: 'locked text' } }
    : { type: 'locked', by, ticket: lock.ticket, doneItems, counted, shows: { type: 'something else', ticket, uncountedTickBy } };
}

/** Everything after clarify starts here, so nothing runs without a valid lock. */
export async function readLockedTicket(number: number, cwd: string): Promise<Locked | Failed> {
  const issue = await readIssue(number, cwd);
  if (!issue.success) return { type: 'failed', message: issue.message };
  const lock = await readLock(number, issue.ticket, cwd);
  switch (lock.type) {
    case 'failed':
    case 'locked':
      return lock;
    case 'locked text deleted':
      return { type: 'failed', message: deletedText(number, 'open') };
    case 'never locked':
    case 'lock cancelled':
      return { type: 'failed', message: `Issue #${number} is not locked. Run: provendone clarify ${number}` };
  }
}

export function describeDifference(number: number, { uncountedTickBy }: SomethingElse): string {
  const difference = `Issue #${number} shows something different from its locked text, because someone without write access edited it. Only the locked text counts.`;
  if (uncountedTickBy === null) return difference;
  return `${difference}\n${uncountedTickBy} ticked or unticked an item beside those changes, so that doesn't count. The locked text must be put back before the item is ticked again. "provendone check ${number}" puts it back.`;
}

export function deletedText(number: number, issue: 'open' | 'finished'): string {
  return `The locked text of ${issue === 'finished' ? 'finished ' : ''}issue #${number} can't be read, because it was deleted from the issue's edit history. None of its proofs were run.
Someone with write access must read what issue #${number} shows now, then untick "Lock this feature" and tick it again${issue === 'finished' ? `, or add the label "${RETIRED}" to it` : ''}.`;
}
