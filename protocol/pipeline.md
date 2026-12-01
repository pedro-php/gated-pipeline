# Pipeline protocol — core (shared by /feature, /fix)

Slice `core`; every other slice is `stages/<id>.md`, reached through `gated wf stage <next>` (its `protocol`) or `gated wf protocol <id>` — never read a protocol file whole.
`/hotfix` has its own lighter rules in its `SKILL.md`. Card (pt-BR): `docs/knowledge/pipeline.md`.

Pipeline: **specs → tests → implementation → validation → docs → done**, then the **user** approves
the merge. **One flow, no modes.** The user is present in `specs` only: the spec is published,
approved by a question in the chat, and from then on the run goes alone to the merge question — the
Stop hook (`guard-completion.mjs`) holds the turn in every stage but `specs`. `guard-stage.mjs` enforces stage order: no implementation source before
spec + tests exist, no edit of an existing test during `implementation`/`validation`.

## State — manage it only through the CLI (never hand-edit JSON)

```
gated wf start <slug> <feature|fix>
gated wf start <slug> hotfix <incident|small>
gated wf mainline-question <slug>   # mainline only: the waiver question, as JSON
gated wf stage <specs|tests|implementation|validation|docs>
gated wf stage <next> --<escape> "<motivo>"   # escapes, all on the page:
#   tests: --no-interface · implementation: --no-red-check
#   validation: --force-lane (hotfix) --no-preflight --survivors · any: --rewind (going back)
gated wf get
gated wf protocol [<id>]     # one slice of this protocol; no id: the list (* = this stage's)
gated wf tier                 # full|reduced + risk axes
gated wf model <role> <id> [--effort <e>]   # pinned roles need --effort
gated wf lots <implementer|test-writer> <plan.json>   # run-split plan; stage implementation/validation demand it
gated wf test-lock <file>
gated wf unlock-request <file> "<why>"
gated wf spec-question        # specs only: the approval question, as JSON
gated wf await "<question>"   # specs only
gated wf bail "<motivo>"      # tests…validation: end a stuck run with a page
gated wf merge-question [<branch>]
gated wf round <premutate|start [--survivors "<motivo>"]|retry "<motivo>"|get>
gated wf sync                 # tests onward: merge development (never a bare `git merge`)
gated wf pref-get testScope
gated wf pref-set testScope <all|specific>
gated wf finish               # refuses without the published summary link
gated wf finish --no-summary "<motivo>"
gated wf finish --no-okf "<motivo>"   # never covers pii-suspect
gated wf abandon              # only with explicit user approval
```

- One active item per worktree. `start` refuses while another is unfinished: ask — **resume** or **abandon**.
- **Branch first.** `start` refuses on `development`/`main` or a detached HEAD: use the item worktree
  (`EnterWorktree`, step 0 of the skill) or — only if the user asked — the waiver its
  `mainline-question` records; an item started elsewhere never commits on the mainline (guard).
- `<slug>` = kebab-case. Doc path is automatic: `docs/{features,fixes,hotfixes}/<date>-<slug>.md`, seeded by `start` (template + OKF frontmatter), never over a file.
- **Call `gated wf stage <next>` immediately before each stage** so the hook opens the right files.
  Each move runs its checks (listed under the stage) and refuses with the reason; every escape flag
  is recorded. Stages move **one step forward**; going back needs `--rewind "<motivo>"` (a page
  condition). The test lock and its snapshot survive a rewind.
- **Which tree gets written.** `wf` writes the state of your **cwd**'s tree (replies echo `root`): run it in the tree you edit; **never** `cd` to the main tree.
- **After specs the run never stops for the user.** No way forward (contradictory spec, no heavy slot, spec to reopen) → `gated wf bail "<motivo>"`: records stage and reason, stops this worktree's
  heavy step, jumps to `docs`; the page says **NÃO MERGEAR** — `run encerrado em <estágio>: <motivo>`.
  `finish` still needs the published page; `gated wf await` exists only in `specs`. The Stop hook
  self-releases after 3 blocked stops at one stage — a bug: report it.
