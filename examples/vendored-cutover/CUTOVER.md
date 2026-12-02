# Acme cut-over

Acme keeps its vendored pipeline (`.claude/hooks`, `.claude/agents`, the
pipeline skills) until this cut-over runs as **one `/fix` in Acme**, gated
by that vendored pipeline for the last time, after `v0.3.1` of this plugin is
tagged. The engine is the one Acme runs today: `IMPORTED_FROM` names the
snapshot (`30d0efec3`). `cutover.mjs` refuses, changing nothing, unless
`git diff --quiet 30d0efec3 HEAD -- .claude/hooks .claude/agents .claude/skills`
holds (and the same against the working tree): a change made to the vendored
engine since the import would be lost, so it is ported to the plugin first.

The mechanical part is a script, `examples/vendored-cutover/cutover.mjs`, run from a
checkout of this repository at the tag Acme pins. It was run on a clone of
Acme; the "Verified" section gives the results. The prose renames (step 7)
are written by hand in the same `/fix`.

## Order

1. Tag `v0.3.1` here (CI green on `main`).
2. No pipeline item open in Acme: `.claude/state/current.json` absent in
   every worktree. An item started on the vendored engine cannot continue on the
   plugin; `cutover.mjs` refuses while one is open.
3. In Acme, start the `/fix` (vendored pipeline). Its change:
   ```
   git clone --branch v0.3.1 https://github.com/pedro-php/gated-pipeline /tmp/gp
   node /tmp/gp/examples/vendored-cutover/cutover.mjs .      # --dry-run first
   ```
   plus steps 6–8 below by hand. Its tests: `gated hook-tests` cannot run yet
   (the plugin is not enabled in the session that runs the `/fix`), so the
   gate runs them as `GATED_ENGINE=/tmp/gp/scripts node /tmp/gp/scripts/hook-tests.mjs`.
4. Merge, start a new session; `/gated-pipeline:setup` reports
   `gated.config.json: ok` and `printenv GATED_ENGINE` names the plugin cache.
5. Smoke test: `/gated-pipeline:fix` on a one-line change in `server/`, through
   to the mutation gate (proves the Stryker config path, step 3).

## What the `/fix` changes in Acme

### 1. `gated.config.json` (script)

`examples/vendored-cutover/gated.config.json` at the root. It is serialized from the
`APPS` and `RISK_AXES` constants of `.claude/hooks/packages.mjs` and
`risk-paths.mjs` at `30d0efec3`, with two edits: the Go commands call
`gated go-run …`, and the `pipeline` risk axis watches `.claude/**` and
`gated.config.json` instead of `.claude/hooks/**`. `"okf": true`: Acme's
`docs/` is an OKF bundle.

### 2. `.claude/settings.json` (script)

- `extraKnownMarketplaces` + `enabledPlugins` pin the plugin
  (`examples/vendored-cutover/settings.snippet.json`) to the **commit** of `v0.3.1`,
  not the tag: a tag can be moved. The marketplace `source` has no `sha` field,
  but its `ref` takes a full commit SHA (Claude Code ≥ 2.1.324; marketplace
  reference, "Fields by type"). The snippet cannot carry the SHA of the commit
  it is in, so `cutover.mjs` writes it: the HEAD of the checkout it runs from,
  which must be the tag `v<plugin.json version>` with no uncommitted changes
  (it refuses otherwise; `--allow-untagged` for trials on a branch);
- the 17 `Bash(node .claude/hooks/<tool>.mjs *)` rules and
  `Bash(node --test .claude/hooks *)` become one `Bash(gated *)`;
- the whole `hooks` block is removed (the plugin's `hooks/hooks.json`
  registers the same hooks, plus `session-marker` and `guard-engine`);
- **kept**: `env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE`, the per-app
  `npm --prefix …` rules, `node scripts/e2e/run.mjs` and every other rule.

### 3. The six `stryker.config.mjs` (script)

`server`, `socket`, `frontend`, `mobile`, `landing`, `packages/contracts` import
`stryker-gate-options.mjs` by a relative path into `.claude/hooks`, which goes
away; the plugin's own path changes with every version. They load it through
**`GATED_ENGINE`**, the absolute path of the engine's `scripts/` directory:

