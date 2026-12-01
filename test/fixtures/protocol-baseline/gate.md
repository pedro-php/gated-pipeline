# Validation gate (ensemble) — read at stage `validation` only

Companion of [`pipeline.md`](pipeline.md) (the core). Everything about the gate lives here: tier,
mechanic, judge panel, vote, rounds, finding categories, scopes, and the incident history that
shaped them.

**Execution decides, not opinion.** Deterministic checks run **once** per round, as a script
(`gate-mechanic.mjs`) — a script cannot misreport an exit code. Judges may run code too, in a
read-only sandbox, and a finding counts only when a test reproduces it. Rounds ≥2 review **what the
fixes changed**, not the whole change again: a full re-review re-samples judges whose output varies
run to run, so it keeps finding new original defects while every fix adds its own — the gate never
converges.

## Tier — computed, not chosen

`node .claude/hooks/wf.mjs tier` computes `full|reduced` plus the risk axes from the diff paths
(`.claude/hooks/risk-paths.mjs`) and stores it in `state.gate.tier`; `gate-mechanic.mjs` uses it.
Write the tier and its axes into the item doc before spawning anyone. The same list bars the light
`/hotfix` lane (`wf.mjs stage validation` refuses a hotfix whose diff touches a risk path; escape
`--force-lane "<motivo>"`, recorded).

| Axis | Paths |
|---|---|
| schema | `server/prisma/**` |
| perms | `shared/perms.json`, `**/perms/**`, `**/*.guard.ts`, `**/guards/**` |
| money | `**/custos*/**`, `**/pix*/**`, `**/planos*/**` |
| socket | `socket/src/**`, `server/src/realtime/**` |
| ingestion | `server/src/chat/ingestion*`, `server/src/chat/receipt*`, `**/evolution/**`, `**/meta/**webhook*`, `**/canais/**` |
| concurrency | a changed file containing `@Cron`, `setInterval`, `setNx`, `FOR UPDATE` or `$transaction` |
| pipeline | `.claude/hooks/**` |

Any axis → **full**; none → **reduced**.

| Tier | Sonnet lenses (routed by the diff) | Opus |
|---|---|---|
| **reduced** | `tenancy-perms`, `concurrency`, `input-validation`, `contract` (sonnet) — only those whose area the diff touches | only escalations and refutes |
| **full** | same routing | two passes with different inputs: `depth` + `spec-blind` (opus) — `depth` gets the spec extract (absorbs the old conformance AC walk), `spec-blind` gets the diff only; plus refutes |

Agents: the routed lenses and the preflight are `validator-judge` (sonnet, effort `high`); `depth`,
`spec-blind` and every refute are `validator-depth` (opus, effort `xhigh`).

The two Opus passes differ in **input** on purpose: a second Opus sample of the same prompt only repeats the first (correlated errors), so it adds cost without coverage; a reviewer that never saw the spec does not inherit its mistakes. Uncertain Sonnet finding → escalate to one Opus refute.

```mermaid
flowchart TD
    S["wf.mjs round start<br/>(count + photograph; cap 3)"] --> R[resolve testScope]
    R --> M["gate-mechanic.mjs (script)<br/>lint · build · typecheck · test · test:db<br/>greps · gate-diff weakened · gate-mutate"]
    M --> F[FACTS + routed lenses]
    F -->|"judges: panel (rounds 1–2)"| J["Sonnet lenses (routed)<br/>+ full tier: depth + spec-blind (opus)"]
    F -->|"judges: none (round 3)"| X
    J --> D[main agent: dedup by file:line + claim]
    D --> P{"blocker/major<br/>with Repro:?"}
    P -- no --> N1[minor → noted + deferred]
    P -- yes --> K{"≥2 lenses?"}
    K -- no --> V["mandatory refute<br/>(validator-depth, writes a failing test)"]
    V -- refuted --> N2[noted, not blocking]
    V -- "real, hard to reproduce" --> U["## Riscos não provados"]
    V -- survives --> T
    K -- yes --> T["regression test"]
    T -- RED --> C[CONFIRMED → FAIL]
    T -- "cannot make it RED" --> N3["did not reproduce → deferred"]
    C --> X[VERDICT]
```

## Before round 1 — preflight and premutate

Round 1 should **verify**, not discover. Before `wf.mjs stage validation` (feature/fix):

1. **Preflight** — spawn **one** `validator-judge` with `LENS: preflight` (`model: "sonnet"`): the
   routed lenses combined, the spec extract, the diff. It does not vote; what it reproduces goes to
   the `implementer` agent (as in step 5), outside any counted round. Record it: `wf.mjs model preflight <id>`. `stage validation`
   refuses without it; skip on purpose with `--no-preflight "<motivo>"` (a page condition).
