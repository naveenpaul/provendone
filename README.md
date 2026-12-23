# ProvenDone

No feature PR until "done" is written down, approved by a human, and proven.

ProvenDone will be a command-line tool that works with CLI coding agents, starting with Claude Code and Codex. It clarifies a ticket, agrees on what "done" means, and only raises a PR once every item has proof.

**Status:** early development. Not on npm yet.

## What works today

`provendone clarify <issue number>` takes a GitHub issue from a rough idea to a locked contract, all inside the issue itself:

1. It adds a **To decide** checklist of clear instructions. Tick one to agree, or edit it and then tick it.
2. Once everything is decided, it writes the contract: what we'll build, what "done" means with a proof for each item, and what the agent assumed.
3. A person ticks **Lock this feature**. Any later change to the agreement cancels the lock.

`provendone build <issue number>` then lets Claude Code build the locked contract in its own folder and branch, next to your repo. The agent runs in Claude Code's sandbox: it can only change that folder, can't read the rest of your home folder or your logins, can't push, and can only reach the npm registry. The sandbox lowers the risk, but it isn't a guarantee, so review the changes before you commit them.

Run `clarify` again after each step. It only counts a lock from someone with write access, and it never reads comments.

It needs Node 20, [`gh`](https://cli.github.com) and [Claude Code](https://claude.com/claude-code), all logged in as you. To try it:

```bash
git clone https://github.com/naveenpaul/provendone && cd provendone
pnpm install && pnpm build
cd /path/to/your/repo && node /path/to/provendone/dist/src/cli.js clarify 12
```

## License

[MIT](LICENSE)
