import { execFile } from 'node:child_process';
import { z } from 'zod';
import type { Ticket } from './contract.js';

const Issue = z.object({ title: z.string(), body: z.string() });

export type IssueResult = { success: true; ticket: Ticket } | { success: false; message: string };

/** Reads an issue from the GitHub repo in `cwd`, using the user's own `gh` login. */
export function readIssue(number: number, cwd: string): Promise<IssueResult> {
  return new Promise((resolve) => {
    execFile('gh', ['issue', 'view', String(number), '--json', 'title,body'], { cwd }, (error, stdout, stderr) => {
      if (error) {
        resolve({ success: false, message: `Could not read issue #${number}: ${stderr.trim() || error.message}` });
        return;
      }
      const { title, body } = Issue.parse(JSON.parse(stdout));
      resolve({ success: true, ticket: { title, description: body } });
    });
  });
}
