import { spawn } from 'node:child_process';

export type Run =
  | { success: true; code: number | null; stdout: string; stderr: string }
  | { success: false; message: string };

/** Runs a program without a shell. `success` means it started. */
export function run(program: string, args: string[], input: string, cwd: string, env = process.env): Promise<Run> {
  return new Promise((resolve) => {
    const child = spawn(program, args, { cwd, env });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    child.on('error', (error) => resolve({ success: false, message: `Could not start ${program}: ${error.message}` }));
    child.on('close', (code) => resolve({ success: true, code, stdout, stderr }));
    child.stdin.on('error', () => {}); // 'close' reports an early exit.
    child.stdin.end(input);
  });
}
