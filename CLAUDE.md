# CLAUDE.md

ProvenDone is a local CLI that drives coding agents. No PR is raised until a human-approved contract is met, with proof.

## Engineering rules
- **Keep code extremely simple.** Question every abstraction, file, helper and config option before adding it.
- **Build only what is required.** Mention possible extras instead of building them.
- **Build in thin end-to-end slices**, not one whole layer at a time.
- **Write strictly typed code.** Use discriminated unions for results and states, handle every case, and never use `any` or `as any`.
- **Make states explicit.** Before committing code, look for state hidden in flags, optional fields or comment text, and model it as a named state.
- **Research before deciding.** Check claims against official docs or a real run of the tool.

## Safety rules
- The gate runs outside the agent. An agent never approves a contract or marks its own work as proven.
- Ticket text and agent output are untrusted. Validate them, and never build shell commands from them.
- Only commands in an approved contract may run as proof.
- Never commit secrets, or real customer tickets, code or screenshots. Tests use made-up data.

## Testing
- Write 1-3 end-to-end tests for a feature's main journeys first. Take expected results from the contract or plan, never from the code.
- Unit test only tricky rules, such as contract IDs and gate decisions.
- Run `pnpm test` before every push. Also run `pnpm test:e2e` when agent code changes: it calls the real Claude Code and uses your plan.
- Never change a test just to make it pass. Report failures and skipped tests honestly.

## Unrelated bugs
Mention them briefly and open a GitHub issue. Don't stop to fix them.
