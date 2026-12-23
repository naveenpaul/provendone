const TEST = /^\s*(?:test|it|describe|suite)\(/;
const GROUP = /^\s*(?:describe|suite)\(/;
/** The last line of a test, such as `});` or `}, 5000);`. */
const TEST_END = /^\s*\}?(?:, \w+)?\);?\s*$/;
const BLANK = /^\s*$/;

/**
 * Whether a test file changed only by adding whole new tests next to the old ones.
 * It reads JavaScript tests by their indentation. Anything it isn't sure about counts as a change to the old tests.
 */
export function onlyAddsTests(before: string, after: string): boolean {
  if (before === after) return false; // Something the text doesn't show, such as the file type.
  const old = before.split('\n');
  const now = after.split('\n');
  let at = 0;
  for (let index = 0; index <= old.length; index++) { // One step past the last old line, for tests added at the end.
    while (at < now.length && now[at] !== old[index]) {
      const added = readNewTest(now, at);
      if (added === null || !isBetweenTests(old, index, added.indent)) return false;
      at = added.end;
      while (at < now.length && now[at] !== old[index] && BLANK.test(now[at] ?? '')) at++;
    }
    if (index < old.length && at >= now.length) return false; // An old line is gone.
    at++;
  }
  return true;
}

/** Reads one whole test, with the blank lines and comments above it. `end` is the line after it. */
function readNewTest(lines: string[], start: number): { indent: number; end: number } | null {
  let first = start;
  while (first < lines.length && /^\s*(\/\/.*)?$/.test(lines[first] ?? '')) first++;
  const opening = lines[first] ?? '';
  if (!TEST.test(opening)) return null;
  const indent = indentOf(opening);
  let last = first;
  if (!endsOnSameLine(opening)) {
    do last++;
    while (last < lines.length && (BLANK.test(lines[last] ?? '') || indentOf(lines[last] ?? '') > indent));
    const closing = lines[last] ?? '';
    if (!TEST_END.test(closing) || indentOf(closing) !== indent) return null;
  }
  // "only" makes some test runners skip every other test.
  if (/\.only\b|\bonly:/.test(lines.slice(first, last + 1).join('\n'))) return null;
  return { indent, end: last + 1 };
}

/** Whether a test with this indentation can go before this old line without ending up inside an old test. */
function isBetweenTests(old: string[], index: number, indent: number): boolean {
  const above = old.slice(0, index).filter((line) => !BLANK.test(line));
  const previous = above.at(-1);
  const next = old.slice(index).find((line) => !BLANK.test(line));
  const afterTest = previous !== undefined && indentOf(previous) === indent && (TEST_END.test(previous) || (TEST.test(previous) && endsOnSameLine(previous)));
  const beforeTest = next !== undefined && indentOf(next) === indent && TEST.test(next);
  const around = above.findLast((line) => indentOf(line) < indent);
  const inGroup = around === undefined ? indent === 0 : GROUP.test(around);
  const inText = above.join('\n').split('`').length % 2 === 0; // An open backtick: text that may only look like a test.
  return (afterTest || beforeTest) && inGroup && !inText;
}

const endsOnSameLine = (line: string) => /\);?\s*$/.test(line);
const indentOf = (line: string) => line.length - line.trimStart().length;