2. **Premutate** — `node .claude/hooks/wf.mjs round premutate` runs
   `node .claude/hooks/gate-mutate.mjs --pending` (the fix window on the working tree, no drift
   guard) and records `{ round, tree, exit, rewinds, result }`. Only the window's **first** premutate
   mutates it whole (`fullRun: { reason }`); the next ones are **incremental**
   (`incremental: { baseTree, remutated, carried[, reset] }`): Stryker gets the lines changed since
   the record's tree, the previous survivors and the touched dead mutants (a line removed, rewritten
   or inserted inside a span; at its edge, an inserted line, or a rewritten one if the span has
   several lines). Survivors and touched dead spans, with up to 8 lines added at each edge, are
   never drawn out by the sample; other new lines are drawn as usual. A new node that starts on a
   carried line is mutated only by a full run of the window (accepted risk). Every other verdict is
   carried from `<pkg>/reports/mutation/gate-carry.json` + the merged `mutation.json`, so the window
   is proven by the sum of the runs, and a carried dead mutant is not re-proven against changes
   outside the remutated lines. Nothing changed outside `docs/` → no Stryker, the record's
   survivors classified again (justifying one costs no Stryker). Full-run reasons: `no-record`,
   `previous-exit-2`, `previous-unreadable` (a record from before this, without `rewinds`, too),
   `other-round`, `other-base` (`development` moved, `round retry`), `rewind`, `unreadable-base`; a
   package loses its history alone (`reset`: no/stale/corrupt mark, report or sample changed, its
   test config changed, a guarding test deleted). Exit 1 = an unjustified
   survivor in a **risk-axis** file (elsewhere a survivor is a warning and the exit stays 0): have
   tests added that kill it (step 5), then run it again. `stage validation` refuses a missing record,
   one from another tree, or exit 2; exit 1 opens only with `--survivors "<motivo>"`, which
   **excuses nothing** — the round re-runs Stryker and the survivor still fails unless justified the
   usual way. `/hotfix` is exempt. A mechanical failure (a git error included) is reported as one, never as
   "tree changed". Coming back after `--rewind` (from `docs` too), prove the tree again with
   `round premutate`: its window is then the round still open.

## Rounds

**0. Open the round** — `node .claude/hooks/wf.mjs round start` **before** anything else in every
round. It counts the round, photographs the tree (what the next round diffs against), refuses past
the cap with `ROUND CAP REACHED`, and returns `fixerIfFail` (step 5) and `judges`: `judges: "panel"`
for rounds 1–2 and `judges: "none"` for round 3 — round 3 is mechanic only, no judges: a third
judged round mostly reviews the gate's own fixes. It refuses a photograph identical to the previous
one (nothing was fixed; no round is counted), and `gate-diff`/`gate-mutate` exit 2 if the tree
changes outside `docs/` after it — open the round only after the fixes and the RED regression tests
are written, and do not edit code while it runs. Every `round start` also needs a `round premutate`
of the window it closes (round N needs `premutate.round === N-1`) on the **same tree** it photographs;
exit 1 needs `--survivors "<motivo>"` (or a waiver given on that same window and tree), exit 2 never
opens. With the proof on that tree clean, the round's `gate-mutate` reuses it (`reused: "premutate"`)
instead of paying Stryker twice.

**0b. Infrastructure failure** — a round lost to the environment (Stryker dry-run timeout, registry
401, a missing env var) is re-run in place with `wf.mjs round retry "<motivo>"`: same round number,
same `fixerIfFail`/`judges`, the photograph replaced. **Once per round**, only in `validation` with a
round open. Only config or environment may change since the photograph — `package.json`/lockfile,
`stryker`/`jest`/`vitest` configs, `.env*`, compose files, `Dockerfile`; anything else outside
`docs/` (source, tests, hooks, schema, migrations, protocol, scripts) is a fix and opens the next
round. Each retry is a page condition.

**1. Resolve scope** — `wf.mjs pref-get testScope`: `all` or `specific`. It was asked in `specs`;
null means `specific` — never ask here, the run does not stop for the user.