```js
// before
import { gateJestOptions, gateStrykerOptions, RUNNER_HEAP } from '../.claude/hooks/stryker-gate-options.mjs';
// after
import { pathToFileURL as gatedEngineUrl } from 'node:url';
if (!process.env.GATED_ENGINE) throw new Error("GATED_ENGINE is not set. Run Stryker through `gated gate-mutate`, or by hand: GATED_ENGINE=\"$(gated path)\" npx stryker run");
const { gateJestOptions, gateStrykerOptions, RUNNER_HEAP } = await import(gatedEngineUrl(`${process.env.GATED_ENGINE}/stryker-gate-options.mjs`).href);
```

`frontend` and `landing` import `gateReporterOptions` instead of
`gateJestOptions`; `packages/contracts` had `../../`. The rest of each config is
unchanged. `gate-mutate`, `retire` and `test-dedupe` set `GATED_ENGINE` on
every Stryker they start (`plugin-root.mjs › engineEnv`), whatever started them
(a `gated` call, a hook, the night run). By hand:
`GATED_ENGINE="$(gated path)" npx stryker run`. The comments naming
`.claude/hooks/gate-mutate.mjs` in the configs, in
`{frontend,landing}/vitest.stryker.config.mjs` and in two frontend tests become
`` `gated gate-mutate` ``; `packages/contracts/scripts/ensure-built.cjs` names
`gated.config.json` instead of `.claude/hooks/packages.mjs`.

A plain `npx stryker run` still fails loud, with the command that works in the
message (pinned by `test/plugin/cutover.test.mjs`).

### 4. Project scripts that import engine modules (script)

Supported mechanism: **`GATED_ENGINE`**, set

- by `bin/gated` for every tool it runs and every process those start (the
  commands `gate-mechanic` runs, Stryker under `gate-mutate`);
- by the Stryker runs of `gate-mutate`, `retire`, `test-dedupe`;
- by the plugin's SessionStart hook (`session-marker`) through
  `CLAUDE_ENV_FILE`, for every command the Bash tool runs;
