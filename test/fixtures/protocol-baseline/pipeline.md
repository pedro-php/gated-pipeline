# Pipeline protocol — core (shared by /feature, /fix)

Two files: this one (read at start) and [`gate.md`](gate.md) (the validation gate — read **only** at `validation`).
`/hotfix` has its own lighter rules in its `SKILL.md`. Card: `docs/knowledge/pipeline.md`.

Pipeline: **specs → tests → implementation → validation → docs → done**, then the **user** approves
the merge. **One flow, no modes.** The user is present in `specs` only: the spec is published,
approved by a question in the chat, and from then on the run goes alone to the merge question — the
Stop hook (`guard-completion.mjs`) holds the turn in every stage but `specs`. `guard-stage.mjs` enforces stage order: no implementation source before
spec + tests exist, no edit of an existing test during `implementation`/`validation`.

## State — manage it only through the CLI (never hand-edit JSON)

```
node .claude/hooks/wf.mjs start <slug> <feature|fix>
node .claude/hooks/wf.mjs start <slug> hotfix <incident|small>
node .claude/hooks/wf.mjs stage <specs|tests|implementation|validation|docs>
node .claude/hooks/wf.mjs stage <next> --<escape> "<reason>"   # escapes, all on the page:
#   tests: --no-interface · implementation: --no-red-check
#   validation: --force-lane (hotfix) --no-preflight --survivors · any: --rewind (going back)
node .claude/hooks/wf.mjs get
node .claude/hooks/wf.mjs tier                 # full|reduced + risk axes
node .claude/hooks/wf.mjs model <role> <id>
node .claude/hooks/wf.mjs test-lock <file>
node .claude/hooks/wf.mjs unlock-request <file> "<why>"
node .claude/hooks/wf.mjs spec-question        # specs only: the approval question, as JSON
node .claude/hooks/wf.mjs await "<question>"   # specs only
node .claude/hooks/wf.mjs bail "<reason>"      # tests…validation: end a stuck run with a page
node .claude/hooks/wf.mjs merge-question [<branch>]
node .claude/hooks/wf.mjs round <premutate|start [--survivors "<reason>"]|retry "<reason>"|get>
node .claude/hooks/wf.mjs pref-get testScope
node .claude/hooks/wf.mjs pref-set testScope <all|specific>
node .claude/hooks/wf.mjs finish               # refuses without the published summary link
node .claude/hooks/wf.mjs finish --no-summary "<reason>"
node .claude/hooks/wf.mjs finish --no-okf "<reason>"   # never covers pii-suspect
node .claude/hooks/wf.mjs abandon              # only with explicit user approval
```

- One active item per worktree. `start` refuses while another is unfinished: report it and ask —
  **resume** or **abandon**.
- `<slug>` = kebab-case. Doc path is automatic: `docs/{features,fixes,hotfixes}/<date>-<slug>.md`, seeded by `start` (template + OKF frontmatter), never over a file.
- **Call `wf.mjs stage <next>` immediately before each stage** so the hook opens the right files.
  Each move runs its checks (listed under the stage) and refuses with the reason; every escape flag
  is recorded. Stages move **one step forward**; going back needs `--rewind "<reason>"` (a page
  condition). The test lock and its snapshot survive a rewind.
- **Which tree gets written.** `wf` writes the state of your **cwd**'s tree (replies echo `root`)
  — run the copy in the tree you edit; **never** `cd` to the main tree.
