import { agreedText, lockBox, sameText, type Edit, type Ticket } from './contract.js';

/** A saved version of the description. `editor` is null when GitHub no longer shows who made it, and `description` when it was deleted. */
export type TextEdit = { type: 'text'; at: string; editor: string | null; description: string | null };
export type TitleEdit = { type: 'title'; at: string; editor: string | null; from: string; to: string };

type State =
  | { type: 'never locked' }
  | { type: 'lock cancelled' }
  | { type: 'locked text deleted' } // A deleted version was the lock, or could have cancelled it.
  | { type: 'locked'; by: string; ticket: Ticket; uncountedTickBy: string | null };
/** `counted` holds the versions that can show who ticked an item or saved a result, newest first. */
export type FoundLock = Exclude<State, { type: 'locked' }> | (Locked & { counted: Edit[] });

type Locked = Extract<State, { type: 'locked' }>;
type Shown = { title: string; description: string | null };

/**
 * Follows an issue from its first version to now, and finds the text that is locked. Edits are oldest first.
 * Once it is locked, only edits by `writers` matter. Their ticks don't count while the issue shows anyone else's changes.
 */
export function findLock(titleNow: string, texts: TextEdit[], titles: TitleEdit[], writers: Set<string>): FoundLock {
  const [first, ...later] = texts;
  if (first === undefined) return { type: 'never locked' };
  let state: State = { type: 'never locked' };
  let shown: Shown = { title: titles[0]?.from ?? titleNow, description: first.description };
  let counted = first.description === null ? [] : [{ editor: first.editor, description: first.description }];
  let mayHaveLock = first.description === null || lockBox(first.description) !== 'missing';

  // The sort keeps the order of edits made at the same time.
  for (const edit of [...titles, ...later].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))) {
    const writer = edit.editor !== null && writers.has(edit.editor) ? edit.editor : null;
    const before = shown;
    // Nobody is named for what the issue showed when a lock ended, so an outsider's tick never passes to the next editor.
    const unnamed = before.description === null ? [] : [{ editor: null, description: before.description }];

    if (edit.type === 'title') {
      shown = { ...before, title: edit.to };
      if (writer !== null && state.type === 'locked' && edit.to !== state.ticket.title) {
        state = { type: 'lock cancelled' };
        counted = [...unnamed, ...counted];
      }
    } else {
      const { editor, description } = edit;
      shown = { ...before, description };
      const version = description === null ? [] : [{ editor, description }];
      if (state.type !== 'locked') {
        if (writer !== null) state = withoutLockBefore(state, before, description, writer, mayHaveLock);
        counted = description === null ? [] : [...version, ...counted];
      } else if (writer !== null) {
        const lock: Locked = state;
        const effect = effectOnLock(lock.ticket, before, description);
        switch (effect.type) {
          case 'no change':
            break;
          case 'progress':
            state = { ...lock, ticket: { ...lock.ticket, description: effect.description } };
            counted = [...version, ...counted];
            break;
          case 'uncounted progress':
            state = { ...lock, uncountedTickBy: writer };
            break;
          case 'new lock':
            state = { type: 'locked', by: writer, ticket: { title: before.title, description: effect.description }, uncountedTickBy: null };
            counted = [...version, ...unnamed, ...counted];
            break;
          case 'cancelled':
            state = { type: 'lock cancelled' };
            counted = [...version, ...unnamed, ...counted];
            break;
          case 'unknown':
            state = { type: 'locked text deleted' };
            counted = [];
            break;
        }
      }
      mayHaveLock ||= description === null || lockBox(description) !== 'missing';
    }
    if (state.type === 'locked' && shows(shown, state.ticket)) state = { ...state, uncountedTickBy: null };
  }
  return state.type === 'locked' ? { ...state, counted } : state;
}

/** The state after someone with write access edits the text of an issue that has no lock we can read. */
function withoutLockBefore(state: State, before: Shown, after: string | null, writer: string, mayHaveLock: boolean): State {
  if (after === null) return mayHaveLock ? { type: 'locked text deleted' } : state;
  if (lockBox(after) !== 'ticked') return state.type === 'locked text deleted' ? { type: 'lock cancelled' } : state;
  if (before.description === null) return { type: 'locked text deleted' }; // We can't tell who ticked it.
  if (lockBox(before.description) === 'ticked') return state;
  return { type: 'locked', by: writer, ticket: { title: before.title, description: after }, uncountedTickBy: null };
}

type Effect = { type: 'progress' | 'new lock'; description: string } | { type: 'uncounted progress' | 'no change' | 'cancelled' | 'unknown' };

/** What a text edit by someone with write access does to a lock. */
function effectOnLock(locked: Ticket, before: Shown, after: string | null): Effect {
  if (after === null) return { type: 'unknown' };
  const box = lockBox(after);
  const showsAgreed = box === 'ticked' && agreedText(after) === agreedText(locked.description);
  if (showsAgreed && shows(before, locked)) return { type: 'progress', description: after };
  if (before.description !== null && lockBox(before.description) === box && agreedText(before.description) === agreedText(after)) return { type: 'uncounted progress' };
  if (showsAgreed) return { type: 'no change' }; // They put the locked text back.
  if (before.description === null) return { type: 'unknown' };
  return lockBox(before.description) !== 'ticked' && box === 'ticked' ? { type: 'new lock', description: after } : { type: 'cancelled' };
}

const shows = ({ title, description }: Shown, locked: Ticket) => title === locked.title && description !== null && sameText(description, locked.description);
