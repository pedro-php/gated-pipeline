## Merge — only the user approves

After `finish`, in every lane: run `gated wf merge-question` and ask the user with `AskUserQuestion`
**exactly** the printed `question` (`Merge <branch> @ <sha8> into <base>? Page: <verdict>`; `<base>` is
`development`, or `main` for a hotfix the user based there),
labels `approve`/`reject`, next to the page link (`approve` = `Merge`, or the override `Merge anyway`
when the page says DO NOT MERGE or has no decision). `answer-gate.mjs` writes the
approval (branch, `HEAD`, decision) into the **main checkout's** `.claude/state/approvals/`; other
text, sha or verdict records nothing. Then, **from the main checkout** (never a worktree session),
`gated merge-approved <branch>`: a **local** `git merge --no-ff`, never push; refused unless HEAD is
the item's base, when the branch moved or nothing merged. Into `main`: tell the user the `next` lines
it prints (merge `main` into `development`, the project's deploy hint) — never run them. The published
pages are **temporary**: after a merge that succeeded, delete each page of `temporaryPages` (`{ page, url }`) with the claude-artifacts MCP: `get_artifact` on the url gives `slug` and `title`, then `delete_artifact` with both (the user confirms each); a delete that fails or is refused is
reported, never retried. A refused merge names no page: nothing is deleted before the merge. The typecheck/build checks of the changed
packages (and their consumers) run **before** the merge commit, on a temporary worktree holding the
exact merge result: a red or not-run check refuses (exit 1) and `development` does not move; only the
item's e2e specs run after the merge. After a red refusal run `gated wf merge-question` again: it
adds the red lines and offers `Merge anyway` (an override tied to this branch sha, this
`development` sha and exactly those lines); a green re-run needs no override. `merge-approved.mjs`
resolves by itself conflicts limited to files `okf-migrate` regenerates and frontmatter
`timestamp:` lines (listed in `okfResolved`); any other conflict refuses (`git merge failed`,
`okfUnresolved`). `merge-question` computes the merge first and refuses naming unresolvable files:
fix it in the worktree (merge `development`, run `gated okf-migrate --stamp`, commit, ask again)
BEFORE the approval — never merge development into the branch after it. `Do not merge` → stop.
Later merges: `gated wf merge-question <branch>`. An item that ran on the mainline by the user's
waiver has no branch: `merge-question` refuses (`ran on <branch> by user waiver … nothing to merge`);
show the page link, ask nothing. Once archived, that item answers only the conversation that closed
it; merging another item from there, name its branch.
