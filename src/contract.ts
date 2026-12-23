import { createHash } from 'node:crypto';
import { z } from 'zod';

const text = z.string().trim().min(1);

export const Contract = z.strictObject({
  requirements: z
    .array(z.strictObject({ text, source: z.enum(['human', 'code', 'assumed']) }))
    .min(1),
  outOfScope: z.array(text),
  doneItems: z
    .array(
      z.strictObject({
        text,
        proof: z.discriminatedUnion('type', [
          z.strictObject({ type: z.literal('command'), command: text }),
          z.strictObject({ type: z.literal('human'), steps: text }),
        ]),
      }),
    )
    .min(1),
});
export type Contract = z.infer<typeof Contract>;

export type Ticket = { title: string; description: string };

/** Changes when the ticket or any part of the contract changes, so an old approval stops counting. */
export function contractId(ticket: Ticket, contract: Contract): string {
  // Arrays, not objects, so key order can't affect the hash.
  const canonical = JSON.stringify([
    ticket.title,
    ticket.description,
    contract.requirements.map((r) => [r.text, r.source]),
    contract.outOfScope,
    contract.doneItems.map(({ text, proof }) => [
      text,
      proof.type,
      proof.type === 'command' ? proof.command : proof.steps,
    ]),
  ]);
  return createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}