- **After specs the run never stops for the user.** No way forward (contradictory spec, no heavy
  slot, the spec needs reopening) → `wf.mjs bail "<reason>"`: records stage and reason, stops this
  worktree's heavy step, jumps to `docs`; the page says **DO NOT MERGE** — `run ended at
  <stage>: <reason>`. `finish` still needs the published page. `wf.mjs await` exists only in `specs`.
  The Stop hook self-releases after 3 blocked stops at one stage — a bug: report it.
- **Every agent's output starts with `MODEL: <id>`.** Record it: `wf.mjs model <role> <id>` (roles:
  `spec-writer`, `spec-questioner`, `test-writer`, `implementer`, `test-owner`, lenses); the page
  flags a silent model change.
- **Items started before this flow** (no `flow: 2`) finish under the old rules (no spec approval,
  frozen spec or new mandatory sections); the merge question applies to them too.

## Path rules the hook enforces
- `docs/**` → writable every stage.
- test files (`*.spec.ts`, `*.db-spec.ts`, `*.test.ts(x)`, `*.e2e-spec.ts`, anything under `e2e/`) → writable from tests stage on. Test-support code under `src/` counts as test: `__tests__/`, `__mocks__/`, `test-utils/`, `fixtures/`, `setupTests.*`, `{jest,vitest}.setup.*`.
- **stubs** — at stage `tests`, a **new** file under `src/` may be created only when it carries the marker `@pipeline-stub` and only `throw new Error('NotImplemented…')` (no `if (`, `for (`, `while (`, `await `, `.map(`). Editing an existing `src/` file stays denied.
- impl source (`server/src/**`, `socket/src/**`, `frontend/src/**`, `packages/<name>/src/**`) → writable from implementation stage on.
- **test lock** — entering `implementation` records every existing test file; during `implementation` and `validation` Edit/Write on them is denied to every agent but the `test-owner` holding an `unlock-request` of this session (see implementation). New test files are allowed. Bash is never denied because of the lock: the `lock-restore.mjs` hook puts back, from the lock snapshot, any locked test a command changed or deleted, and logs it in `test-lock.log` (on the page). Every unlock stays in `unlock-history.jsonl` until the next `start`. Exception: a deleted test listed as ``- **Remove** `<path>` — <why>`` in the approved `## Rules` stays deleted.
- `.claude/state/spec-approval.json` and `approvals/` → only the `answer-gate.mjs` hook, from the user's answer; no tool writes them and Bash naming `answer-gate` is denied. `unlocks.json`, `unlock-history.jsonl`, `test-lock.log` → only the hooks (`unlock-record.mjs`, `lock-restore.mjs`, the guard); `current.json` and `unlock-requests.json` → only `wf.mjs`. `gated-heavy/` → no tool: `config.json` only the user (`/heavy-config`); `queue.json`, `tickets.json` only `heavy-slot.mjs`.
- `git push`/`pull`/`reset`/`update-ref`/`branch -f`/`fetch` moving `development`/`main` → denied (also via `-C <dir>` or `cd`); `git merge <item branch>` → denied without a recorded approval of its `HEAD`.
- everything else (configs, `package.json`) → always writable.

The stage rules apply to **Bash too** (redirects, `tee`, `sed -i`, `mv`/`cp`).

**Worktree path rule.** A worktree (`.claude/worktrees/<name>/`) is a separate on-disk copy:
**always** prefix Read/Edit/Write paths with its root. `guard-worktree-path.mjs` denies main-tree
edits and prints the corrected path.

## Token discipline — docs first, code last
1. Start from `docs/knowledge/index.md`; open the specific card/contract (big cards are folders: `index.md`, then one section file).
2. Read or grep `src/` **only** when docs give no answer — then update the card in the docs stage.
3. Subagents get the extract, not the doc: `node .claude/hooks/spec-extract.mjs <doc>` prints Specifications (with the tables), Rules, Interface and Sample questions.

## Stage duties

**specs** — **Never guess, and ask a lot.** This stage is the **last contact** with the user before the merge question: ask every question now (`AskUserQuestion`, as many calls as it takes) — behaviour, edges, each doubtful table row, scope, and `testScope` (`all`/`specific`, `wf.mjs pref-set`) when `pref-get` is null. Hunt **contradictions, drift, inconsistencies** vs `docs/knowledge/`, prior specs and code before writing. "Premises and open questions" must be empty/resolved before advancing.
- **Writer: Opus at high effort.** Session not on Opus → spawn the `spec-writer` agent (request, the user's answers, doc path); you review.
- **Example tables.** Under each `AC-n` line, a markdown table whose first column is `ex` (a letter per row), then the inputs, then at least one column starting with `expected`. The rows are what the user approves and what the tests run. An AC that fits no table carries `**No table:** <reason>` on its line (each one is a page condition). Optional `## Rules`: invariants as `- **R-n** — <formula>`, each pinned by a hand-written test. Synthetic data only — never customer data. `stage tests` refuses an AC with neither table nor marker, and a malformed table (`spec-rows.mjs`).
- **`## Interface`** — every name the tests will touch (routes + DTOs, repository signatures, socket payloads, UI labels/roles), one per line: `- new: \`X\`` (must not exist yet) or `- existing: \`X\`` (must exist in `server/src`, `socket/src`, `frontend/src`, `packages/<name>/`, `shared`, `.claude`). `interface-check.mjs` runs on `stage tests`; escape `--no-interface "<reason>"`.
- **Every `AC-n` line carries `**Failure:**`** (what breaks if it is missing) — `stage tests` refuses one without it. Optional `**Log:**`: the decision-log point (`docs/knowledge/conventions.md` › "Decision log").
- **Sample questions.** Spawn **3** `spec-questioner` agents (sonnet) in one message, independent contexts, each with one checklist (edges and missing rows · testability & Interface · tenancy, perms, personal data/LGPD) and the `spec-extract.mjs` output. The writer triages (answers what docs/code settle, drops false alarms) and records each question with its fate in `## Sample questions`; the rest goes to the user now.
- **Publish and approve — always.** Publish the spec page ([Published pages](#published-pages)), link it under `## Published spec`, run `wf.mjs spec-question` and ask the user with `AskUserQuestion` using **exactly** the printed `question` and the labels `approve`/`reject`. The hook records the approval with the fingerprint of `## Specifications` + `## Rules`; `Revise spec` → revise, republish, ask again. `stage tests` refuses, in this order: bad examples, no page link, no approval, approval of another fingerprint. It then generates `spec-rows/<slug>.json` (`spec-rows.mjs gen`).
- **OKF** (`docs/knowledge/okf.md`): root-absolute links (`/knowledge/x.md`; a doc not yet written, in code); `spec-question` refuses bad frontmatter, relative or broken links, personal data.
- **The approved spec is frozen.** A later change to `## Specifications`/`## Rules` makes every stage move and `finish` refuse with `the spec changed after approval` (checkbox marks and `## Contested rows` do not count); `stage specs --rewind` is refused → `wf.mjs bail`. A changed `## Interface` is a page condition.

**tests** — **Failing** tests that pin the spec, written by the `test-writer` agent (opus) from the `spec-extract.mjs` output only — never the implementation, never your context:
- `server/` → Jest `*.spec.ts` (Postgres repository specs: `*.db-spec.ts`, `npm --prefix server run test:db`) · `socket/`, `packages/<name>/` → Jest `*.spec.ts` · `frontend/` → Vitest + RTL `*.test.tsx` · end-to-end → Playwright under `e2e/` · pure logic → `fast-check` property tests.
- **Tests come from the rows.** An AC with a table gets a runner over `specRows('<slug>', 'AC-n')` (`spec-rows/load.cjs`), titled with the `AC-n` and the row's `ex`; row values are never copied into the test file. `No table` ACs and `R-n` rules get hand-written tests that name their id. Record test paths in the doc (they drive "specific" scope).
- It may create **stubs** so tests compile. New tests never read `src/` as text (`prisma/migrations/**` SQL is allowed). Package rules (`docs/knowledge/`): `conventions-server.md`, `conventions-socket.md`, `conventions-frontend.md`, `conventions-packages.md`.
- **`wf.mjs stage implementation`** runs `red-check.mjs` (every AC and `R-n` test must fail on an **assertion** or `NotImplemented` — never `Cannot find module`, `SyntaxError`, `TypeError`/`ReferenceError`, TS error; e2e-only ACs are listed "not checked — e2e"; escape `--no-red-check "<reason>"`), `spec-rows.mjs check` (the rows file equals what the doc generates) and `spec-rows.mjs runners` (every AC with a table has its `specRows` runner naming each `expected*` column), then records the **test lock** and the implementation-start snapshot.

**implementation** — done by the `implementer` subagent (opus, xhigh), never by you. Its brief is the spec extract, the test paths and the conventions files (`docs/knowledge/conventions.md` + the package file) — **nothing about what happens after it hands back**. It ships documented API surfaces (REST → Swagger `@Api*`; socket event → entry in `docs/knowledge/contracts/socket-events/`), DB access only in `*.repository.ts`, and the spec's `**Log:**` points (`debug`; `event`, `accountId`, `conversationId`, `decision`, `reason` — ids only).
- **A test that conflicts with the spec** → `wf.mjs unlock-request <file> "<why>"`, then spawn the `test-owner` agent (opus, fresh context: spec extract, test, failure, reason — never the implementation). Its edit is allowed at once; `unlock-record.mjs` records it (`via: "test-owner"`), the page says `test changed by the test owner: <file>`, and any weakening is summarized in `## Weakened tests`.
- **An example row that is wrong** → the run continues: add `` - `AC-n.x` — <reason> `` under `## Contested rows`, run `node .claude/hooks/spec-rows.mjs gen` (`specRows` then skips that row). The page carries `contested example row: AC-n.x — <reason>` — never a plain MERGE. Never edit the table.

**Leaving implementation** — `stage validation` needs the `preflight` judge and `round premutate` on this tree ([`gate.md`](gate.md) › "Before round 1").

**validation** — read [`gate.md`](gate.md) now. Tier by script (`wf.mjs tier`), mechanic by script (`gate-mechanic.mjs`), routed judges that must reproduce, cap 3 rounds, fixes by the `implementer`.

**docs** — `wf.mjs stage docs` runs `okf-migrate.mjs --stamp` (reply `okfStamp`). Finalize the item doc (outcome, decisions, **Mermaid** diagram; provisional `description` → one English sentence), update affected `docs/knowledge/` cards/contracts, write the page's prose. After the last `docs/` edit: `node scripts/okf-migrate.mjs --stamp` + commit. Then **generate and publish the summary page**, link it under `## Published summary`, then `wf.mjs finish` — it checks the full OKF bundle too (`--no-okf "<reason>"`, never `pii-suspect`, also after `bail`).

**E2E is declared, never omitted** — a new user-facing flow states in "Outcome" whether it gained e2e; if not, deferred work, **named, with the reason** — as are unfixed single-judge `minor`s.

## Merge — only the user approves

After `finish`, in every lane: run `wf.mjs merge-question` and ask the user with `AskUserQuestion`
**exactly** the printed `question` (`Merge <branch> @ <sha8> into development? Page: <verdict>`),
labels `approve`/`reject`, next to the page link (`approve` = `Merge`, or `Merge anyway` —
an override — when the page says DO NOT MERGE or has no decision). `answer-gate.mjs` writes the
approval (branch, `HEAD`, decision) into the **main checkout's** `.claude/state/approvals/`; another
text, sha or verdict records nothing. Then, **from the main checkout** (a worktree session cannot
merge), `node .claude/hooks/merge-approved.mjs <branch>`: a **local** `git merge --no-ff`, never
push, refused off `development`, when the branch moved or nothing merged; then typecheck of the
changed packages and the item's e2e specs. `Do not merge` → stop. Later merges: `wf.mjs merge-question <branch>`.

## Published pages

Two pages reach the **user**: the spec (always, before a single test exists) and the closing
summary. Both are published with the **Artifact** tool as a small HTML page
and linked from the item doc; `wf` enforces both links (`stage tests`, `finish`). `/hotfix` has no
specs stage, so only the summary.

**Facts come from a command, never from memory.** `node .claude/hooks/summary-facts.mjs` prints
JSON: item, diff against `development`, `AC-n`/`R-n` with their tests, gate tier/scope/verdict and
rounds, integrity (weakening, `.only`/`skip`, Stryker, test lock), `contestedRows`, `bail`, models,
risk, visual proof, prose, `okfBundle`, the **decision**, and `missing` — what it could not
establish. **`missing` weighs on the decision.**

**The summary page is generated, not hand-filled.** `node .claude/hooks/summary-page.mjs --out
<scratchpad>/summary.html` renders it from those facts. The agent writes **prose into the item doc**
and nowhere else — `## In short` (one paragraph, ≤ 600 characters), `## What changed`,
`## Findings and next steps`, `## Cap warnings`, `## Weakened tests`, `## Visual proof`,
`## Pre-mortem`, `## Rollback` (`**Signal:**`, `**Threshold:**`), `## Not tested`, `## Decisions` — and
the verdict comes from `decide()`, never from the agent:

| Verdict | When |
|---|---|
| **DO NOT MERGE** | gate verdict missing or `FAIL` · `AC-n` or `R-n` with no test that names it (`**Proof:** gate` + PASS + `Scope: all` = condition) · `[blocker]` deferred/open · `.only` added · invalid OKF bundle · run ended by `bail` (and, with it, spec changed after approval) |
| **MERGE WITH CONDITIONS** | none of the above, but: `ROUND CAP REACHED` · finding deferred/open · contested example row · AC without an example table · Interface changed after approval · test changed by the test owner · live mutant (outside a risk path = warning, the count only) · migration · feature without e2e · AC "not checked — e2e" · `## Unproven risks` not empty · `--rewind` and other escapes · `skip`/`todo` added · `frontend/` without visual proof · `## Not tested` not empty · `missing` not empty |
| **MERGE** | none of the above |

Severity prefixes the finding in its `Gate rounds` row (`[blocker]`, `[major]`, `[minor]`).
`wf.mjs finish` refuses a doc without `In short` (or over 600 characters), `What
changed`, `Findings and next steps`, `Pre-mortem` or the `**Signal:**` of `Rollback`. It also refuses
an empty **`## Cap warnings`** when the cap was reached (what still fails, per finding) and an
empty **`## Weakened tests`** when a test was weakened or unlocked (file, change, why) —
`_(none)_` counts as empty there. Both cite ids and paths, never excerpts.

| Page | Sections, in this order |
|---|---|
| **Spec** (always, before `tests`) | header (item · kind · date · **awaiting approval**) · **Goal** in one sentence · **Acceptance criteria** `AC-n`, one per line, with the **Failure** and the **example table** — this is what the user approves · **Rules** · **Interface** · **Scope** in/out · **Contradictions checked** · **Sample questions** and what was answered · **Plan**: affected packages and contracts, expected tier |
| **Summary** (docs, always — generated) | The first three sections in visible text ≤ 2000 characters (`PAGE_TEXT_MAX`): **Decision** (verdict, action, reasons, conditions) · **In short** · **What changed**. When they do not fit, the generator cuts by priority and marks it with `…`, and reports `textLength` and `truncated`. Then **Findings and next steps** (≤ 1000, `ACHADOS_TEXT_MAX`): generated gate line + the doc's bullets. Last, only when they apply, **Cap warnings** and **Weakened tests** (≤ 500 each, `WARN_TEXT_MAX`). No header or footer |

**Visual proof** (decision only; `frontend/` without it is a condition). The item's e2e specs save
`page.screenshot()` into `e2e/evidence/<slug>/` (gitignored; `visual.candidates`); upload them
as assets of the summary Artifact (`artifact-capabilities` skill, `assets`) and paste
`![caption](url)` under `## Visual proof`, url **exactly** as returned. No e2e → `no visual proof — <reason>`.

**Mechanics**
- Summary: `summary-page.mjs --out …`, then publish that file; never edit the generated HTML.
- Spec: shell `docs/templates/artifact-page.html` → scratchpad, fill `<main>`, publish.
- Publishing: **Artifact** (`file_path`, `icon`, `title`); a republish passes the existing `url`.
- Link in the doc (`## Published spec` / `## Published summary`) **before** `wf.mjs spec-question` /
  `wf.mjs finish`; the placeholder does not count. No secret, token, `.env` or customer data.
- Recorded escape: `wf.mjs finish --no-summary "<reason>"` (a `/hotfix` incident; the following `/fix` publishes).

## Validation gate

Lives in [`gate.md`](gate.md). Read it when you enter `validation`, not before.
