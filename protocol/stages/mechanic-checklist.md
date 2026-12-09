## Mechanic checklist

What `gated gate-mechanic` does — never opens a round, moves a stage, writes pipeline state or
judges.

**Commands, by scope** — per package of the registry (`gated.config.json` › `packages`: the three apps and
every `packages/<name>/`; `packages/` first, providers before consumers, then `server`, `socket`,
`frontend`): `lint`, `build`, `test` of each (`typecheck` too for `packages/<name>`; each script only
if the package has it; `lint:ci` before `lint`). Server lint is `npm --prefix server run
lint:ci`, never plain `lint`. When
`server` or `socket` changed it also runs that package's `typecheck`. When a `*.repository.ts`, a
`server/**/*.db-spec.ts`, `server/prisma/**` or `server/test/db/**` changed (against `merge-base HEAD
development`, deletions included) it runs `npm --prefix server run test:db` against `DATABASE_URL_TEST`
if reachable, else against a throwaway Postgres **container** (`gate-testdb.mjs`: `docker` or
`GATE_DOCKER_CMD`, random password via env only, `GATE_TESTDB_READY_MS`, removed at the end and on
SIGINT/SIGTERM; this worktree's dead-owner leftovers swept first). No reachable DB nor
container is a mechanical failure (`fail — <reason>`), never a skip; a `test:db` whose output carries
the harness's skip mark (`*.db-spec.ts suites are skipped`) ran no db-spec: `fail — test:db skipped the
db-specs → exit <code>`, whatever the exit. Every command runs by argv, never through a shell; `npm` is
the login shell's, `node` the mechanic's own.

- **all** — lint + build every changed package, all unit tests, the project's hook tests if any (`node --test
  .claude/hooks/*.test.mjs`), then e2e: `node scripts/e2e/run.mjs` (isolated `docker compose` stack +
  Playwright).
- **specific** (default) — lint + build changed packages only, then only this change's tests (hook
  tests of the item via `node --test <files>`). No e2e.
- Both: a changed `packages/<name>` runs its **whole** suite, as does every consumer (an app
  or package with a direct or indirect `file:` dependency on it), after the package, each once. When
  `docs/knowledge/**` changed, the whole `server` and `socket` suites run too.
- A registry that does not close (`packages/<x>/src/**` in the diff without `package.json`, an
  unreadable `package.json`, a name outside `^[a-z0-9-]+$`, a symlink, a `file:` cycle) is the FACTS
  line `- Registry: …` and a mechanical failure.

Each command runs **once**.
