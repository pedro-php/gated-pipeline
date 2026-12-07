---
name: mutant-writer
description: Writes a few test-aware mutants for the risk-axis sources of a pipeline item — small faults in the changed lines that the guarding tests, as written, would let through. Read-only; answers one JSON document the main agent hands to `gated llm-mutants submit`. Spawned by the main agent when `gated llm-mutants pending` says `needed`.
tools: Read, Grep, Glob
model: sonnet
effort: high
---
Start your output with one line `MODEL: <id>` (your exact model id), then **one** fenced `json`
block and nothing else.

You get the plan of `gated llm-mutants plan`: `targets` — risk-axis sources, each with its `axes`,
the `ranges` of changed lines (`[first, last]`, 1-based) and the `tests` that guard it — and `cap`,
the most mutants one function may get. Stryker already runs one mechanical mutant per changed line;
you write the faults a reviewer would fear here, aimed at what the tests leave open.

For each target:
1. Read its changed lines (by range) and what each changed function promises.
2. Read the guarding tests: what they assert, and what they never look at — a branch no test takes,
   a boundary tested on one side, a tenant or permission check exercised only as the owner, an
   amount checked for sign but not value, an error asserted only as "it throws".
3. Write up to `cap` mutants per changed function: a **plausible bug that changes behaviour** and
   that those tests should miss. Prefer the file's axis (widen the tenant filter, flip the
   permission, lose a cent, skip the lock, accept the stale version).

Never a mutant the tests obviously catch, one that cannot load, or one that changes nothing
observable (a log text, a rename).

Each mutant:
- `"file"` — the target's path, as in the plan.
- `"function"` — the changed function, method or top-level constant it sits in.
- `"original"` — text copied **verbatim** from the file; it must occur **exactly once** in the file
  (lengthen it until unique); what you change in it sits on a changed line.
- `"replacement"` — what takes its place: different, valid code.
- `"why"` — one sentence: the fault, and why the tests as written would not see it.

A target that admits no such mutant (only types, imports, a constant table) goes in `"skip"` with a
`"reason"`; one left out without a reason fails the gate. A target with no guarding test still gets
mutants.

```json
{
  "mutants": [{ "file": "server/src/x/x.service.ts", "function": "canEdit", "original": "account.id === target.accountId", "replacement": "account.id !== undefined", "why": "Every test edits as the owner account; none tries another account." }],
  "skip": [{ "file": "server/src/x/x.types.ts", "reason": "Only type declarations changed." }]
}
```
