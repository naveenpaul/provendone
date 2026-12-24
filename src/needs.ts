import { run } from './run.js';

export const COMMANDS = ['clarify', 'build', 'check', 'pr', 'gate'] as const;
export type Command = (typeof COMMANDS)[number];

export const NO_WINDOWS = `Windows isn't supported yet. Use WSL, which runs Linux inside Windows: https://learn.microsoft.com/windows/wsl/install`;

/** Everything this command uses that is missing or too old on this computer, and how to get it. Must also load in an old Node. */
export async function findMissing(command: Command): Promise<string[]> {
  const usesClaude = command === 'clarify' || command === 'build';
  const usesLimits = command !== 'clarify';
  const found = await Promise.all([
    checkNode(),
    checkGit(),
    checkProgram('gh', '--version', 'GitHub\'s command-line tool, gh, is missing. Get it from https://cli.github.com'),
    ...(usesClaude ? [checkClaude(command)] : []),
    ...(usesLimits && process.platform === 'linux' ? [
      checkProgram('bwrap', '--version', fromPackages('bubblewrap')),
      checkProgram('socat', '-V', fromPackages('socat')),
      checkProgram('rg', '--version', fromPackages('ripgrep')),
    ] : []),
  ]);
  return found.filter((problem) => problem !== null);
}

const fromPackages = (name: string) => `${name} is missing. Get it from your system's packages, for example: sudo apt-get install ${name}`;

/** What is wrong, or null. */
type Problem = string | null;

function checkNode(): Problem {
  const { node } = process.versions;
  return Number.parseInt(node, 10) >= 20 ? null : `Node 20 or newer is needed. You have ${node}. Get it from https://nodejs.org`;
}

async function checkGit(): Promise<Problem> {
  const version = await run('git', ['--version'], '', process.cwd());
  // A Mac without git has a stand-in that starts, but only says that the developer tools are missing.
  const isStandIn = version.success && version.code !== 0 && /xcode-select|xcrun/.test(version.stderr);
  return version.success && !isStandIn ? null : 'Git is missing. Get it from https://git-scm.com/downloads';
}

async function checkProgram(program: string, versionOption: string, missing: string): Promise<Problem> {
  const started = await run(program, [versionOption], '', process.cwd());
  return started.success ? null : missing;
}

/** The version the build's limits were tested on. An older one could silently ignore a setting it doesn't know. */
const SANDBOX_TESTED = [2, 1, 357] as const;

async function checkClaude(command: 'clarify' | 'build'): Promise<Problem> {
  const version = await run('claude', ['--version'], '', process.cwd());
  if (!version.success) return 'Claude Code is missing. Get it from https://claude.com/claude-code';
  if (command === 'clarify') return null;
  const [major = 0, minor = 0, patch = 0] = (version.stdout.match(/\d+/g) ?? []).map(Number);
  const [a, b, c] = SANDBOX_TESTED;
  if (major > a || (major === a && (minor > b || (minor === b && patch >= c)))) return null;
  return `Claude Code ${SANDBOX_TESTED.join('.')} or newer is needed to limit what the agent can do. You have ${version.stdout.trim() || 'an unknown version'}. Update it with: claude update`;
}
