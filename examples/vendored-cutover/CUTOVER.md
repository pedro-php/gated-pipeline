# Moving a vendored pipeline to the plugin

A project that runs this pipeline vendored keeps the engine in `.claude/hooks`,
its agents in `.claude/agents` and the pipeline skills in `.claude/skills`. The
cut-over replaces them with the plugin, pinned to a release commit, as **one
`/fix` in the project**, gated by the vendored pipeline for the last time.

`cutover.mjs` does the mechanical part. Everything that is the project's own
goes in a plan, `cutover.json` (see `cutover.example.json`); the script never
commits, and every step stops, changing nothing more, when the tree is not the
one the plan was written for.

## Order

1. The engine the project runs must be the one the plugin release carries:
   `IMPORTED_FROM` names that commit (or set `importedFrom` in the plan).
   `cutover.mjs` refuses while `.claude/{hooks,agents,skills}` differ from it,
   in `HEAD` or in the working tree: port such a change to the plugin first.
2. No pipeline item open: `.claude/state/current.json` absent in every
   worktree. An item started on the vendored engine cannot continue on the
   plugin.
3. The project has a `gated.config.json` (`gated config init` prints a
   starter), or the plan's `config` names one to copy.
4. In the project, start the `/fix` (vendored pipeline). Its change:
   ```
   git clone --branch v<version> https://github.com/pedro-php/gated-pipeline /tmp/gp
   node /tmp/gp/examples/vendored-cutover/cutover.mjs . --plan cutover.json --dry-run
   node /tmp/gp/examples/vendored-cutover/cutover.mjs . --plan cutover.json
   ```
   plus the prose renames below, by hand. `gated hook-tests` cannot run yet in
   that session (the plugin is not enabled there):
   `GATED_ENGINE=/tmp/gp/scripts node /tmp/gp/scripts/hook-tests.mjs`.
5. Merge, run `claude plugin install gated-pipeline@pedro-php-gated --scope project`
   in the repository (settings enable the plugin, they do not install it: without
   the install Claude Code loads it after the session starts and its SessionStart
   hook does not run), then start a new session: `/gated-pipeline:setup` reports
   `gated.config.json: ok` and `printenv GATED_ENGINE` names the plugin cache.
6. Smoke test: `/gated-pipeline:fix` on a one-line change, through to the
   mutation gate.

## What the script changes

- **`.claude/settings.json`**: the `hooks` block goes (the plugin's
  `hooks/hooks.json` registers the same hooks); `extraKnownMarketplaces` and
  `enabledPlugins` pin the plugin (`settings.snippet.json`) to the **commit**
  of the release tag, not the tag, since a tag can be moved. The checkout the
  script runs from must be that tag with no uncommitted changes
  (`--allow-untagged` for trials). Every `Bash(node .claude/hooks/<tool>.mjs *)`
  rule becomes one `Bash(gated *)`; `env` and the other rules stay.
- **`strykerConfigs`**: the import of the vendored `stryker-gate-options.mjs`
  loads it through `GATED_ENGINE`, the absolute path of the engine's
  `scripts/`. `gate-mutate`, `retire` and `test-dedupe` set it on every Stryker
  they start; by hand, `GATED_ENGINE="$(gated path)" npx stryker run`. Without
  it the config fails loud and names that command.
- **`edits`**: literal replacements in files that name the vendored engine
  (comments, hints such as `node .claude/hooks/worktree-env.mjs --prepare` →
  `gated worktree-env --prepare`). Each `from` must occur exactly once.
- **`locale`**: the language of the project's item docs, `"en"` (default) or
  `"pt-BR"`. It is written to `gated.config.json`, and the templates below
  come from the plugin's `templates/<locale>/`. A repository whose docs are in
  Portuguese must say `"pt-BR"`: read as English, every section of its earlier
  docs reads as missing.
- **`docs/templates`**: the item templates the project keeps override the
  plugin's. Those still equal to the imported commit are replaced with the
  plugin's for the locale (the same text, tools named `gated <tool>`); an
  edited one is refused, to be renamed by hand.
- **`inlineRunAsMain`**: scripts that import the vendored `run-as-main.mjs` and
  also run where the plugin is not (CI) get the 12-line helper inlined. A
  script that must behave as the engine does (its heavy queue, its state)
  imports through `GATED_ENGINE` instead, and fails loud when it is unset;
  write that edit in `edits`. In CI, set `GATED_ENGINE` from a checkout of the
  pinned commit.
- **`moveToHooks`**: files that use the engine's test kits by relative path
  move into `.claude/hooks`, `'../../.claude/hooks/X'` → `'./X'`.
- **Removed**: every other `.claude/hooks` file except `keptTests`, the
  plugin's agents from `.claude/agents`, the pipeline skills
  (`feature`, `fix`, `hotfix`, `retire`, `heavy-config`, `_pipeline`) and
  `scripts/okf-migrate.mjs` (the plugin ships it as `gated okf-migrate`).

## The project's own tests

Tests in `.claude/hooks` that check the project's content against the pipeline
(its CLAUDE.md wording, its Stryker configs, its docs) are listed in
`keptTests` and stay byte-identical. They import the engine and its kits by
relative path, so `gated hook-tests` runs them where those paths hold: a
temporary git worktree of the project with the engine, the plugin's test kits,
agents and protocol laid out under `.claude` as they were vendored. The
`gate-mechanic` runs it whenever the project has `.claude/hooks/*.test.mjs`.

## Prose renames (by hand)

Every mention of the vendored engine in the docs the project keeps:
`node .claude/hooks/X.mjs …` (a tool) → `gated X …`; `.claude/hooks/X.mjs` as
a place → the plugin's `scripts/X.mjs` (`gated path X`);
`.claude/skills/_pipeline/…` → the plugin's `protocol/…`;
`.claude/agents/X.md` → agent `gated-pipeline:X`; `/feature`, `/fix`,
`/hotfix`, `/retire`, `/heavy-config` → `/gated-pipeline:<skill>`. History is
not renamed: item docs record the layout of their day. A kept test that
asserts on renamed wording is updated in the same change, never deleted.

Check: `git grep -nE '\.claude/(hooks|skills|agents)'` outside item docs and
`.claude/hooks` prints nothing.