- outside Claude Code: `gated path` prints it (`gated path <module>` prints one
  module's path); CI sets it from a checkout of the pinned tag.

A script imports with
`await import(pathToFileURL(join(process.env.GATED_ENGINE, '<module>.mjs')).href)`
and fails loud when the variable is unset. Never write the cache path down.

Rule for which way a script goes: **inline** a helper that carries no pipeline
semantics and that runs where the plugin may not be; **`GATED_ENGINE`** for
anything that must behave as the engine does (its queue, its state).

| File | Imports | After |
|---|---|---|
| `scripts/ajuda/capturas.mjs` | `run-as-main.mjs` | `runAsMain` inlined (12 lines) |
| `scripts/ci/find-tested-ancestor.mjs` | `run-as-main.mjs` | `runAsMain` inlined — it runs in GitHub CI (`main.yml`), where the plugin is not installed |
| `scripts/e2e/run.mjs` | `heavy-slot.mjs` (`withHeavySlot`), `worktree-env.mjs` (`checkEnv`), `state.mjs` (`mainRoot`) | `await import` through `GATED_ENGINE` (exit 2 with a message when unset); its two `node .claude/hooks/worktree-env.mjs --prepare…` hints become `gated worktree-env --prepare…` |

`scripts/e2e/run.mjs` also runs in CI (`development.yml`, job `e2e`): **add**,
before its `e2e` step (by hand, step 8):

```yaml
      # The gated-pipeline engine run.mjs imports (heavy queue, worktree checks), at the pinned
      # commit of v0.3.1 (the same SHA as .claude/settings.json; `git rev-parse v0.3.1^{commit}`).
      - uses: actions/checkout@v7.0.1
        with:
          repository: pedro-php/gated-pipeline
          ref: <full SHA of v0.3.1>
          path: .gated-pipeline
      - run: echo "GATED_ENGINE=$GITHUB_WORKSPACE/.gated-pipeline/scripts" >> "$GITHUB_ENV"
```

### 4b. Kept files that name an engine tool (script)

- `.claude/skills/deploy-dev/SKILL.md:67`: the failure hint
  `node .claude/hooks/worktree-env.mjs --prepare` becomes
  `gated worktree-env --prepare`.
- `docs/templates/{feature,fix,hotfix,retire}.md` override the plugin's
  templates. At `30d0efec3` they are the text the plugin imported, naming the
  tools by vendored path (`node .claude/hooks/wf.mjs protocol …`,
  `wf.mjs stage tests`, …); the plugin's copies are the same text with the
  tools renamed. The script replaces the four with the plugin's, and refuses
  if Acme edited one since `30d0efec3` (then rename it by hand).
  `index.md` and `artifact-pagina.html` name no tool and stay.

### 5. The tests of Acme's own content (script)

`test/not-run.txt` of this repository lists the tests of the imported suite
that this repository does not run — **74 files**. They check Acme, not the
engine: CLAUDE.md / `docs/knowledge` wording, the Stryker pins, configs and
installed runners of the six packages, the server/socket SWC config, the
landing Stryker kit, MEMORY.md size, Acme's settings and history. None is
dropped:

| Group in `not-run.txt` | Files | Tests |
|---|---|---|
| cannot load outside Acme (read its CLAUDE.md, docs, `server/` at load) | 5 | whole files |
| check Acme's content | 57 | 315 |
| already failing in Acme at `9440fc4` | 24 | 134 |

They **stay where they are, byte-identical**: `.claude/hooks/<file>`. Their
imports do **not** change. They import the engine (`./state.mjs`,
`./gate-mechanic.mjs`, …) and its test kits (`./test-kit.mjs`,
`./heavy-kit.mjs`, …) by relative path, and 340 lines address the engine,
`.claude/skills/_pipeline` and `.claude/agents` by path (fixture repos copy the
whole `.claude/hooks`); rewriting that by hand would change what they test.
Instead they run where those paths hold:

**`gated hook-tests`** (`scripts/hook-tests.mjs`) builds the vendored layout in a
temporary directory, a real checkout of the project: a detached `git worktree`
of `HEAD`, the uncommitted changes copied in, the ignored entries
(`node_modules`, `packages/contracts/dist`, `.env`) linked, the submodule's
files linked. Into it go the engine, the plugin's test kits, `agents/` and
`protocol/` (rendered back to the vendored names) under `.claude`, beside the
project's own `.claude/hooks` files (a file the project has is the project's);
`.claude/settings.json` gets what the plugin wires, written back as vendored
settings (its hooks as `$CLAUDE_PROJECT_DIR/.claude/hooks/…`, `Bash(gated *)` as
one `Bash(node .claude/hooks/<tool>.mjs *)` per tool); all of it is committed
there, so `git status` is the project's. Fixture repositories the tests make
take the project's `gated.config.json` as their registry (the vendored engine
had it built in). `GATED_ENGINE` names the engine copy. The worktree is removed
at the end (`GATED_KEEP_MIRROR=1` keeps it). A real checkout, not links: git
refuses paths "beyond a symbolic link", and jest, tsc and npm resolve real
paths. It runs every
`.claude/hooks/*.test.mjs` of the project. A project file named like a test file
of the plugin is the project's copy of it: only the tests `not-run.txt` lists
for that file run there (the rest are the engine's, run in this repository's
CI). `gate-mechanic` runs `gated hook-tests` at scope `all` whenever the project
has `.claude/hooks/*.test.mjs`, and `gated hook-tests <file>…` for the
`.claude/hooks` tests of a `specific` scope.