**2. Mechanic** — run `node .claude/hooks/gate-mechanic.mjs` yourself (`--json` for the JSON FACTS).
It runs everything in [Mechanic checklist](#mechanic-checklist) below and prints the FACTS block plus
the routed `Lenses:` line. No agent, no verdict — the vote is yours.

**Heavy steps run in the background.** Launch `node .claude/hooks/gate-mechanic.mjs` and
`node .claude/hooks/wf.mjs round premutate` with Bash `run_in_background: true` — never in the
foreground, where the 10-minute Bash ceiling hits while the step waits in the queue. Meanwhile do
independent work (spec extract, judge prompts, doc rows), never anything that edits the tree under
test; the harness wakes you with a notification when the command exits, and then you read its output.
The Stop hook releases a stop while a heavy step of this worktree is alive, without counting it.

**Waiting past the ceiling** in one wait episode of the queue (`waitCeilingHours` of the machine
config, 12 h by default) — the Stop hook stops releasing and blocks: end the run with
`node .claude/hooks/wf.mjs bail "fila pesada há <N>h"`, which stops this worktree's own step, frees
its slot and goes to `docs`. Never another worktree's step.

**Subagents poll.** A subagent that runs a heavy step — the fixer (its tests, through
`heavy-slot.mjs run --`), the preflight judge, a refuter — launches it in the background and then polls its output file
until the process exits, never ending its turn while the step still runs: a subagent is not woken by a
background task after it stops, and the main agent would be left without the result. A step that
ends with exit 75 and the stderr line `heavy: preempted by hotfix <name>, requeued` did not fail: a
hotfix took its slot — launch the same command again the same way and keep polling.

**Exit 75 — preempted, not failed.** The queue preempts the newest normal step of another worktree
for a waiting `/hotfix incident`: that step ends its command, puts the tree back (Stryker leftovers
included), frees its slot and ends with exit 75 (`EX_TEMPFAIL`), keeping its place in the queue for
30 min (a ticket with its original `seq`). Whatever exits 75 — `gate-mechanic.mjs` (no FACTS, nothing
counted), `wf.mjs round premutate` (nothing recorded in `gate.premutate`), `heavy-slot.mjs run --`,
a `--target` hunt — run the same command again, right away. Never read 75 as a mechanical failure,
never `round retry` for it and never `round start` to get past it: the round was not spent. A
`stage validation` or `round start` refused for a missing or old proof says `exited 75` — the same
re-run is the way out.

**The queue.** Heavy steps — the mechanic's test phase, `test:db`, the hook suite and `gate-mutate`
(`round premutate` included) — share one queue for the whole machine (`.claude/hooks/heavy-slot.mjs`;
see `docs/knowledge/pipeline.md` › Fila de passos pesados): the steps of an active `/hotfix`
(`incident` or `small`) are admitted before every normal one, FIFO by arrival inside each lane; only
a `/hotfix incident` that waited past `preemptGraceMinutes` makes the queue preempt a normal step.
Slots (2 by default), memory limits, Stryker concurrency, the `held` warning, the wait ceiling and
the preemption grace come from the machine config —
`node .claude/hooks/heavy-slot.mjs config` prints it; only the user changes it, through
`/heavy-config`. See the queue with `node .claude/hooks/heavy-slot.mjs status`. An ad-hoc test run of the main agent inside a
worktree goes through it too: `node .claude/hooks/heavy-slot.mjs run -- <command>` (the
`guard-heavy.mjs` hook denies the raw `npm test` / `npx jest|vitest` there). A step waiting in the
queue prints `heavy: #<n> in queue, behind <worktree> (…)` on stderr; never kill a waiting or running
heavy step to unblock the queue — yours or another worktree's — a long hold shows `held >20m`
(`warnMinutes`) and is the user's call. The preemption is the queue's alone, never the agent's.

**Sampling and the targeted survivor hunt.** Outside risk paths `gate-mutate` mutates a sample: a
package with more than `mutateSample / 2` changed lines in files with no risk axis has only that many
drawn (same tree, same lines); a risk-axis file is always mutated whole. FACTS then shows
`sample <pkg>: …` and the score is an estimate. When — and only when — FACTS shows a `sample `
segment **and** at least one `warning` survivor, spawn the targeted-hunt agent (opus), at
most once per round, with the `warning` survivors (`path:line — mutator → replacement`), the changed
lines outside the sample (the `leftOut` list of `<pkg>/reports/mutation/gate-sample.json`, already
repo-relative `path:line` — in every round, round 1 included) and the item's test paths. Record its
model (`node .claude/hooks/wf.mjs model <hunter-role> <id>`), save the list it returns to a file in
the scratchpad — never inside the tree: a new file there moves the window — and run
`node .claude/hooks/heavy-slot.mjs run -- node .claude/hooks/gate-mutate.mjs --target <file>`.
It mutates only the predicted lines that are changed, outside a risk axis and outside the sample (the
rest come back in `rejected`), exits 0 with or without survivors and records what it confirmed beside
the report, where the summary page reads it — it adds nothing to the FACTS, which were printed before
it. The hunt does not vote: cast the vote from the FACTS and the judges, and never open a round for
what it finds — the result is a warning. But the run rewrites source files while it works (Stryker
mutates in place), so it never runs beside an edit: it must finish before any fixer is started,
before the next `round premutate` and before the next `round start`. A `gate-mutate` started while
it is still alive refuses with `a gate-mutate run is live` (exit 2) — wait for the hunt, then run it
again. A prediction is never a finding — only what Stryker confirmed is shown.

**3. Judges** (`judges: "panel"` only) — spawn the routed lenses **in one message** so they run
concurrently with independent contexts: `subagent_type: "validator-judge"` (sonnet) for
`tenancy-perms`, `concurrency`, `input-validation`, `contract`; `subagent_type: "validator-depth"`
(opus) for `depth` and `spec-blind`. Identical prompt except the `LENS:` line. Every judge gets: the output of
`node .claude/hooks/spec-extract.mjs <doc>` (Especificações with the example tables, Regras, Interface — never the whole doc,
whose round history would anchor it; `spec-blind` gets **no** spec at all), changed packages, test
paths, scope, and the mechanic's full `FACTS` block pasted verbatim. Record each judge's first line
with `wf.mjs model <lens> <id>`.
- **Judges may execute** in a read-only sandbox: run the item's tests with `LOG_LEVEL=debug`, write
  scratch tests/scripts **outside the repo**, never edit the tree. A `blocker`/`major` arrives as a
  failing test (or a `Repro:` concrete enough to become one). Decision logs (`**Log:**` points) are
  hints about where to look, never proof.
- **Round 2: `SCOPE: fix-diff`.** Paste the output of `node .claude/hooks/gate-diff.mjs lines`
  (the fix diff) and the list of findings the fixes answer. Judges review those lines plus the
  direct callers/callees of what changed: did the fix really fix it, did it break something next
  to it, does a test pin it. **Exception:** when the fix diff touches schema/migration, concurrency, tenancy/perms or money, round 2 runs the round-1 panel over the whole change — write that decision into the doc.
Never let a judge see another judge's output — that collapses the ensemble to one opinion.

**4. Vote** — main agent, not a subagent:

| Signal | Rule |
|---|---|
| Mechanic reports non-zero exit (lint/build/typecheck/test/`test:db`/e2e) | **FAIL** immediately, no vote — deterministic beats opinion |
| Convention grep hit (incl. a new test reading `src/` as text), unjustified weakened test, unjustified surviving mutant, `gate-diff`/`gate-mutate` exit 2 (Stryker failed, tree changed after `round start`, dead run restored, instrumented target, phantom still standing after the `--disableBail` retry) | **FAIL** — mechanical, not debatable |
| Any `justified` weakened test — `gate-diff.mjs weakened` marks `justified` every weakening in a file of the unlock history, with `justification` = `destravado: <motivo do pedido>` (the test owner changed it on purpose); a deleted locked test the approved spec removes (the `lock-restore` exception) is `justified` with `removido pela spec: <motivo>` | not a FAIL and not a stop: read every `justified` entry in FACTS, never just the verdict, and summarize each one in the doc's `## Testes enfraquecidos` (file, what changed, why) — `finish` refuses that section empty, and the page shows it. A weakening in a file nobody unlocked stays `unjustified` → FAIL: restore the assertion, or route it through `wf.mjs unlock-request` + the `test-owner` |
| Any `justified` survivor — a `## Mutantes equivalentes` entry with `newThisRound: true` or an earlier one (an entry is keyed by `path:line` only, so an old entry can excuse a different mutant a later fix put on that line) | spawn **one** `validator-depth` (`LENS: depth`, opus) to refute the equivalence of the `mutator → replacement` FACTS shows for that survivor — a failing test where the mutant changes observable behavior. Refuted → the survivor counts as unjustified → FAIL |
| `blocker`/`major` without `Repro:` (concrete input/state → concrete wrong output) | downgraded to `minor` |
| `blocker`/`major` from exactly one lens | the refute pass is **mandatory**: spawn **one** `validator-depth` (`LENS: depth`, opus) prompted to **refute** it by attempting a failing test, not by arguing, and tell it to ignore any fix already made. No test and no argument that breaks the claim → it stands. Refuted → "noted", not blocking. Real but hard to reproduce (race, cross-tenant leak) → the doc's `## Riscos não provados`, which is a merge condition. "Fixing costs less than arguing" is not a reason to skip it — every unneeded fix is a chance for a category-**B** defect |
| `blocker`/`major` from ≥2 lenses, or surviving the refute | **reproduce it**: the regression test first (the judge's or refuter's failing test when there is one). RED on the current code → **CONFIRMED** → FAIL. Cannot make it RED → "did not reproduce": noted + deferred work — characterize it, do not fix it. Non-behavioral findings (doc/contract drift, Swagger/AsyncAPI accuracy, conventions) are confirmed without a test |
| Round 2, a finding **outside** the fix diff that predates it | `blocker` → handled as above; `major`/`minor` → deferred work |
| Round 2 under the full-panel exception (fix diff touches schema, concurrency, tenancy/perms or money): a finding **outside** the fix diff | fails only as a `blocker` with a RED test; `major`/`minor` → deferred work — the whole-change panel checks the fix's reach, it does not reopen the scope |
| Category **G** finding that touches only `docs/**` | not a FAIL: the main agent fixes it inside the round (docs sit outside the drift guard) and records it as `G — corrigido na rodada` |
| Surviving mutant on an **arid** line (inside a `logger.<m>(`/`this.logger.<m>(`/`console.<m>(` call or an `@Api<X>(` decorator, opener ≤ 30 lines above — `isAridLine`) | never counts: FACTS lists it under `arid` |
| Unjustified survivor in a file with **no risk axis** (the axis is computed per survivor file, from its content on disk) | a **warning**, never a FAIL — in every round and in `--pending`: FACTS lists it under `warning`, the exit stays 0 and the page shows the count (`N mutante(s) vivo(s) fora de caminho de risco (aviso) em <pacote>`; with a sample, the estimate of the total) plus a generated line in the findings section naming up to 5 of them (`Mutantes vivos (aviso): <path>:<linha>, … (+K)`). Spend no round on it. In a risk-axis file (`.claude/hooks/**` included) it stays `unjustified` → FAIL |
| `minor` from 1 judge | noted, never fails the gate alone — **and recorded in the doc's deferred work, with the reason it was not fixed** |
| Judges contradict on the same code | surface the disagreement in the report — never average it away |

Dedup by `(file:line, claim)` — same defect described differently at the same site counts
as one finding, agreed by two lenses. Take the **highest** severity any judge assigned to a
confirmed finding; never average.

**5. Fix + re-run — hard cap 3 rounds, counted by `wf`** — every CONFIRMED finding gets fixed, then
re-run from step 0. Stay at stage `validation` while fixing — **never** `wf.mjs stage
implementation` to go back (refused without `--rewind "<motivo>"`, which lands on the page;
`stage specs --rewind` is refused once the spec is approved — a spec that must reopen is a
`wf.mjs bail`). The test lock still holds: a fix never edits an existing test (only the
`test-owner` agent does, after `wf.mjs unlock-request`). State the round in the doc ("gate round 2/3").
Every fix is **proven before the next round**: after the fixer hands back, the main agent runs
`wf.mjs round premutate` (it mutates the fix window on the working tree); an unjustified survivor
goes back to the fixer as a missing test. That is what keeps round 3 — the mechanic alone, with no
fixer after it — from discovering that round 2's fix pins nothing. Who fixes follows `fixerIfFail`:
- `fixerIfFail: "implementer"` (every round below the cap) — the main agent **never fixes**: it read this
  file, and a fixer that knows how the work is checked aims at the check instead of the spec. Spawn the
  `implementer` agent (`subagent_type: "implementer"`, opus, fresh context each time) with the spec
  extract, the diagnosis and the RED test of each CONFIRMED finding (never a finding's prose alone),
  `docs/knowledge/conventions.md` + the package file. Write its brief in plain terms of behaviour —
  "this test fails, here is why", "no test fails when `<path:line>` becomes `<replacement>`: add one" —
  and leave out this file's vocabulary, the round history and who found what. It reconsiders the
  design behind the failures instead of patching each one, never edits an existing test, never adds
  `// Stryker disable` (a silenced line still fails) and works in the worktree paths only.
  `## Testes alterados entre rodadas` and `## Mutantes equivalentes` are the main agent's to write, and a
  `## Mutantes equivalentes` entry is settled by the refute row of step 4 — never granted to excuse a fix.
- `fixerIfFail: "none"` (the round at the cap FAILs) — nobody fixes. Write surviving findings into the doc's
  deferred work and explain each one in `## Avisos do teto` (what still fails, why it was not fixed —
  ids and paths; `finish` refuses the section empty and the page shows it), advance to `docs`, record
  verdict **ROUND CAP REACHED**. The cap cannot be extended: `wf.mjs round start` refuses a 4th round
  and there is no extension flag. The user settles it on the page, at the merge question (see
  [History](#history--why-the-gate-looks-like-this)).

**6. Record the round** in the doc's `Rodadas do portão` table — one row per finding:
`rodada | achado | lente | categoria | teste RED | resultado`. Categories:

| Cat. | Meaning |
|---|---|
| **A** | defect in the original implementation |
| **B** | defect created by a previous round's fix |
| **C** | test that does not pin (passes with and without the fix; weak or missing assertion) |
| **D** | spec gap that needed a user decision |
| **E** | did not reproduce / refuted |
| **F** | mechanical (flake, environment) |
| **G** | doc/contract drift |

The `lente` column is what `node .claude/hooks/gate-stats.mjs` reads to compute the reproduce rate
per lens (found vs CONFIRMED): a lens whose findings mostly end refuted or unreproduced is noise —
sharpen its checklist or drop it.

Record in the doc (the user reads it on the page, not in the transcript): verdict, mechanic
one-liner, confirmed findings, judge disagreements, refuted-but-noted items, `## Riscos não provados`.

## Prove every fix backwards — by command

A test that passes with AND without the fix pins nothing — repair it or delete it. In `server/`,
`socket/`, `frontend/` and `packages/<nome>/` source the proof is **mutation**: `gate-mutate.mjs` runs Stryker from
round 1 — round 1 over the whole change vs `development`, later rounds over exactly the lines the
previous round's fixes changed. In a file with a risk axis, a mutant that survives, has no covering
test, or was silenced with `// Stryker disable` **fails the gate** unless the doc's `## Mutantes equivalentes` lists its
`path:line` with the reason the mutation cannot change observable behavior **and** the refute judge
cannot break it; in a file with no risk axis it is a warning on the page. Everything `gate-mutate` reports as `notMutated` — `deleted`, `deletion-only`,
`non-code`, `test-only`, `not-source`, `outside-packages`, `no-stryker` — still gets the manual proof, recorded in
the round table: revert the fix, confirm RED (`.claude/hooks/` via
`node .claude/hooks/backwards-proof.mjs`; e2e specs and Go by hand). "nothing to mutate" means only
that the diff has no source at all.

**Fixes never weaken tests.** A fix may add tests; it may not remove or loosen an assertion (every
line of an `expect(...)` statement counts), remove a test case, delete a test file, add
`skip`/`only`/`todo`/`skipIf`/`runIf`, or change which tests run through config (`jest`/`vite`/
`vitest`/`stryker` config files, test keys in `package.json`). `gate-diff.mjs weakened` runs from
round 1 — round 1 against the snapshot taken when `implementation` started, later rounds against
the previous round's photograph; a hit **fails the gate** unless the file is in the unlock history
(`destravado: <motivo>` — the `test-owner` changed it) or the doc's `## Testes alterados entre rodadas`
lists it; either way it is summarized in `## Testes enfraquecidos`.

**Merging `development` mid-run.** Prefer merging `development` into the branch before `round start`:
every photograph records `merge-base HEAD development` (`gate.bases[round-1]`, `testLock.base`) and its
HEAD (`gate.heads[round-1]`, `testLock.head`), and when a window's two ends have different bases — a
merge commit, a fast-forward or a rebase onto `development` — `gate-diff.mjs weakened`/`lines`,
`gate-mutate.mjs` and `summary-facts.mjs` compare a path the item had not touched from the new base, so
what the merge brought is not a weakening or a mutation target. Such paths are listed in `viaMerge`
(`weakened` JSON); `--pending` JSON carries `toBase` and a moved base forces a full run (`base-moved`).
Paths the item had already changed are compared as before, and so are paths the item itself committed
before the base moved (its commits not made on top of the new base): `development` may hold those
commits — a branch cut from the item merged first, a cherry-pick by another item, even one a rebase then
dropped — so they stay the item's, never `viaMerge` (fails closed). The item's commits are its
first-parent, non-merge commits plus every commit the branch reflog shows the branch moved onto,
except what a fast-forward brought (a rebase counts its picks on top of `onto`); the photographs' heads
prove the reflog covers the window. When it does not (a state without heads, an expired reflog, HEAD
off the branch) and the first-parent line runs through `development`'s (fast-forward, rebase), the
window is compared plainly. A merge after `round start` still works but costs a full premutate run.

## Mechanic checklist

What `node .claude/hooks/gate-mechanic.mjs` does. It never opens a round, never moves a stage and
never writes pipeline state — that is the main agent's job. It never judges.

**Commands, by scope** — per package of the registry (`.claude/hooks/packages.mjs`: the three
apps and every `packages/<nome>/`), in registry order (packages of `packages/` first, providers
before consumers, then `server`, `socket`, `frontend`):
`npm --prefix <server|socket|frontend> run lint|build|test`, and
`npm --prefix packages/<nome> run lint|build|typecheck` + `npm --prefix packages/<nome> test`
(each script only if the package has it; `lint:ci` before `lint`).
For `server` lint it runs `npm --prefix server run lint:ci` — never plain `lint`, which is
`eslint --fix` and rewrites the tree under review (that is also drift, exit 2). When `server`
changed it also runs `npm --prefix server run typecheck`, and when `socket` changed
`npm --prefix socket run typecheck`: `@swc/jest` transpiles without
type checking and the build tsconfigs exclude specs, so only this sees a spec that stopped typing. When a `*.repository.ts`, a `server/**/*.db-spec.ts`, `server/prisma/**` or `server/test/db/**` changed
(diff against `merge-base HEAD development`, deletions included) it runs `npm --prefix server run test:db`
against `DATABASE_URL_TEST` if reachable, else against a Postgres **container descartável**
(`gate-testdb.mjs`: `docker` or `GATE_DOCKER_CMD`, random password via env only, `GATE_TESTDB_READY_MS`,
removed at the end and on SIGINT/SIGTERM; leftovers of this worktree with a dead owner are swept first).
No reachable DB and no container is a mechanical failure (`fail — <motivo>`), never a skip.
A `test:db` whose output carries the harness's skip mark (`*.db-spec.ts suites are skipped`, printed by
`server/test/db/global-setup.ts` when it cannot connect — e.g. a TCP-reachable DB that refuses the login)
ran no db-spec: `fail — test:db pulou os db-specs → exit <code>`, whatever the exit.
Every command runs by argv, never through a shell: `npm` is the login shell's
(`bash -lc 'command -v npm'`, probed once), `node` the Node running the mechanic.

- **all** — lint + build every changed package, then all unit tests, all hook tests
  (`node --test .claude/hooks/*.test.mjs`), then e2e: `node scripts/e2e/run.mjs` (isolated
  `docker compose` stack + Playwright).
- **specific** (default) — lint + build changed packages only, then only this change's tests
  (hook tests of the item via `node --test <files>`). No e2e.
- **all** and **specific**: a changed `packages/<nome>` runs its **whole** suite, and so does every
  consumer of it (an app or package with a `file:` dependency on it, direct or not) — lint, build,
  typecheck and whole suite, after the package, each once.
- **all** and **specific**: when `docs/knowledge/**` changed, the whole `server` and `socket`
  suites run too — several specs read the knowledge cards and break when one moves.
- A registry that does not close (`packages/<x>/src/**` in the diff without `package.json`, an
  unreadable `package.json`, a name outside `^[a-z0-9-]+$`, a symlink, a `file:` cycle) is the
  FACTS line `- Registry: …` and a mechanical failure.

Each command runs **once**: they are deterministic, and a second `scripts/e2e/run.mjs` in the same
worktree collides on compose project + ports.

### Convention checks — mechanical, run for every scope
Run each on **changed files** (`git status --porcelain` / `git diff --name-only`).
Report every hit. Deterministic — no skip, no soften, no interpretation.

1. **AC coverage** — extract every `AC-<n>` ID from spec doc, grep this change's test
   files for each (`grep -rn "AC-<n>" <test paths>`). Report which ACs have ≥1 hit and
   which have zero. Doc has no `AC-n` IDs (fix/hotfix docs often don't) → report `skipped`.
2. **Repositories only** — DB access outside repository classes forbidden:
   `grep -rnE "prisma\.|\$queryRaw|\$executeRaw" server/src --include="*.ts" | grep -v "\.repository\.ts"`
   → report every hit with `file:line`.
3. **Swagger** — changed `*.controller.ts` with route decorator
   (`@Get|@Post|@Put|@Patch|@Delete`) must also have `@Api` decorators. Grep each changed
   controller; report routed controllers with zero `@Api` hits.
4. **AsyncAPI** — new/changed socket event name (emitted or handled in `socket/src` or
   `server/src`) must appear somewhere under `docs/knowledge/contracts/socket-events/` (the whole
   folder is searched). Report events missing there.
5. **Pinned versions** — changed `package.json` files: `grep -nE '"[~^][0-9]' <file>` → report
   every hit. Changed Dockerfiles/compose images must pin full patch tag (no `latest`, no
   bare major) — report violations.
6. **Docs language** — changed `docs/**` markdown must be pt-BR (code/paths/identifiers/`AC-n`
   stay verbatim). Report English body prose in changed docs.
6b. **Source read as text** — an added line in a test that reads a `src/` file as text
   (`readFileSync`/`readSource` with a `src/` path) → report it; reading `prisma/migrations/**` SQL
   does not count.
6c. **Spec rows** — `node .claude/hooks/spec-rows.mjs check`, every round: `spec-rows/<slug>.json`
   must equal what the doc generates (an edited cell, a missing file, a contested row that does not
   exist). A difference is `Spec rows: drift` and a non-zero exit — a mechanical failure: fix the
   code, never the JSON.
6d. **OKF structure** — every round, the `docs/` bundle in structure mode
   (`node .claude/hooks/okf-check.mjs --root docs --structure`, card `docs/knowledge/okf.md`):
   frontmatter, types, links, personal data. A problem is `OKF (structure): fail — …` and a
   mechanical failure, with no vote. A repository without `docs/index.md` is `skipped`. The gate
   never runs the migration script: a stale index, a pending stamp and the provisional
   `description` are left to `wf.mjs finish` (not a finding).

### Integrity checks — every round, from round 1
Both read the photographs `wf.mjs` stored (round 1: the snapshot taken when `implementation`
started; later rounds: the previous `round start`); neither changes code.

7. **Weakened tests** — `node .claude/hooks/gate-diff.mjs weakened`. Exit 1 = unjustified hits.
   Report every `unjustified` hit (`path — kind — line — text`) **and every `justified` one with
   its `justification`** (the doc line that excused it), marked **new this round** when `newThisRound` is
   true. Exit 2 = the tree changed after `round start` (quote the paths). Never fold justified entries into `clean`:
   a justification is an excuse the gate accepted, and the main agent must see each one.
8. **Mutation** — `node .claude/hooks/gate-mutate.mjs`. Round 1 mutates the whole change vs
   `development`; later rounds the fix lines. The three `stryker.config.mjs` share
   `.claude/hooks/stryker-gate-options.mjs` (runner concurrency from the machine config's
   `mutateConcurrency`, runner reuse and heap, type checks only on the mutated files). Stryker can take
   minutes, and the mechanic waits for its
   exit. It runs **last and alone** — after every lint/build/test command has exited: it mutates
   source in place, and a test that reads source as text would see instrumented code. Exit 2 also
   covers a tree that changed after `round start`, a dead run it restored, and a target still
   holding `stryMutAct_`. A **phantom** (`Survived` with `testsCompleted: 0` — vitest's `bail: 1`
   dropped every result on a fresh worker) is never a survivor: `gate-mutate` re-runs Stryker once,
   on that package's phantom spans only, with `--disableBail`, and takes the retry's verdict per
   mutant (killed → killed; survived with tests run → a real survivor, judged as usual; still
   `testsCompleted: 0`, or the retry failed → exit 2, listed in `phantoms`). `phantomRetry` records
   each retry `{ pkg, mutate, killed, survived, phantoms, error? }`; the package's `mutation.json`
   then holds the merged report and `mutation-phantom-retry.json` the retry's own. `server` tests need the Prisma client that `lint:ci` generates
   (`Cannot find module '.prisma/client/default'` = it was never generated in this tree — reported
   as exit 2, never worked around). Exit 0 clean or only warnings · 1 unjustified survivors (risk-axis files) · 2 mechanical failure
   (quote every `errors[].reason` from stdout, then the stderr tail). Report every `unjustified`
   survivor (`path:line — status — mutator → replacement`; a `RuntimeError` — the runner died, often
   by the heap cap or `MemoryMax` — never counts as killed and shows its reason `worker morto por
   memória/erro de runtime` after the status), every `justified` one with its
   `mutator → replacement` and its `justification` (an entry is keyed by `path:line` only, so the
   mutator is what shows a reused entry now excusing a different mutant), and every `notMutated` entry with its `reason` (`deleted`, `deletion-only`,
   `non-code`, `test-only`, `not-source`, `outside-packages`, `no-stryker`) — each needs the manual proof. Also:
   `arid` survivors (never count), `warning` survivors (unjustified, in a file with no risk axis — never
   a FAIL, counted on the page), `reused premutate` (the round's proof is the clean `--pending` run
   on the same tree), and `excludedTests` — guarding tests that read a `src/` file as text
   (`readFileSync`/`readSource`/`openSync`), left out of `GATE_MUTATE_TESTS` because in-place
   instrumentation breaks them on the dry run; those files' mutants are judged by the remaining tests
   only, and a package left with no test takes the `NoTest` branch, never an empty Stryker run.
9. **Lenses** — the judge lenses routed by the diff (`tenancy-perms`, `concurrency`,
   `input-validation`, `contract`; plus `depth` and `spec-blind` on the full tier).

### FACTS — the shape the mechanic prints
```
FACTS
Scope: <all|specific> · Round: <n> · Tier: <full|reduced> (<axes>)
Commands:
- <exact command> → exit <code> <one-line summary>
Failing tests: (omit if none)
- <suite › test name — assertion message, file:line>
Convention greps:
- AC coverage: covered <AC-1,AC-3> · uncovered <AC-2> | skipped (no AC IDs)
- Repositories: clean | <file:line ...>
- Swagger: clean | <file — routed, zero @Api>
- AsyncAPI: clean | <event name missing from contracts/socket-events/>
- Pinned versions: clean | <file:line ...>
- Docs language: clean | <file:line ...>
- Source-text tests: clean | <file:line ...>
- OKF (structure): clean | skipped (docs/index.md ausente) | fail — <file rule detail · … (at most 10)> · +<n>
- Spec rows: clean | drift <problem ...>
- Registry: <problem · problem ...> (only when the package registry is not clean — a mechanical failure)
- DB tests: ran → exit <code>[ (container descartável)] | fail — docker ausente | fail — container não subiu (<motivo>) | fail — container não ficou pronto (pg_isready em <ms> ms) | fail — test:db pulou os db-specs → exit <code>[ (container descartável)] | no repository changed
- Weakened tests: clean | <path — kind — line — text ...> · justified <path — kind — line — doc line> (mark each "new this round")
- Mutants: clean | skipped (nothing to mutate) | exit 2 <reason> | <path:line — status [(worker morto por memória/erro de runtime)] — mutator → replacement ...> · justified <path:line — mutator → replacement — doc line> (mark each "new this round"; a `NoTest` survivor has no mutator: justified <path:line — doc line>) · arid <path:line — mutator> · warning <path:line — mutator → replacement> · sample <pkg>: <sampled>/<population> lines, <mutants> mutants, score <n>% ±<m> · notMutated <path — reason ...> · phantom retry <pkg>: <n> retried → <k> killed, <s> survived, <p> phantom[ — failed: <error>] · reused premutate · incremental: <r> remutated, <c> carried, base <8 of tree>[, reset <pkg>=<reason>] | full run: <reason> (last; never on exit 2)
Lenses: <routed lenses>
Changed files:
- <path> (+N/-M)
```
Facts only, error output verbatim. Never `VERDICT` — the main agent computes the verdict from the
facts plus the judges' findings.

## Validation scopes
- **all** → lint + build + all unit tests + e2e (`node scripts/e2e/run.mjs`, per-worktree isolated).
- **specific** (default) → lint + build (changed packages) + only this change's tests.

A stored `none` from before counts as `specific` (the scope was removed).

Every scope also runs `npm --prefix server run typecheck` when `server` changed and
`npm --prefix socket run typecheck` when `socket` changed.

## `/hotfix` gate

One round, run from the hotfix `SKILL.md`: the main agent runs lint/build/tests itself while **one**
Opus judge (`validator-depth`, `LENS: depth`, `MODE: hotfix`) runs concurrently; only blockers fail. `incident` →
majors/minors go to a follow-up `/fix`; `small` → majors are fixed in the same round. The convention
checks above apply only where the diff touches them.

## History — why the gate looks like this

- **Tests that pin nothing.** Feature `funil-conversas` burned **11 gate rounds** on four edits that
  silently never applied while their tests stayed green, and `caixa-no-filtro` round 2 claimed
  reversal proofs that were never run — hence proof by command (`gate-mutate`, `backwards-proof`),
  not by sentence. `backwards-proof.mjs` caught three tests in `hook-stop-loop` passing by accident
  (fixture missing `session_id`, assertion at wrong stage, regex matching unrelated text): GREEN
  with and without the fix = the test pins nothing.
- **The fix was proven one round late.** Since the hard cap (14/09) 25 of 92 items hit ROUND CAP;
  the commonest round-3 failure was a survivor on round 2's fix lines — mutated only in round 3, with
  no fixer left. Hence `round premutate` (the fix is proven before the round), arid lines, `round retry`
  for infrastructure, and the preflight judge (gate-convergencia-v2).
- **Rounds do not converge by re-review.** In Aug–Sep 2026, 34–41% of the findings in rounds ≥2
  were defects created by the previous round's fix, and 0% of the findings in rounds ≥4 were spec
  gaps. Three FAILs is usually the gate reviewing its own fixes — hence the cap, a fixer with a fresh
  context and the mechanic-only round 3.
- **Opus judges are the bulk of the cost.** Two UI-only features in the `funil` series ran the full
  tier and produced **zero** blockers between them — hence the computed tier and routed lenses.
- **Same-prompt samples correlate.** Two `adversarial` samples of the same prompt counted as one
  lens in the vote; the `depth`/`spec-blind` split replaces them with two different inputs.
- **The run stopped in the middle, waiting for a click.** A justified weakening, a scope asked late,
  a queue wait and the manual checklist each parked a run until the user came back. Since
  `pipeline-exemplos-autonomia` the user is asked everything in `specs` and at the merge question;
  in between every decision becomes a line of the page (`## Testes enfraquecidos`,
  `## Avisos do teto`, the warning count) or a `wf.mjs bail`.
- **A fixer that knows the check aims at the check.** The Opus 5.5 system card reports that naming
  the evaluator in the prompt takes mentions of it from 4.5% to 73–84% — hence the `implementer`
  agent, briefed with spec, tests and conventions only, for the first implementation and for every fix.
- **Survivors in low-risk code ate the rounds.** Killing them cost rounds and produced category-**B**
  defects; outside the risk axes a survivor is now a warning on the page.
