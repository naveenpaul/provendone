// Loaded before the CLI in tests, so what the test types counts as typed in a terminal.
for (const stream of [process.stdin, process.stdout]) Object.defineProperty(stream, 'isTTY', { value: true });
