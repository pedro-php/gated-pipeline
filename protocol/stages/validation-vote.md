**4. Vote** — main agent, not a subagent:

| Signal | Rule |
|---|---|
| Mechanic reports non-zero exit (lint/build/typecheck/test/`test:db`/e2e) | **FAIL** immediately, no vote |
| Convention grep hit (incl. a new test reading `src/` as text), unjustified weakened test, unjustified surviving mutant, `gate-diff`/`gate-mutate` exit 2 (Stryker failed, tree changed after `round start`, dead run restored, instrumented target, phantom still standing after the `--disableBail` retry) | **FAIL** |
| Any `justified` weakened test (a weakening in a file of the unlock history, `unlocked: <reason>`, or a deleted locked test the approved spec removes, `removed by the spec: <reason>`) | not a FAIL: summarize every `justified` FACTS entry in the doc's `## Weakened tests` (file, what changed, why); `finish` refuses it empty. A weakening in a file nobody unlocked stays `unjustified` → FAIL: restore the assertion, or route it through `gated wf unlock-request` + the `test-owner` |
| Any `justified` survivor (a `## Equivalent mutants` entry, new or earlier) | add it to the round's refute batch with the `mutator → replacement` FACTS shows: a failing test where the mutant changes observable behavior refutes its equivalence → unjustified → FAIL. No `Refute <id>:` line → not justified yet: the next batched run, then unjustified |
| `blocker`/`major` without `Repro:` (concrete input/state → concrete wrong output) | downgraded to `minor` |
| `blocker`/`major` from exactly one lens | refute **mandatory**: add it to the refute batch (a failing test, not arguing, ignoring any fix already made). Nothing breaks the claim → it stands. Refuted → "noted", not blocking. Real but hard to reproduce → `## Unproven risks` |
| `blocker`/`major` from ≥2 lenses, or surviving the refute | **reproduce it**: regression test first (the judge's or refuter's failing test, if any). RED on the current code → **CONFIRMED** → FAIL. No RED → "did not reproduce": noted + deferred work — characterize it, do not fix it. Non-behavioral findings (doc/contract drift, Swagger/AsyncAPI accuracy, conventions) are confirmed without a test |
| Round 2, a finding **outside** the fix diff that predates it (also under the full-panel exception: fix diff touching schema, concurrency, tenancy/perms or money) | fails only as a `blocker` with a RED test; `major`/`minor` → deferred work |
| Category **G** finding that touches only `docs/**` | not a FAIL: an uncited doc (outside the drift guard) is fixed by the main agent inside the round, record `CONFIRMED — G — fixed in the round`; a cited one (`codeDocs`) is a next-round fix |
| Surviving mutant on an **arid** line (inside a `logger.<m>(`/`this.logger.<m>(`/`console.<m>(` call or an `@Api<X>(` decorator, opener ≤ 30 lines above — `isAridLine`) | never counts: FACTS lists it under `arid` |
| Unjustified survivor in a file with **no risk axis** (per survivor file, from its content on disk) | a **warning**, never a FAIL, in every round and in `--pending`: FACTS lists it under `warning`, exit 0, page shows the count and a `Live mutants (warning):` line (up to 5). Spend no round on it. In a risk-axis file (`.claude/hooks/**` included) it stays `unjustified` → FAIL |
| `minor` from 1 judge | noted, never fails the gate alone — **recorded in the doc's deferred work, with the reason it was not fixed** |
| Judges contradict on the same code | surface the disagreement in the report, never average it |

**Refute batch.** Collect **every** refute item of the round (one-lens `blocker`/`major`, each `justified`
survivor; round 3 too) into **one batched refute run**: in rounds
1–2 first a `validator-refute` (sonnet), at most 6 items per run, split in order above 6. Ids `R1`,
`R2`, … are unique in the round: each run continues the numbering; an item sent on keeps its id. Each
answer is `Refute <id>: stands | refuted | real, not reproduced` with the item's test.
`gated wf cascade refute --test` refuses its scratch file outside the tree: copy it into the item's
package (next to the module's tests, titled as reported), then route every line with `gated wf
cascade refute <id> <answer> --test <copied file> --name <title>` (a mutant also `--mutant
<path:line>`). The copy stays only as the failing test of a finding that stands (proof `red`);
otherwise delete it. The Sonnet settles an item only when `cascade refute` prints
`"route":"sonnet"`; send to the `validator-depth` batch (`LENS: depth`, opus, same batching) only the
items that printed `"route":"opus"`. `<answer>` is `stands`, `refuted`, `real-not-reproduced` or
`missing`; a `Refute <id>:` line that is duplicated, contradictory, of an id outside the batch, or
from a run with no `MODEL:` first line counts as `missing`. The vote stays per item. A missing line
never passes a claim nobody tried to break: a finding with none → stands; a mutant with none is not
justified — it goes into the next batched run of the round, and with still none counts as an
unjustified survivor.

**A cut pass is incomplete.** A `depth` or `spec-blind` pass that ends with `Status: partial (turn
cap)`, or with no `Status:` line, counts its findings, is noted as partial in `Gate
rounds`, and never counts the unreviewed part as reviewed. Re-run it (same lens, same agent) on
what its `Not reached:` names (none → the whole pass), or record that part under `## Unproven
risks` (a merge condition). A cut refute run's missing `Refute <id>:` lines follow the batch rules.

A confirmed finding keeps `CONFIRMED` in its `result` also when fixed inside the round (`gated
gate-stats --lens` reads it).

Dedup by `(file:line, claim)`: the same defect at the same site, however described, is one finding,
agreed by two lenses. Take the **highest** severity any judge assigned to a confirmed finding; never
average. The vote reads the FACTS file `.claude/state/out/facts-round-<n>.md` (or `gate-mechanic.mjs
--full`), never the lean print.
