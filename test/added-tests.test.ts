import assert from 'node:assert/strict';
import { test } from 'node:test';
import { onlyAddsTests } from '../src/added-tests.js';

const one = (name: string) => `test('${name}', () => {\n  check('${name}');\n});\n`;
const inGroup = (...tests: string[]) => `describe('all', () => {\n${tests.map((text) => text.replace(/^(?=.)/gm, '  ')).join('\n')}});\n`;
const START = `import { check } from './check.js';\n\n`;
const OLD = `${START}${one('a')}\n${one('b')}`;

test('new tests next to the old ones are only additions', () => {
  const added: [string, string][] = [
    [OLD, `${OLD}\n${one('new')}`],
    [OLD, `${OLD}\n// Why this matters.\n${one('new')}\ntest('short', () => check('short'));\n`],
    [OLD, `${START}${one('a')}\n${one('new')}\n${one('b')}`],
    [OLD, `${START}${one('new')}\n${one('a')}\n${one('b')}`],
    [inGroup(one('a'), one('b')), inGroup(one('a'), one('b'), one('new'))],
    [inGroup(one('a'), one('b')), inGroup(one('a'), one('new'), one('b'))],
  ];
  for (const [before, after] of added) assert.equal(onlyAddsTests(before, after), true, after);
});

test('anything else counts as a change to the old tests', () => {
  const nested = `test('a', () => {\n  each(() => {\n    check();\n  });\n});\n`;
  const text = `test('a', () => {\n  const file = \`\ntest('x', () => {\n});\n\`;\n});\n`;
  const changed: [string, string][] = [
    [OLD, OLD], // Something else about the file changed.
    [OLD, OLD.replace("check('a')", "check('A')")],
    [OLD, `${START}${one('a')}`],
    [OLD, `${START}${one('b')}\n${one('a')}`],
    [OLD, OLD.replace("test('a'", "test.skip('a'")],
    [OLD, OLD.replace("  check('a')", "  return;\n  check('a')")],
    [OLD, `process.exit(0);\n${OLD}`],
    [OLD, `${OLD}\nprocess.exit(0);\n`],
    [OLD, `${OLD}\n${one('new').replace('test(', 'test.only(')}`],
    [OLD, `${OLD}\n${inGroup(one('new').replace('test(', 'test.only('))}`],
    [OLD, `${OLD}\n/*\n${one('new')}`],
    [nested, nested.replace('  });\n', `  });\n  test('new', () => {\n  });\n`)], // Inside an old test.
    [text, text.replace('});\n`', `});\n${one('new')}\``)], // Inside text that looks like a test.
  ];
  for (const [before, after] of changed) assert.equal(onlyAddsTests(before, after), false, after);
});