What leaves `.claude/hooks`: every other file (engine modules, test kits,
fixtures, the engine's own tests). Kits are not kept: the plugin's, of the same
version as the engine, are laid beside the tests.

The 24 files "already failing at `9440fc4`" fail in Acme today; they move
as they are, and the `/fix` does not fix them (see "Verified").

Four tests of `mobile-npm-ci-peer-conflict-merge.test.mjs` patched the `APPS`
constant of `packages.mjs`; they now edit the fixture's `gated.config.json` and
run in this repository (they found that `merge-approved` did not re-plan from
the merged tree when a branch changed only `gated.config.json`; fixed). The
file leaves Acme with the engine.

The e2e runner's queue tests use the engine's test kits too
(`../../.claude/hooks/heavy-kit.mjs`, `heavy-preempt-kit.mjs`,
`heavy-slot.mjs`) and copy `.claude/hooks` into their fixture trees. They
**move into `.claude/hooks`** (same depth, so `REPO` is unchanged) and run
through `gated hook-tests`; the only edit is `'../../.claude/hooks/X'` →
`'./X'`:
`run-local-signal`, `run-queue-env`, `run-queue-preempt`,
`run-queue-same-worktree`, `run-queue-signal`, `run-queue`,
`run-signal-grace` (`.test.mjs`) and `run-queue-kit.mjs`.

### 6. Removed (script)

`.claude/hooks/*` except the files of step 5; `.claude/agents/` (the 12
pipeline agents); `.claude/skills/{feature,fix,hotfix,retire,heavy-config,_pipeline}`;
`scripts/okf-migrate.mjs` (the plugin ships it as `gated okf-migrate`).

**Kept**: `.claude/tools/`, `.claude/test-harness.json`,
`.claude/skills/{deploy-dev,deploy-prod,rollback-prod}`, `docs/templates/`
(the project's templates override the plugin's; four replaced, step 4b),
`.claude/settings.json` `env`.

### 7. Renames in Acme's prose (by hand)

Every mention of the vendored engine in the docs Acme keeps:

| File | Mentions of `.claude/(hooks\|skills\|agents)` at `9440fc4` |
|---|---|
| `CLAUDE.md` | 2 |
| `README.md` | 1 |
| `docs/knowledge/pipeline.md` | 8 |
| `docs/knowledge/conventions.md` | 5 |
| `docs/knowledge/okf.md` | 2 |
| `docs/knowledge/architecture.md` | 1 |
| `docs/knowledge/conventions-frontend.md` | 1 |
| `docs/knowledge/modules/landing.md` | 1 |
| `.gitignore` (comments) | 2 |

Rules: `node .claude/hooks/X.mjs …` and `X.mjs …` (a tool) → `gated X …`;
`.claude/hooks/X.mjs` as a place → "the plugin's `scripts/X.mjs`"
(`gated path X`); `.claude/skills/_pipeline/…` → the plugin's `protocol/…`;
`.claude/agents/X.md` → agent `gated-pipeline:X`; `/feature`, `/fix`,
`/hotfix`, `/retire`, `/heavy-config` → `/gated-pipeline:<skill>`. Hook names in
prose (`guard-stage`, `answer-gate`, …) stay.

History is not renamed: it records the layout of its day. On a cut-over clone
of `64d101218`, before the renames, `git grep -nE '\.claude/(hooks|skills|agents)'`
outside `.claude/hooks/` gives 5119 lines: the 23 of the table above, and these:

| Excluded | Hits | What it is |
|---|---|---|
| `docs/features/`, `docs/fixes/`, `docs/hotfixes/`, `docs/retires/`, `docs/reports/` | 4599 | one doc per pipeline item, written when it ran |
| `spec-rows/` | 476 | the example tables of finished items |
| `reports/`, `research_notes/` | 21 | dated research write-ups (mutation-testing speed-up) |
| `.claude/hooks/` | — | the content tests of step 5, byte-identical by design |

Then: `git grep -nE '\.claude/(hooks|skills|agents)' -- ':!docs/features' ':!docs/fixes' ':!docs/hotfixes' ':!docs/retires' ':!docs/reports' ':!reports' ':!research_notes' ':!spec-rows' ':!.claude/hooks'`
prints nothing. `examples/vendored-cutover/step7-renames.patch` is one way to write the
renames, made on that clone and regenerated for v0.3.1 on `development` at
`2e5ca523c`, where `30d0efec3` had added one mention
(`docs/knowledge/conventions.md:229`, `planCommands` of `gate-mechanic.mjs`);
it leaves the grep empty, exit 1. Apply it with `git apply --3way` or use it
as a guide. It does not touch the content tests
below. `CLAUDE.md` and `docs/knowledge/pipeline.md` are read by content
tests of step 5 (`auto-protocol`, `cascade-docs`, `gate-conv-v2-protocol`,
`branch-first-mainline-docs`, `agent-effort-reduce`): those assert on
the wording, so the `/fix` updates each asserted phrase to the renamed text in
the same change, never by deleting the assertion.

### 8. CI (by hand)

The `GATED_ENGINE` step of section 4 in `development.yml` › `e2e`.

## Verified

Full run, 2026-12-01, on two clones of Acme `development` at `64d101218`
(`.claude/{hooks,agents,skills}` identical to `9440fc4`: `git diff --quiet`
exit 0), each with `node_modules` and `packages/contracts/dist` linked from
the working checkout, one run at a time, `--test-concurrency=2`:

- **baseline**: no cut-over; the tests `gated hook-tests` selects (the 74
  `not-run.txt` files of `.claude/hooks`, whole or by name, the same `plan()`)
  run vendored in place with `node --test`, plus the 7 e2e queue files in
  `scripts/e2e`;
- **cut over**: `cutover.mjs` at plugin `8bcbd96`, the plugin installed from
  GitHub at that commit into the clone (project scope, so the engine ran from
  `~/.claude/plugins/cache/…`), then `gated hook-tests` (81 files, the 7 e2e
  queue files among them).

| | Tests | Pass | Fail |
|---|---|---|---|
| baseline, pipeline content tests | 512 | 494 | 18 |
| baseline, e2e queue files | 82 | 82 | 0 |
| **baseline total** | **594** | **576** | **18** |
| **cut over, `gated hook-tests`** | **594** | **576** | **18** |

The same 594 test names ran in both; the 18 failures are the same tests (they
fail in Acme today: the `mobile` Stryker pins and `package.json` versions,
the `gateway-go` spec tables (submodule not populated), protocol word
ceilings, the `git status` of an item, `packages.mjs` text). **No test that
passes in the baseline fails after the cut-over.**

**v0.3.1 re-run, 2026-12-02**, on two clones of Acme `development` at
`2e5ca523c` (after `30d0efec3`), this time with the `gateway-go` submodule
and its nested `gateway-lib` populated (`git submodule update --init
--recursive`). Cut over: `cutover.mjs --allow-untagged` from the v0.3.1
branch (no drift refusal; v0.3.0 refuses this tree), then the plugin's
`scripts/hook-tests.mjs` with `GATED_ENGINE` set, `--test-concurrency=2`.
Baseline: the same files and test names `plan()` selects, run vendored in
place with `node --test`.

| | Tests | Pass | Fail |
|---|---|---|---|
| baseline | 594 | 582 | 12 |
| **cut over** | **594** | **583** | **11** |

The 11 cut-over failures all fail in the baseline too. The 7 fewer than above
are the `gateway-go` spec tables, which pass once the submodule is there.
The baseline's extra failure, `e2e-stack-heavy-queue AC-6.a` (admission order
of a hotfix lane), passes in the cut-over run: timing, not the cut-over. Again
no test that passes in the baseline fails after the cut-over. The new
folders-without-spaces AC-6 rows are engine tests and run in this
repository's `npm test`.

