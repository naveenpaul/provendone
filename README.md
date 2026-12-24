# ProvenDone

No feature PR until "done" is written down, approved by a human, and proven.

ProvenDone will be a command-line tool that works with CLI coding agents, starting with Claude Code and Codex. It clarifies a ticket, agrees on what "done" means, and only raises a PR once every item has proof.

**Status:** early development. Not on npm yet.

## Install

You need a Mac or Linux. Windows isn't supported yet: use [WSL](https://learn.microsoft.com/windows/wsl/install), which runs Linux inside Windows.

**From GitHub. This works today:**

```sh
npm install --global --allow-git=root --install-links github:naveenpaul/provendone
```

Newer versions of npm need `--allow-git=root` to install from GitHub, and older ones need `--install-links` to do it correctly. To update later, run `npm uninstall --global provendone` first, then install again.

**From npm. This works only once the owner has published the package:**

```sh
npm install --global provendone
```

You also need:

- [Node](https://nodejs.org) 20 or newer, which includes npm
- [Git](https://git-scm.com/downloads)
- [`gh`](https://cli.github.com), logged in as you: `gh auth login`
- [Claude Code](https://claude.com/claude-code), logged in as you, for `clarify` and `build`. `build` needs version 2.1.357 or newer
- On Linux, `bubblewrap`, `socat` and `ripgrep`, for example: `sudo apt-get install bubblewrap socat ripgrep`

If something is missing or too old, `provendone` says what it is and how to get it, before it does anything. To see all commands, run `provendone`. To start, open a terminal in your own repo and run `provendone clarify 12`, with the number of one of its issues.

## What works today

`provendone clarify <issue number>` takes a GitHub issue from a rough idea to a locked contract, all inside the issue itself:

1. It adds a **To decide** checklist of clear instructions. Tick one to agree, or edit it and then tick it.
2. Once everything is decided, it writes the contract: what we'll build, what "done" means with a proof for each item, and what the agent assumed.
3. A person ticks **Lock this feature**. Any later change to the agreement by someone with write access cancels the lock.

`provendone build <issue number>` then lets Claude Code build the locked contract in its own folder and branch, next to your repo. The agent runs in Claude Code's sandbox: it can only change that folder, can't read the rest of your home folder or your logins, can't push, and can only reach the npm registry. The sandbox lowers the risk, but it isn't a guarantee, so review the changes before you commit them.

`provendone check <issue number>` runs the proof of every done item on the committed work, and ticks the proven ones in the issue. A command proof only counts if it passes with the new work and fails on the main branch with just the new tests added, so `echo ok` proves nothing. A command that needs something the limits hide, such as a login or the real Claude Code, is marked "runs without limits, using your logins" in the contract. Before it runs, `check` shows the marked commands and the code changes, and asks you once per commit. They run with your full access, so read both before you type yes. Without a yes in a terminal they don't run. The result is saved in the issue, and a proven one is reused until there is a new commit or the contract changes.

An item a person must check shows the commit to check, and waits until someone with write access ticks it. After a newer commit, the next `check` clears that tick and asks again. Proofs run in temporary copies, and all but the marked ones run under the same limits as the build. On Linux those limits need `bubblewrap`, `socat` and `ripgrep`.

`provendone pr <issue number>` runs every proof again, except saved passes for the same commit and contract, and only then uploads the checked commit and opens a PR to the default branch. If anything is missing or waiting for a person, it lists those items and opens nothing, not even a draft. If the PR is already open, it adds the newly proven commit to it. It also [keeps old features proven](#keep-old-features-proven).

`provendone gate <PR number>` checks a PR on GitHub, so skipping the steps above doesn't skip the proof. It passes only if the PR links exactly one issue from the same repo, for example with "Closes #7", the issue's lock is valid, every command proof passes again on the PR's latest commit, every command marked to run without limits has a saved pass for that commit from someone with write access, and someone with write access ticked every item a person must check for that commit. If it blocks the PR, its last lines say whether something failed or a person must do something, and what to do where. It never runs the marked commands itself. It never changes the issue, uses no AI, and doesn't judge whether the PR contains extra changes. For a PR that needs no contract, someone with write access can add the label `no contract needed`. The label counts until someone removes it. It only excuses the PR from having its own contract: old features are still protected.

### Keep old features proven

`provendone pr` and `provendone gate` also protect every finished issue: one that is closed as completed by a merged PR, and was locked by someone with write access.

- **Its command proofs run again** on the new code, at most four at a time, each in its own copy. If one fails, `pr` opens nothing and `gate` blocks the PR. If the branch is older than the finished feature, bring in the main branch first. Items a person checks and commands that run without limits are not repeated.
- **Changes to its tests need a person's yes.** These are the test files, including helpers, that its PR added or changed. `pr` lists the changed and deleted ones in the PR, and `gate` blocks merging until someone with write access adds the label `test changes approved`. After a newer commit, remove the label and add it again. Adding whole new JavaScript tests next to the old ones needs no approval. Anything less clear does, such as a new import or a new helper.
- **Changing its contract breaks its lock**, if someone with write access does it. Then none of its commands run and every PR is blocked, until someone with write access locks the issue again or retires it. [Edits by anyone else](#who-can-affect-a-contract) are ignored.

To drop or replace an old feature on purpose, someone with write access adds the label `retired` to its finished issue. Its proofs and tests then no longer count on any PR, until the label is removed.

### Who can affect a contract

On GitHub, whoever opened an issue can always edit it. ProvenDone only lets people with write access affect a locked contract, and checks that access each time it runs. If GitHub no longer shows who made an edit, it counts as an outsider's.

- **An outsider's edit is ignored.** Every command keeps using the exact text and title that were locked, and says that the issue shows something different. `check` and `pr` put the locked text back before they save results there. The other commands leave the issue alone.
- **A change by someone with write access cancels the lock**, whether to the text or the title. Only ticking "Done when" items doesn't. If they tick **Lock this feature** again after it was unticked, that locks the text shown, so read it first.
- **A tick beside an outsider's changes doesn't count.** Run `check` to put the locked text back, then tick the item again. Ticks and saved results from before the outsider's edit still count for the same commit.
- **Deleting the locked text blocks the PR.** GitHub lets an issue's author delete old versions from its edit history, so an outsider can still cause a block this way. ProvenDone never guesses the text. Someone with write access must lock the issue again or, if it is finished, add the label `retired`.

Run `clarify` again after each step. It only counts a lock from someone with write access, and it never reads comments.

## Block merging without proof

This repo's [workflow](.github/workflows/provendone.yml) runs `provendone gate` on every PR. It starts working once it is on the main branch, and always uses the main branch's code, so a PR can't change its own check.

In a public repo, GitHub blocks this kind of check, `pull_request_target`, until an admin allows it. This allows it for our workflow file only. Run it inside the repo:

```sh
gh api -X POST 'repos/{owner}/{repo}/actions/policies' -H 'X-GitHub-Api-Version: 2026-03-10' --input - <<'JSON'
{
  "name": "Allow the ProvenDone gate",
  "enforcement": "active",
  "conditions": { "workflow_path": { "include": [".github/workflows/provendone.yml"], "exclude": [] } },
  "rules": [{ "type": "restrict_action_events", "parameters": { "allowed_events": ["pull_request_target"] } }]
}
JSON
```

GitHub blocks it because it can be dangerous to run a PR's code this way. Here that code only runs inside the proof limits, and the workflow's GitHub token can only read.

A failing check only blocks merging once you make it required. ProvenDone never changes your settings, so an admin does this once:

1. On GitHub, open the repo's **Settings → Rules → Rulesets**, then choose **New ruleset → New branch ruleset**.
2. Give it a name and set **Enforcement status** to **Active**.
3. Leave the **Bypass list** empty, so the rule also applies to admins.
4. Under **Target branches**, choose **Add target → Include default branch**.
5. Tick **Require a pull request before merging**.
6. Tick **Require status checks to pass**, choose **Add checks**, type `ProvenDone gate`, and pick it with **GitHub Actions** as its source. If it isn't listed, open a PR so the check runs once, then try again.
7. Choose **Create**.

Create these labels under **Issues → Labels**. ProvenDone never creates them for you:

- `no contract needed` goes on a PR that needs no contract.
- `test changes approved` goes on a PR whose changes to old tests are intended.
- `retired` goes on a finished issue whose feature is dropped or replaced.

The check runs when a PR is opened, reopened, edited or pushed to, or when its labels change. It doesn't run when the issue changes. After you edit, tick, lock or label an issue, for example with `retired`, open the check from the PR and choose **Re-run jobs**. Until then, the earlier result stays.

## License

[MIT](LICENSE)
