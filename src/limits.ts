import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SandboxManager } from '@anthropic-ai/sandbox-runtime'; // The sandbox inside Claude Code, so proofs get the build's limits.
import { run, type Run } from './run.js';

export const REGISTRY = 'registry.npmjs.org';
/** Node may be installed in the home folder, which is otherwise hidden. */
export const NODE_FOLDER = dirname(dirname(process.execPath));

/** On Linux the sandbox starts a helper from its own package, which may also be in the home folder. */
const SANDBOX_FOLDER = dirname(dirname(fileURLToPath(import.meta.resolve('@anthropic-ai/sandbox-runtime'))));

/** Only what programs need to run, so no token in the environment gets through. The usual caches are in the home folder. */
export function limitedEnv(caches: string): NodeJS.ProcessEnv {
  const kept = Object.entries(process.env).filter(([name]) => /^(PATH|HOME|USER|SHELL|LANG|LC_\w+|TERM)$/.test(name));
  return {
    ...Object.fromEntries(kept),
    npm_config_cache: join(caches, 'npm'),
    npm_config_store_dir: join(caches, 'pnpm'),
  };
}

/** Read before `runLimited` changes it. */
const OWN_ENV = { ...process.env };

/** A temporary folder that commands may change, with a copy of the repo inside. */
export type Place = { folder: string; repo: string };

export type LimitsResult = { success: true } | { success: false; message: string };

/** Call `turnOffLimits` afterwards, even if this fails. */
export async function turnOnLimits(place: Place): Promise<LimitsResult> {
  try {
    await SandboxManager.initialize({
      network: { allowedDomains: [REGISTRY], deniedDomains: [], strictAllowlist: true },
      filesystem: { denyRead: ['~'], allowRead: [], allowWrite: [], denyWrite: [] },
    });
  } catch (error) {
    return { success: false, message: reason(error) };
  }
  // It can look ready and still be refused by the system, which would make every proof seem to fail.
  const trial = await runLimited('true', place);
  if (!trial.success) return trial;
  return trial.code === 0 ? { success: true } : { success: false, message: trial.stderr.trim() || 'A test command could not run.' };
}

export async function turnOffLimits(): Promise<void> {
  await SandboxManager.reset();
}

/** The sandbox reads its settings from this process, so commands that run side by side are prepared one after another. */
let lastPrepared: Promise<unknown> = Promise.resolve();

/** Runs a shell command in the copy of the repo. It can only change that place, except its `.git`. */
export async function runLimited(command: string, { folder, repo }: Place): Promise<Run> {
  const temp = join(folder, 'tmp');
  let limited: string;
  try {
    await mkdir(temp, { recursive: true });
    const prepared = lastPrepared.then(() => {
      process.env['CLAUDE_CODE_TMPDIR'] = temp; // How the sandbox is told which TMPDIR to give the command.
      return SandboxManager.wrapWithSandbox(command, undefined, {
        filesystem: { denyRead: ['~'], allowRead: [folder, NODE_FOLDER, SANDBOX_FOLDER], allowWrite: [folder], denyWrite: [join(repo, '.git')] },
      });
    });
    lastPrepared = prepared.catch(() => {}); // Reported below. It must not stop the next command.
    limited = await prepared;
  } catch (error) {
    return { success: false, message: reason(error) };
  }
  const done = await run('/bin/sh', ['-c', limited], '', repo, limitedEnv(folder));
  SandboxManager.cleanupAfterCommand();
  return done;
}

/** Runs a shell command in the copy of the repo with the person's full access. Only after they said yes to this command. */
export function runUnlimited(command: string, { repo }: Place): Promise<Run> {
  return run('/bin/sh', ['-c', command], '', repo, OWN_ENV);
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));
