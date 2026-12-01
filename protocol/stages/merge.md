## Merge — only the user approves

After `finish`, in every lane: run `wf.mjs merge-question` and ask the user with `AskUserQuestion`
**exactly** the printed `question` (`Mergear <branch> @ <sha8> em development? Página: <veredito>`),
labels `approve`/`reject`, next to the page link (`approve` = `Mergear`, or `Mergear mesmo assim` —
an override — when the page says NÃO MERGEAR or has no decision). `answer-gate.mjs` writes the
approval (branch, `HEAD`, decision) into the **main checkout's** `.claude/state/approvals/`; another
text, sha or verdict records nothing. Then, **from the main checkout** (a worktree session cannot
merge), `node .claude/hooks/merge-approved.mjs <branch>`: a **local** `git merge --no-ff`, never
push, refused off `development`, when the branch moved or nothing merged. The typecheck/build checks of
the changed packages (and their consumers) run **before** the merge commit, on a temporary worktree
holding the exact merge result — a red check, or one that did not run, refuses (exit 1) and
`development` does not move; only the item's e2e specs run after the merge. After such a red refusal
run `wf.mjs merge-question` again: it now carries the red lines and offers `Mergear mesmo assim`
(an override tied to this branch sha, this `development` sha and exactly those lines); a green
re-run needs no override. `merge-approved.mjs` resolves by itself conflicts limited to files `okf-migrate` regenerates and to
frontmatter `timestamp:` lines (listed in `okfResolved`); any other conflict refuses (`git merge
falhou`, `okfUnresolved`). `merge-question` computes the merge first and refuses naming unresolvable
files: fix it in the worktree (merge `development`, run `node scripts/okf-migrate.mjs --stamp`, commit,
ask again) BEFORE the approval — never merge development into the branch after it (the sha changes and
the question is asked twice). `Não mergear` → stop. Later merges: `wf.mjs merge-question <branch>`.
An item that ran on the mainline by the user's waiver has no branch: `merge-question` refuses (`ran on
<branch> by user waiver … nothing to merge`) — show the page link, ask nothing. Once archived, that item
answers only the conversation that closed it; merging another item from there, name its branch.
