**4. Vote** — main agent, not a subagent:

| Signal | Rule |
|---|---|
| Mechanic reports non-zero exit (lint/build/typecheck/test/`test:db`/e2e) | **FAIL** immediately, no vote — deterministic beats opinion |
| Convention grep hit (incl. a new test reading `src/` as text), unjustified weakened test, unjustified surviving mutant, `gate-diff`/`gate-mutate` exit 2 (Stryker failed, tree changed after `round start`, dead run restored, instrumented target, phantom still standing after the `--disableBail` retry) | **FAIL** — mechanical, not debatable |
| Any `justified` weakened test (a weakening in a file of the unlock history, `destravado: <motivo>`, or a deleted locked test the approved spec removes, `removido pela spec: <motivo>`) | not a FAIL: read every `justified` entry in FACTS and summarize each in the doc's `## Testes enfraquecidos` (file, what changed, why) — `finish` refuses that section empty. A weakening in a file nobody unlocked stays `unjustified` → FAIL: restore the assertion, or route it through `gated wf unlock-request` + the `test-owner` |
| Any `justified` survivor (a `## Mutantes equivalentes` entry, new or earlier) | add it to the round's refute batch with the `mutator → replacement` FACTS shows: a failing test where the mutant changes observable behavior refutes its equivalence → unjustified → FAIL. No `Refute <id>:` line → not justified yet: the next batched run, then unjustified |
| `blocker`/`major` without `Repro:` (concrete input/state → concrete wrong output) | downgraded to `minor` |
| `blocker`/`major` from exactly one lens | refute **mandatory**: add it to the refute batch, to be refuted by a failing test, not by arguing, ignoring any fix already made. No test and no argument breaks the claim → it stands. Refuted → "noted", not blocking. Real but hard to reproduce → `## Riscos não provados` |
| `blocker`/`major` from ≥2 lenses, or surviving the refute | **reproduce it**: the regression test first (the judge's or refuter's failing test if any). RED on the current code → **CONFIRMED** → FAIL. Cannot make it RED → "did not reproduce": noted + deferred work — characterize it, do not fix it. Non-behavioral findings (doc/contract drift, Swagger/AsyncAPI accuracy, conventions) are confirmed without a test |
| Round 2, a finding **outside** the fix diff that predates it (also under the full-panel exception: fix diff touching schema, concurrency, tenancy/perms or money) | fails only as a `blocker` with a RED test; `major`/`minor` → deferred work — the panel checks the fix's reach, it does not reopen the scope |
| Category **G** finding that touches only `docs/**` | not a FAIL: an uncited doc (outside the drift guard) is fixed by the main agent inside the round, record `G — corrigido na rodada`; a cited one (`codeDocs`) is a next-round fix |
| Surviving mutant on an **arid** line (inside a `logger.<m>(`/`this.logger.<m>(`/`console.<m>(` call or an `@Api<X>(` decorator, opener ≤ 30 lines above — `isAridLine`) | never counts: FACTS lists it under `arid` |
| Unjustified survivor in a file with **no risk axis** (per survivor file, from its content on disk) | a **warning**, never a FAIL, in every round and in `--pending`: FACTS lists it under `warning`, exit stays 0, the page shows the count (`N mutante(s) vivo(s) fora de caminho de risco (aviso) em <pacote>`, a sample's count being an estimate) and a generated line naming up to 5 (`Mutantes vivos (aviso): <path>:<linha>, … (+K)`). Spend no round on it. In a risk-axis file (`.claude/hooks/**` included) it stays `unjustified` → FAIL |
| `minor` from 1 judge | noted, never fails the gate alone — **recorded in the doc's deferred work, with the reason it was not fixed** |
| Judges contradict on the same code | surface the disagreement in the report — never average it away |

**Refute batch.** Collect **every** item of the round that asks for a refute — a `blocker`/`major` from
one lens and each `justified` survivor, in round 3 too — into **one batched refute run**: in rounds
1–2 first a `validator-refute` (sonnet), at most 6 items per run, split in order above 6. Ids `R1`,
`R2`, … are unique in the round: each run continues the numbering; an item sent on keeps its id. The
prompt gives the finding or the mutant, never the lens. The agent answers one line per item, `Refute
<id>: stands | refuted | real, not reproduced`, with the item's test (a finding: fails on the current
code; a mutant: fails only with the mutation). Its test lives in a scratch file outside the tree,
which `gated wf cascade refute --test` refuses: copy it into the item's package (next to the module's
tests, titled as reported), then route every line with `gated wf cascade refute <id> <answer> --test
<copied file> --name <title>` (a mutant also `--mutant <path:line>`). The copy stays only as the
failing test of a finding that stands (proof `red`); otherwise delete it. The Sonnet settles an item
only when `cascade refute` prints `"route":"sonnet"`; send to the `validator-depth` batch (`LENS:
depth`, opus, same batching) only the items that printed `"route":"opus"`. `<answer>` is `stands`,
`refuted`, `real-not-reproduced` or `missing`; a `Refute <id>:` line that is duplicated,
contradictory, of an id outside the batch, or from a run with no `MODEL:` first line counts as
`missing`. The vote stays per item. A missing line never passes a claim nobody tried to break: a
finding with none → stands; a mutant with none is not justified — it goes into the next batched run
of the round, and with still none counts as an unjustified survivor (FAIL in a risk-axis file, a
warning off it).

**A cut pass is incomplete.** A `depth` or `spec-blind` pass that ends with `Status: partial (turn
cap)`, or with no `Status:` line, counts by the findings it brought, is noted as partial in `Rodadas
do portão`, and never counts the unreviewed part as reviewed. Re-run it (same lens, same agent) on
what its `Not reached:` line names — none → the whole pass — or record that part under `## Riscos
não provados` (a merge condition). A cut refute run leaves items with no `Refute <id>:` line, which
the batch rules handle.

A confirmed finding keeps `CONFIRMED` in its `resultado` also when fixed inside the round: the
docs-only **G** row is `CONFIRMED — G — corrigido na rodada`. A cell without it reads as unconfirmed
to `gated gate-stats --lens`, and the lens that alone caught it could be folded.

Dedup by `(file:line, claim)` — the same defect described differently at the same site is one finding,
agreed by two lenses. Take the **highest** severity any judge assigned to a confirmed finding; never
average. The vote reads the FACTS file `.claude/state/out/facts-round-<n>.md` (or `gate-mechanic.mjs
--full`), never the lean print.
