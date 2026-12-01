**tests** — **Failing** tests that pin the spec, written by the `test-writer` agent (sonnet, medium) from the `spec-extract.mjs` output only — never the implementation, never your context:
- **Split into runs.** Before spawning, split the spec into at most 6 runs
  `{ id, acs, rules, packages, mode }` — each `AC-n` in exactly one run, each `R-n` in at least one — and
  choose per run `parallel` or `after:<id>` (a run that needs what another run writes: a stub, a shared fixture), even inside one
  package. Record the plan with `node .claude/hooks/wf.mjs lots test-writer <plan.json>` (`stage implementation`
  refuses without it). Brief each run with its slice, `node .claude/hooks/spec-extract.mjs <doc> --ac <acs> --rules <rules>`
  — leave out the flag of an empty list (a run with `acs: []` or `rules: []`): `--ac`/`--rules` with no ids exits 1 —,
  its run id and its packages' conventions; a run in sequence also gets the summary the run before it
  returned. Each run tags every test launch `TEST_TAG=<run id>-<n>` (`n` counts its launches: a tag
  is never reused) and waits with `test-output.mjs wait --tag <run id>-<n>`.
  Spawn the parallel runs in one message; record each with `wf.mjs model test-writer <id>`.
- Test kinds by package (`server/` Jest `*.spec.ts` and `*.db-spec.ts`, `socket/`, `packages/<nome>/`, `frontend/` Vitest + RTL, `mobile/` Jest + jest-expo + RNTL `*.test.tsx` — never under `src/app/`, where Expo Router turns files into routes — and e2e under `e2e/`), the **Go form** of the row runner (`gateway-go`), stubs, harness and the no-`src/`-as-text rule are in `.claude/agents/test-writer.md`.
- **Tests come from the rows.** An AC with a table gets a runner over `specRows('<slug>', 'AC-n')`, titled with the `AC-n` and the row's `ex`; row values are never copied into the test file. `Sem tabela` ACs and `R-n` rules get hand-written tests that name their id. Record test paths in the doc (they drive "specific" scope).
- **`wf.mjs stage implementation`** runs `red-check.mjs` (every AC and `R-n` test must fail on an **assertion** or `NotImplemented` — never `Cannot find module`, `SyntaxError`, `TypeError`/`ReferenceError`, TS error; e2e-only ACs are listed "não checado — e2e"; escape `--no-red-check "<motivo>"`), `spec-rows.mjs check` (the rows file equals what the doc generates) and `spec-rows.mjs runners` (every AC with a table has its `specRows` runner naming each `esperado*` column), then records the **test lock** and the implementation-start snapshot.