A first cut-over run at `fe0e047` had 2 more failures (gate-rodadas AC-11,
retire-lane-llm-speedup AC-23.k): that clone had run `gated gate-mutate`, so
`server/reports/` existed and `hook-tests` laid it into its mirror as links,
where git refuses paths "beyond a symbolic link". Fixed in `suite-mirror.mjs`
(an ignored tree is real directories down to linked files) with
`test/plugin/mirror-ignored.test.mjs`; both pass in the run above, which kept
those reports.

Earlier, partial runs (39 failures from `hook-tests`'s layout, fixed: fixture
repos without a registry, the symlinked root, the vendored settings, the
`APPS` text, a leftover fixture dir) are in this file's history.

## Rollback

Revert the `/fix` merge commit: the vendored hooks, agents and skills come
back, the plugin entry and `gated.config.json` go away.

## Changing the engine after the cut-over

The engine is not edited in Acme any more (`guard-engine` denies writes
under `~/.claude/plugins`). A change to it:

1. is made **in this repository**, on a branch, through a pull request whose CI
   (`npm test`, `claude plugin validate . --strict`) is green;
2. ships as a **new tag** (`vX.Y.Z`, version in `.claude-plugin/plugin.json`
   and `package.json`, an entry in `CHANGELOG.md`);
3. reaches Acme by a **pin bump** in Acme: the `ref` (the new tag's
   full commit SHA) in `.claude/settings.json` › `extraKnownMarketplaces` and
   in the `e2e` checkout of `development.yml`, in one commit, with `gated hook-tests` green
   against the new tag;
4. only while **no pipeline item is open** in any Acme worktree: an item
   records the engine version at `wf start` and `wf stage` refuses when it
   changed underneath (finish or bail the item first).
