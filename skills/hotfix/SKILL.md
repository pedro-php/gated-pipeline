---
name: hotfix
description: "Light lane for a change describable in one sentence — an incident (something broken now) or a small change. No specs stage: regression test + minimal fix, one parallel gate round, short changelog doc. Invoke with /gated-pipeline:hotfix <what is broken>."
disable-model-invocation: true
allowed-tools: Bash(gated *)
argument-hint: "[what is broken]"
---
# /hotfix — light lane (incident or small change)

Mostly self-contained: beyond the slices the `gated wf start` / `gated wf stage` replies carry
(`protocol.markdown`), read only the protocol slices named below — this lane's gate is
`gated wf protocol hotfix-gate`. Speed comes from staying small — every rule below
trades review depth for wall-clock, which is only safe on a small diff that touches no risk path.
The lane has **no specs stage**: no spec page, no example tables, no approval question — it starts
at `tests`.

## Kind — ask first
`AskUserQuestion`: **incident** (something broken right now, users blocked) or **small** (a
one-sentence change, not urgent). The kind decides the majors: `incident` defers them to a
follow-up `/fix`; `small` fixes them in the same round.

## Base — ask right after the kind
`gated wf base-question <slug>`. It refuses with "nothing to ask" when the project offers one base
(`branches.hotfixBases`): then the base is `development` and `start` takes no `--base`. Otherwise
ask, with `AskUserQuestion`, exactly the printed `question`, `header` and option labels and
descriptions; the hook records the answer. `<base>` below = the chosen label without
` (Recommended)`. `main` is the emergency path: the item forks from and merges into `main`.

## Fit check — enforced
The lane carries no schema/migration, perms, money, socket, ingestion, concurrency, pipeline or native
change (the axes of `risk-paths.mjs` and `gated.config.json`, slice `validation` › "Tier"). `gated wf stage validation`
**refuses** a hotfix whose diff touches a risk path. Move the work to `/fix`, or — only when the
user says so — `gated wf stage validation --force-lane "<reason>"` (recorded, shown on the page).

## Run — straight through, never stopping for the user
0. **Branch first.** `gated wf start` refuses on `development`/`main` and on a detached HEAD, whatever
   the kind. Already in an item worktree → step 1. Otherwise, unless the user asked to work on the
   mainline, do not ask anything: `EnterWorktree` (name = the slug), then in it
   `git merge --ff-only development` (base `development`: it may lag) or `git reset --keep main`
   (base `main`: `start` refuses a tree not exactly on `main`), then start there. Only when the user
   asked for the mainline: ask, with `AskUserQuestion`, exactly the `question` and labels
   `gated wf mainline-question <slug>` prints — its approve records a waiver for
   this session and this slug, which `start` consumes; the reject → the worktree way.
1. `gated wf start <kebab-slug> hotfix <incident|small>` (plus `--base <base>` when the base was
   asked) — lands at stage `tests`; the reply carries the doc path.
2. Doc seeded by `start` from `docs/templates/hotfix.md`, OKF frontmatter included: fill **What
   broke** now, the rest at the end. Never guess
   the root cause — truly ambiguous → one `AskUserQuestion` **now**, before any code (nothing is
   asked later), else proceed. Docs first:
   `docs/knowledge/index.md` → the one card; `src/` only where docs do not answer.
3. **tests** — one regression test reproducing the break (`*.spec.ts` / `*.test.tsx`). Run it,
   see it **RED** for the right reason (an assertion, not an import error). Skip only if truly
   impractical — reason goes in the doc.
4. `gated wf stage implementation` — minimal change. Read only the section of
   `docs/knowledge/conventions.md` / `conventions-<package>.md` you touch. Lint/type-clean first
   time. No refactor, no neighbour cleanup, no scope creep. Existing tests are locked from here
   (hook); a conflicting test → `gated wf unlock-request <file> "<why>"`, then the `test-owner` edits it
   (recorded, shown on the page). Regression test
   RED before + GREEN after **is** the backwards proof.
