import { everLockedBy, lockedBy, stage, type DoneItem, type Ticket } from './contract.js';
import { readAccess, readHistory, readIssue } from './github.js';

type Failed = { type: 'failed'; message: string };
export type Lock = { type: 'locked'; by: string } | { type: 'lock cancelled' } | Failed;

/** For a ticket whose lock is ticked: did someone with write access tick exactly this text? */
export async function checkLock(number: number, ticket: Ticket, cwd: string): Promise<Lock> {
  const history = await readHistory(number, cwd);
  if (!history.success) return { type: 'failed', message: history.message };
  const by = lockedBy(ticket.description, history.edits);
  if (by === null) return { type: 'lock cancelled' };
  const access = await readAccess(by, cwd);
  if (!access.success) return { type: 'failed', message: access.message };
  return access.canWrite ? { type: 'locked', by } : { type: 'lock cancelled' };
}

export type LockedTicket = { type: 'locked'; ticket: Ticket; doneItems: DoneItem[] } | Failed;

/** Everything after clarify starts here, so nothing runs without a valid lock. */
export async function readLockedTicket(number: number, cwd: string): Promise<LockedTicket> {
  const issue = await readIssue(number, cwd);
  if (!issue.success) return { type: 'failed', message: issue.message };
  const { ticket } = issue;
  const now = stage(ticket);
  const lock = now.type === 'ticked' ? await checkLock(number, ticket, cwd) : ({ type: 'lock cancelled' } as const);
  if (lock.type === 'failed') return lock;
  if (now.type !== 'ticked' || lock.type !== 'locked') {
    return { type: 'failed', message: `Issue #${number} is not locked. Run: provendone clarify ${number}` };
  }
  return { type: 'locked', ticket, doneItems: now.doneItems };
}

export type OldLock = { type: 'locked'; doneItems: DoneItem[] } | { type: 'broken lock' } | { type: 'never locked' } | Failed;

/** The lock of a finished issue. Once someone with write access locked it, later edits can break that lock but never hide it. */
export async function readOldLock(number: number, ticket: Ticket, cwd: string): Promise<OldLock> {
  const now = stage(ticket);
  if (now.type === 'ticked') {
    const lock = await checkLock(number, ticket, cwd);
    if (lock.type === 'failed') return lock;
    if (lock.type === 'locked') return { type: 'locked', doneItems: now.doneItems };
  }
  const history = await readHistory(number, cwd);
  if (!history.success) return { type: 'failed', message: history.message };
  for (const by of everLockedBy(history.edits)) {
    const access = await readAccess(by, cwd);
    if (!access.success) return { type: 'failed', message: access.message };
    if (access.canWrite) return { type: 'broken lock' };
  }
  return { type: 'never locked' };
}