- Heavy step exit 76 (memory kill): `gated heavy-slot wait-mem`, rerun — see `validation-mechanic`.
- **Every agent's output starts with `MODEL: <id>`.** Record it: `gated wf model <role> <id>` (roles:
  `spec-writer`, `spec-questioner`, `test-writer`, `implementer`, `test-owner`, lenses); the page
  flags a silent model change.
  Pinned roles launch an existing agent at another model/effort and record with `--effort`:
  `implementer-deep` (`implementer`, opus, `xhigh`), `depth-recheck` / `spec-blind-recheck`
  (`validator-depth`, opus, `high`); `model` refuses an id without opus or a mismatched effort, and
  stores the effort as `efforts[<role>]`.
- **Items started before this flow** (no `flow: 2`) finish under the old rules; the merge question still applies.
- **Replies are lean.** `start`, `stage`, `model`, `mode` and `await` print one JSON line; `start` and an accepted `stage` add `protocol` — `slices` (text in `markdown`) and `more` (each pulled by `gated wf protocol <id>`). `--full` prints the whole state; `gated wf get` always does. A move with no slice file is refused.
- **After a context restart:** `gated wf protocol core`, then `gated wf protocol` lists every slice, this stage's marked ` *` — reload those only.

## Path rules the hook enforces
- `docs/**` → writable every stage.
- test files (`*.spec.ts`, `*.db-spec.ts`, `*.test.ts(x)`, `*.e2e-spec.ts`, anything under `e2e/`) → writable from tests stage on, and test-support code under `src/` (`__tests__/`, `__mocks__/`, `test-utils/`, `fixtures/`, `setupTests.*`, `{jest,vitest}.setup.*`).
- **stubs** — at stage `tests`, a **new** file under `src/` may be created only when it carries the marker `@pipeline-stub` and only `throw new Error('NotImplemented…')` (no `if (`, `for (`, `while (`, `await `, `.map(`). Editing an existing `src/` file stays denied.
- impl source (`server/src/**`, `socket/src/**`, `frontend/src/**`, `packages/<nome>/src/**`) → writable from implementation stage on.
- **test lock** — entering `implementation` records every existing test file; during `implementation` and `validation` Edit/Write on them is denied to every agent but the `test-owner` holding an `unlock-request` of this session (see implementation). New test files are allowed. Bash is never denied because of the lock: `lock-restore.mjs` puts back from the snapshot any locked test a command changed or deleted and logs it in `test-lock.log` (on the page). Every unlock stays in `unlock-history.jsonl` until the next `start`. Exception: a deleted test listed as ``- **Remove** `<path>` — <why>`` in the approved `## Regras` stays deleted.
- Pipeline state files: `spec-approval.json` and `approvals/` → only the `answer-gate.mjs` hook, from the user's answer (Bash naming `answer-gate` is denied); `unlocks.json`, `unlock-history.jsonl`, `test-lock.log` → only the hooks (`unlock-record.mjs`, `lock-restore.mjs`, the guard); `current.json` and `unlock-requests.json` → only `wf.mjs`. `gated-heavy/` → no tool: `config.json` only the user (`/heavy-config`); `queue.json`, `tickets.json` only `heavy-slot.mjs`.
- `git push`/`pull`/`reset`/`update-ref`/`branch -f`/`fetch` moving `development`/`main` → denied (also via `-C <dir>` or `cd`); `git merge <item branch>` → denied without a recorded approval of its `HEAD`.
- everything else (configs, `package.json`) → always writable.

The stage rules apply to **Bash too** (redirects, `tee`, `sed -i`, `mv`/`cp`).

**Worktree path rule.** A worktree (`.claude/worktrees/<name>/`):
**always** prefix Read/Edit/Write paths with its root. `guard-worktree-path.mjs` denies main-tree
edits and prints the corrected path.
