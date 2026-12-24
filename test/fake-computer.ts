// Loaded before the CLI in tests, so this computer looks like another one.
Object.defineProperty(process, 'platform', { value: process.env['PROVENDONE_TEST_PLATFORM'] });
Object.defineProperty(process.versions, 'node', { value: process.env['PROVENDONE_TEST_NODE'] });