5. `gated wf stage validation` — **one round**. In the **same message**:
   - spawn one `validator-depth` (opus) with: `LENS: depth`,
     `MODE: hotfix — no FACTS (checks running concurrently)`, `KIND: <incident|small>`, doc path,
     changed files, test path. Record its first line with `gated wf model depth <id>`.
   - run the checks **yourself**, changed packages only, each once:
     - lint: `npm --prefix server run lint:ci` (never plain `lint` — it is `--fix`) ·
       `npm --prefix socket run lint` · `npm --prefix frontend run lint` ·
       `npm --prefix packages/<name> run lint`
     - build: server `npm --prefix server run typecheck` (`nest build` can pass on type errors) ·
       `npm --prefix socket run build` · `npm --prefix frontend run build` ·
       `npm --prefix packages/<name> run typecheck` + `npm --prefix packages/<name> run build`
     - test: only the regression test file(s) + the changed file's own sibling suite(s).
     - convention checks from slice `mechanic-conventions` **only** where the diff touches them:
       controller → Swagger, socket event → AsyncAPI, `package.json`/image → pinned, `server/src`
       query → repositories, new test → no `src/` read as text.

   Verdict: any non-zero exit or convention hit → fix, re-run **only that command**. Judge
   **blocker** → fix it (plus a test that goes RED without the fix); no re-judge, no refute pass.
   Judge **major** → `small`: fix it the same way in this round; `incident`: doc **Deferred** with a
   suggested `/fix <slug>`. **minor** → **Deferred**. Still red after that one fix pass → write it in
   the doc, verdict **ROUND CAP REACHED**, and explain it under `## Cap warnings` (`finish` refuses
   that section empty).
6. `gated wf stage docs` — it regenerates and stamps the bundle (`okfStamp`). Run the `gated-pipeline:origin-tracer` agent from the diff (its prompt carries the output of `gated origin format`) and record its line with `gated origin write <doc> --entry "<line>"` into `## Origin` (refused once → retry once with the problems, then `--undetermined docs <format|time|cap>`). Finish the template:
   body ≤ ~15 lines, no Mermaid, no knowledge-card edits (a card that is now wrong = one line in
   **Deferred**). Replace the provisional `description` with one sentence in the docs' language; after the last edit
   in `docs/`, `gated okf-migrate --stamp` and commit — `finish` checks the full OKF
   bundle (escape `finish --no-okf "<reason>"`, never over `pii-suspect`). Write the one-line prose sections
   (`In short` — one paragraph, ≤ 600 characters —, `What changed`, `Pre-mortem`, `Rollback` with `**Signal:**`, …; `## Weakened tests` when a test was unlocked or weakened), generate the **summary page** with
   `gated summary-page --out <scratchpad>/summary.html` (contract in
   slice `pages`), publish it and record its link with
   `gated wf page summary <url>` (not in the doc: the page is deleted after the merge). Then `gated wf finish`. Incident still hot and the page can wait?
   `gated wf finish --no-summary "<reason>"`, and the follow-up `/fix` publishes it.
7. **Merge question.** After `finish`, run `gated wf merge-question` and ask the user with
   `AskUserQuestion` — exactly the printed `question` and labels — next to the page link
   (slice `merge`, "Merge — only the user approves"). Never merge without the recorded answer,
   never push. Base `main`: the question names `main`, `merge-approved` runs on `main`, and its
   `next` lines (merge `main` into `development`, the deploy hint) go to the user verbatim.
   Merged: delete each page of `temporaryPages` (`{ page, url }`) with the claude-artifacts MCP: `get_artifact` on the url gives `slug` and `title`, then `delete_artifact` with both (the user confirms each).

No way forward (blocked, needs a decision nobody can take mid-run)? `gated wf bail "<reason>"`: it
jumps to `docs`, and the page says DO NOT MERGE with the reason. There is no `gated wf await` in this
lane.
