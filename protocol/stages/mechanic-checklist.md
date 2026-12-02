## Mechanic checklist

What `gated gate-mechanic` does. It never opens a round, never moves a stage, never
writes pipeline state and never judges.

**Commands, by scope** — per package of the registry (`gated.config.json` › `packages`: the three apps and
every `packages/<name>/`; `packages/` first, providers before consumers, then `server`, `socket`,
`frontend`): `lint`, `build`, `test` of each (`typecheck` too for `packages/<name>`; each script only
if the package has it; `lint:ci` before `lint`). For `server` lint it runs `npm --prefix server run
lint:ci` — never plain `lint`, which is `eslint --fix` and rewrites the tree under review. When
`server` or `socket` changed it also runs that package's `typecheck`: `@swc/jest` transpiles without
type checking and the build tsconfigs exclude specs. When a `*.repository.ts`, a
`server/**/*.db-spec.ts`, `server/prisma/**` or `server/test/db/**` changed (against `merge-base HEAD
development`, deletions included) it runs `npm --prefix server run test:db` against `DATABASE_URL_TEST`
if reachable, else against a throwaway Postgres **container** (`gate-testdb.mjs`: `docker` or
`GATE_DOCKER_CMD`, random password via env only, `GATE_TESTDB_READY_MS`, removed at the end and on
SIGINT/SIGTERM; leftovers of this worktree with a dead owner are swept first). No reachable DB and no
container is a mechanical failure (`fail — <reason>`), never a skip; a `test:db` whose output carries
the harness's skip mark (`*.db-spec.ts suites are skipped`) ran no db-spec: `fail — test:db skipped the
db-specs → exit <code>`, whatever the exit. Every command runs by argv, never through a shell: `npm` is
the login shell's, `node` the Node running the mechanic.

- **all** — lint + build every changed package, all unit tests, the project's own hook tests if it keeps any (`node --test
  .claude/hooks/*.test.mjs`), then e2e: `node scripts/e2e/run.mjs` (isolated `docker compose` stack +
  Playwright).
- **specific** (default) — lint + build changed packages only, then only this change's tests (hook
  tests of the item via `node --test <files>`). No e2e.
- Both: a changed `packages/<name>` runs its **whole** suite, and so does every consumer of it (an app
  or package with a `file:` dependency on it, direct or not), after the package, each once. When
  `docs/knowledge/**` changed, the whole `server` and `socket` suites run too — specs read the cards.
- A registry that does not close (`packages/<x>/src/**` in the diff without `package.json`, an
  unreadable `package.json`, a name outside `^[a-z0-9-]+$`, a symlink, a `file:` cycle) is the FACTS
  line `- Registry: …` and a mechanical failure.

Each command runs **once**: they are deterministic, and a second `scripts/e2e/run.mjs` in the same
worktree collides on compose project + ports.
