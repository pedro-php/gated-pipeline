## 0.5.13 — 2026-12-24

- `designSystem` in `gated.config.json` names the design system the UI packages
  follow. Features and fixes drifted from it because nothing in the pipeline
  named it. `{ "dir": "design-system", "packages": ["web"] }` points at a
  committed directory: the unpacked claude.ai export. `{ "artifact":
  "https://claude.ai/artifact/…", "packages": ["web"] }` names the artifact
  itself; only the main agent can open one, so it hands the files over with
  `gated wf design-system import <dir> <version>`, or `use <version>` for a
  version an earlier item brought. The protocol of each stage names the system,
  and `gated spec-extract` tells test writers, implementers and judges where
  its files are and that UI uses their tokens and components.
- `stage implementation` and `stage validation` refuse a feature or fix that
  changes a UI package without those files. `--no-design-system "<reason>"`
  goes on, as a condition on the summary page.
- New `design-system` lens of `validator-judge`, routed when UI source
  changed and the item has the system; never folded.
- `/gated-pipeline:setup` proposes the key.
- A project without the key sees no change.
- The spec of a `/feature` or `/fix` shows the screens it changes, drawn, and
  the user approves them with it. The doc lists them under a new `## Screens`
  section (`## Telas` in pt-BR), `gated wf screens <file.html>` hands the
  drawings over, and the spec page carries them. `spec-question` refuses a
  listed screen that is not drawn; the approval holds list and drawings, which
  are then frozen; `gated spec-extract` names them to whoever builds or judges.
  A doc without the section (an item already under way) is not asked for it.

## 0.5.12 — 2026-12-23

- `/hotfix` can fork from and merge back into `main` when production is down
  and the fix cannot wait for the next `development` → `main` promotion. The
  project lists the branches a hotfix may use in `branches.hotfixBases` (each
  one of `branches.mainline`; default: only `branches.base`, so nothing
  changes). With two or more, the skill asks right after the kind:
  `gated wf base-question <slug>` prints the fixed question ("Which branch does
  this hotfix start from and merge back into?", `development (Recommended)` /
  `main`), and `answer-gate` records the answer for that slug and session, in
  the main checkout's `.claude/state/base-choice.json` (no tool may write it).
  `gated wf start <slug> hotfix <kind> --base <branch>` consumes it and stores
  `base` in the item state. `start` refuses a `--base` with no recorded answer,
  an answer for another slug, branch or session, a branch outside
  `hotfixBases`, a `--base` on any other lane, a hotfix with a choice to make
  and no `--base`, and a `main`-based tree not exactly on `main` (run
  `git reset --keep main` in the worktree).
- One accessor decides the item's base (`itemBase`: the hotfix's recorded
  base, else `branches.base`). The tier and risk-path refusal, the page facts,
  the OKF stamp and check, the test-lock fork point, `wf sync`, the origin
  trace and the token ledger's merge lookup now use it instead of a hard-coded
  `development`. A `main`-based hotfix touching a risk path is still refused
  unless `--force-lane`.
- The merge goes into the item's base. `merge-question` names it
  (`Merge <branch> @ <sha8> into main? Page: …`), the approval records it, and
  `merge-approved` refuses unless HEAD is that base. `main` is accepted only for
  a hotfix whose state says `base: main`: a `base` on another lane refuses the
  question and the merge, and so does an approval for another base. A plain
  `git merge` on a mainline other than the approved base is denied. After a
  merge into a base other than `branches.base`, `merge-approved` prints `next`:
  `main now ahead of development: merge main into development next`, plus the
  project's `branches.afterMergeHint` for that base. It still never pushes and
  never runs the hint.
- The summary page shows `Base: main — emergency path` on the decision card of
  a hotfix with its own base, and the first line under findings and next steps
  is the mandatory back-merge.
- Test suite: `<mirror>/scripts/okf-migrate.mjs` also resolves `config.mjs`
  and `plugin-root.mjs` from the hooks.

- `worktree-env` no longer reads the `.worktree-gitlink` marker of a parent
  submodule that is a real checkout (has its own `.git`). A copy that was later
  turned into a real checkout can keep the marker of its copy days, naming an
  older parent commit. The nested submodule's expected gitlink was read from
  that commit before the checkout's own index. `checkEnv` then called a current
  nested copy `(outdated)`, and `prepareEnv --replace-stale` (run by
  `gated wf start`) swapped it for the older commit's copy, which broke the
  build. A real checkout now answers from its own index (then the main
  checkout's index), the same rule `nestedPaths` already followed. A parent
  copy without `.git` still answers from its marker.

- Published pages are temporary, and their links live in the item state,
  not the doc (a link in the doc would go dead). New
  `gated wf page <spec|plan|summary> <url>` records each page; the spec
  approval, `stage tests` (spec, plan) and `finish` (summary) refuse without
  that record and name the command. The merge approval copies the record.
  After a merge that succeeded, `gated merge-approved` returns
  `temporaryPages` (`[{ page, url }]`, spec first), and the merge protocol and
  the fix, feature, hotfix and retire skills delete each page with the
  claude-artifacts MCP (`get_artifact` for slug and title, then
  `delete_artifact`; the user confirms each). A refused merge names no page;
  the engine itself deletes nothing.
- The doc templates (en, pt-BR) and the retire skeleton lose their
  `## Published …` sections. An item begun before this change still counts
  the link under its doc's old heading, in every gate and in
  `temporaryPages`; `summary-facts` and the night report read the record
  first, then that link.

## 0.5.11 — 2026-12-15

- A changed Go file with nothing gremlins can mutate is `no-mutants` again,
  not a failure. Struct fields, config parsing and route wiring hold no token
  gremlins mutates, and gremlins does not list a package with no mutable site
  in its report. Since 0.5.10 such a file failed the module with
  `gremlins reported nothing of <path>: it never ran on its changed lines`
  (exit 2), and a validation round stopped before any judge ran. The proof now
  comes from `gremlins-sites` (scripts/gremlins-sites.go). go-run builds it and
  runs it in the same container as gremlins, on the same tree, just before
  `gremlins unleash`. It parses every non-test Go file with `go/parser` and
  lists the tokens gremlins v0.6.0 maps to a mutator. A planned file with no
  verdict is `no-mutants` when the report lists it, or when it has no token
  of a mutator gremlins runs. With no `.gremlins.*` file those are the default
  mutators: arithmetic, comparisons, `++`/`--`, unary minus. With a
  `.gremlins.*` file in the module, every token gremlins maps counts. This also
  covers an empty report. A file with such a token that the report never names
  still fails, and its error carries `unreached: [<paths>]`. A file
  gremlins-sites cannot parse or never saw is an error. So is a run that hands
  back no site list (`gremlins-sites wrote no site list`). A crash, a timeout
  or a package that does not compile still leaves no report and fails as
  before (`gremlins wrote no report`). The 0.5.10 rule "another file of its
  package is in the report" is gone: the site list decides.
- The summary facts gain `gate.premutateReach: { noMutants, unreached }`,
  taken from the last premutate. The page shows them on two separate lines,
  `No mutants (nothing to mutate): …` and `Mutation never reached: …`.

## 0.5.10 — 2026-12-14

- A Go file whose gremlins mutants were all KILLED is no longer missing from
  the output. gate-mutate counted gremlins' verdicts per module only
  (`gremlins: { <module>: { killed, … } }`), and the FACTS Mutants line prints
  only survivors and notMutated. A fully killed Go source was in neither, so it
  looked silently dropped (a full run on a fork fix listed main.go as
  `no-mutants` and said nothing about the source whose three mutants died). The
  output gains `mutated: { <path>: { killed, survived, notRun } }` for every Go
  file gremlins judged. The Mutants line gains
  `gremlins <path> — <k> killed[, <s> survived][, <n> not run]`. A round run
  reuses a premutate only if it holds `mutated` for its Go modules, so a 0.5.9
  record is run again.
- `no-mutants` for a Go file now needs proof that gremlins analysed it: the
  report lists the file (its mutants all off the changed lines, SKIPPED), or
  another file of its Go package (the file has no mutant at all). Otherwise
  the module fails with `gremlins reported nothing of <path>: it never ran on
  its changed lines`. An empty gremlins report (exit 0, "No results to
  report") is now an error, `gremlins reported no mutant in the module:
  nothing was judged`, never `no-mutants`. Gremlins lists the out-of-diff
  mutants of a module it analysed as SKIPPED, so an empty report means it
  analysed nothing.
- Every gate-mutate run checks its own accounting: each changed source is
  mutated (in Stryker's plan, or with gremlins verdicts) or in notMutated with
  a reason. A source in neither fails the run with exit 2,
  `changed source neither mutated nor in notMutated: <paths>`.
- `gated <tool> … --help` (or `-h`) prints the tool's usage (the comment at
  the head of its script) and exits 0 without running it. Before, the flag was
  ignored and the tool ran with its side effects (`gate-mechanic --help` wrote
  a FACTS file, `wf round premutate --help` ran a premutate). A `--help` after
  `--` still goes to the tool.

## 0.5.9 — 2026-12-14

- A `--pending` premutate always runs gremlins for the Go modules of its
  plan. When everything that changed since the previous premutate was under
  `docs/`, the run took the repeat path (no Stryker) and skipped gremlins too:
  the repeat was decided from the Stryker packages alone, and gremlins' killed
  and not-run verdicts were never stored, so nothing about Go was carried. The
  Go files came out with no verdict and no error, and read as clean. A repeat
  now replays only the record's Stryker survivors; gremlins judges the Go
  lines again.
- The output gains `gremlins: { <module>: { killed, survived, notRun,
  noMutants } }`. A round run reuses a premutate only when it holds this
  verdict for every Go module of the plan, so a record from 0.5.8 or before
  is run again.
- gate-mechanic: a Go module of the plan with no gremlins verdict and no error
  makes the Mutants line `FAIL — no gremlins verdict: <module>`, and the
  mechanic fails.

# Changelog

## 0.5.8 — 2026-12-09

- llm-mutants no longer crashes with `EISDIR` when the item's diff holds a
  submodule (a gitlink, mode 160000: a directory on disk). The plan's
  "judged against" hash reads a submodule as its checked-out commit, through
  the fork's disarmed git, so a verdict is run again when only that commit
  moves.
- Go mutation runs gremlins with a diff of no context (`diff.context=0`
  through `GIT_CONFIG_*`). gremlins v0.6.0 takes each hunk of its
  `git diff --merge-base` as a single block of changed lines (new start +
  leading context, as long as the lines added). With git's default three
  lines of context, a hunk that merges nearby changes loses the lines of its
  later blocks, and their mutants come out `SKIPPED`. Measured on a real fork
  diff: 19 of 35 added lines covered before, 35 of 35 after.
- The gremlins report parser drops `SKIPPED` mutants (outside `--diff`)
  instead of listing them as `not-run`. A run used to list every mutant of
  the whole module, tens of thousands of lines. A `not-run` entry now names
  its gremlins status, e.g. `not-run (RUNNABLE)`.
- An empty Go run is never a pass. A `SKIPPED` mutant on a line the plan says
  changed is an error ("gremlins skipped N changed lines as outside its
  --diff"). A run that judged nothing (no `KILLED`, `TIMED OUT`, `LIVED` or
  `NOT COVERED` mutant) while mutants sit on changed lines is an error too
  ("gremlins judged no changed line"). A planned
  file with no mutant at all is still `no-mutants`, as before.

## 0.5.7 — 2026-12-09

- The protocol slices and agent files are cut from 22631 to 19597 words
  (`wc -w` over `protocol/**/*.md` + `agents/*.md`; as a project sees them,
  under `.claude/skills/_pipeline` + `.claude/agents`: 22490 → 19443), under the
  19642 ceiling of hooks-tests-red AC-4.a / pipeline-essentials AC-7.a. Wording
  only: duplicates said once with a pointer (validator-depth reads
  validator-judge; slices point at the agent files and at each other),
  rationale and history prose dropped, phrasing tightened. No rule removed: the
  inventory (rule, where before, where after, evidence) is in
  `notes/0.5.6-rule-inventory.md`.
- Slices now name an agent file as `agents/<name>.md` in the plugin directory
  (`gated root` prints it); `tests.md` named `.claude/agents/test-writer.md`,
  a path only the vendored layout has. The suite mirror renders that form back
  for any agent, not only validator-judge.
- The suite now runs hooks-tests-red AC-4.a (the word count) instead of
  skipping it.

## 0.5.6 — 2026-12-09

- The Go fork's entry in `gated.config.json` takes optional container paths for
  go-run's read-only data mounts: `"mounts": { "specRows": "…", "shared": "…" }`
  (default `/gated/spec-rows`, `/gated/shared`, unchanged for everyone else).
  A fork whose code reads the rows at a path of its own (pinned by a locked
  test) no longer fails every Go step that reads them. Every subcommand (vet,
  build, test, test-json, mutate) uses them. A target that is not absolute and
  normalized, holds `:`, `,` or a control character, or sits on, under or
  above a path the container needs (`/go`, `/src`, the system dirs, the
  workdir, the parent git dir, the Go cache, the run dir, the other data
  mount) is refused as `mount path refused`; the config check refuses a
  `mounts` that is not an object of `specRows`/`shared` texts.

## 0.5.5 — 2026-12-09

- `/gated-pipeline:retire` takes any repository path or glob, not only the
  `<app>/src` dirs of the config (and no longer leaves one app out by name).
  A test file's owner is the deepest configured package that holds it, else
  the repository root: the owner gives its test pattern, its runner and its
  source dirs (`sourceDirs`; the root: everything but test, fixture and vendor
  dirs). A test that imports `node:test` runs on node's own runner — coverage
  from `--experimental-test-coverage`, failed tests by full name; Stryker does
  not run it, so a risk candidate there is kept. Targets inside `node_modules`,
  `.git`, `.stryker-tmp` or the engine's vendored copy are refused. An
  e2e-spec in a plan is now refused as `e2e-spec outside the runner`.

## 0.5.4 — 2026-12-08

- A late session (the plugin loaded after the session started) is told at
  its first prompt, not at its first Bash call: `late-start.mjs` also runs as
  a UserPromptSubmit hook and gives the same one-time warning. Plugin-only
  hooks (`session-marker`, `guard-engine`, `late-start`) are no longer written
  back into a vendored project's settings by the suite mirror.

## 0.5.3 — 2026-12-08

Found when `/gated-pipeline:retire` would not start in a repository freshly cut
over: `gated` was not on the Bash PATH.

- A plugin enabled in `.claude/settings.json` but not installed for the
  project is loaded after the session starts: its SessionStart hook never runs,
  so `gated` never reaches the Bash PATH (nothing said so). Now the first Bash
  call of such a session — no session marker — writes the marker, forgets the
  protocol slices as SessionStart would, and from then on each `gated` in
  command position is rewritten to the plugin's own `cli/gated`. Once per
  session the user is told the cause and the fix
  (`claude plugin install gated-pipeline@<marketplace> --scope project`) and
  the model is told to keep calling `gated` on its own. The same rewrite and
  warning cover a SessionStart that got no `CLAUDE_ENV_FILE`; the marker now
  records whether the env file was written.
- `wf start`'s "no SessionStart marker" refusal names the missing install.
- README and `examples/vendored-cutover/CUTOVER.md`: the install step after
  pinning the plugin in settings.

## 0.5.2 — 2026-12-08

Found by the live smoke run of `/fix` on the source monorepo:

- `gated origin` passes the engine guard. 0.5.0 added the tool to `cli/gated`
  but not to the guard's public list, so in an installed plugin every
  `gated origin …` (the orchestrator's `format` and `write`, the tracer's
  `git` and `resolve`) was denied and no `## Origin` could be written. A test
  now keeps the two lists equal and checks every `gated <tool>` the protocol,
  skills and agents name.
- `gated node-options gate` (the mechanic's step for a change under
  `.claude/hooks`) runs its test in a mirror of the plugin's suite. From a
  plugin install it ran `test/node-options.test.mjs` in place, where its
  `./node-options.mjs` import does not resolve, so the step always failed.

## 0.5.1 — 2026-12-08

Found by the cut-over rehearsal of the source monorepo (pt-BR docs):

- `.okf-pii-allow.json` reads each entry's text under the doc language's key:
  `reason` with `en`, `motivo` with `pt-BR` (as v0.3.1 wrote it). 0.4.0 renamed
  the key, so a pt-BR bundle's allow-list read as invalid and every doc it
  covered failed the privacy check.
- New config key `okfTechDomains`: chat-id domains whose addresses the OKF
  privacy check reads as technical ids, not e-mails (built in: `g.us`, `c.us`).
  0.4.0 dropped `s.whatsapp.net` from the built-in list; a project that quotes
  WhatsApp JIDs in its docs sets `"okfTechDomains": ["s.whatsapp.net"]`.
- `okf-migrate` writes a generated `index.md` (title, description, heading) in
  the doc language: `Índice de /x/` with `pt-BR`. It always wrote English, so
  on a pt-BR bundle `--check` reported every generated index as changed.

## 0.5.0 — 2026-12-08

### Doc language: `"locale": "en" | "pt-BR"`

- `gated.config.json` takes `"locale"`, the language of the item docs:
  `"en"` (default) or `"pt-BR"`. `gated config check` refuses any other value,
  and so does `GATED_LOCALE` (which wins over the config: tests, one-off runs).
- `scripts/locale.mjs` is the one table of the text that faces the docs:
  item doc headings, the bold labels and placeholders the engine reads or
  writes, the spec-row column words, the summary page's labels, the token
  cost section and card, and the OKF log. Every module reads it through
  `L(key)`; a test refuses a heading or label literal anywhere else in
  `scripts/`.
- Templates are split by locale: `templates/en/` (the 0.4.1 set) and
  `templates/pt-BR/` (the source monorepo's, as of v0.3.1). A project's own
  `docs/templates/` still wins.
- With `pt-BR` the mechanic's docs-language check is off and its FACTS line
  reads `off (locale pt-BR)`; `gated wf protocol` appends the glossary of
  headings, labels and columns so agents write the project's language.
- `examples/vendored-cutover`: the plan takes `"locale"`; the cutover writes it
  to `gated.config.json` and takes the templates of that locale.
- With `en` nothing changes. Under `pt-BR` the doc parsers read the Portuguese
  docs as v0.3.1 did: checked against 1127 real item docs of the source
  monorepo, the outputs differ only by the engine's own identifiers renamed in
  0.4.0 (`no-table`, `contested`, `reason`…).
- Still English under `pt-BR`: engine messages, agent prompts, the protocol,
  the verdict reasons on the summary page and the grammar of a retire plan
  line (`delete · … · covered by … · found · risk: no`), which the engine
  writes and parses itself.

### Defect origin trace (imported from the source monorepo)

- Every `/fix` and `/hotfix` doc gets a `## Origin` section: which earlier
  item the defect came from and how. One line per source,
  `- **<source>:** <class> · origin: `<slug>` · confidence: <c> · evidence: <e> · reason: <text>`;
  the final line goes by precedence `correction` > `docs` > `backfill` > `specs`.
- New read-only agent `gated-pipeline:origin-tracer` (sonnet). The specs stage
  of `/fix` runs it for a hypothesis, the docs stage of `/fix` and `/hotfix`
  runs it again on the real diff; a user correction in chat is written with the
  source `correction`.
- New tool `gated origin`: `format` (the line format in the doc language, for
  the tracer's prompt), `write <doc> --entry "<line>"` | `--undetermined
  <source> <cap|time|format>`, `git` (a filtered, author-free git wrapper),
  `resolve <sha>`, `report [--json]` and `backfill next|release`.
- A PreToolUse hook (`guard-origin-tracer.mjs`) holds the tracer to
  `gated origin git|resolve` and away from secrets, the state directory and
  `origin-denied-names.txt`.
- `gated wf finish` refuses a fix or hotfix whose `## Origin` is missing or
  invalid. The summary page shows the final origin and every line that
  diverges from it; an `unknown`, `undetermined`, low-confidence or (outside a
  refactor) `not-applicable` origin makes the verdict MERGE WITH CONDITIONS.
- Config: `origin.pipelineStart` (YYYY-MM-DD) and `origin.timeZone` (IANA,
  default UTC). A commit dated before `pipelineStart` resolves to
  `pre-pipeline`, and the backfill skips docs older than it; without it,
  neither. The resolver follows the worktree merges into `branches.base`.
- Under `pt-BR` the section, its fields and its words are Portuguese
  (`## Origem`, `regressão`, `confiança: alta`…), as in the source monorepo.
- Known issues, carried over as imported (one `/fix` each):
  - the 2,000-line cut of `gated origin git` counts blank lines;
  - a `## Origin` line inside a fenced code block is read as the section;
  - the skills and the protocol pass `--entry "<line>"` in double quotes, so
    the backticks around a slug run as command substitution in the shell
    (pass the line in single quotes);
  - the guard denies every path under a directory whose name holds `secret`;
  - `..` in the guard's excluded-path check has no test.

## 0.4.1 — 2026-12-07

- `plugin.json` drops `engines` and `network`: the claude.ai directory refuses
  fields Claude Code does not read. Claude Code 2.1.328 or later is still
  required (README).
- The `hotfix` skill's description is quoted YAML (it holds a `: `).

## 0.4.0 — 2026-12-07

Breaking: the engine, its protocol, templates, agents and item docs are English
only; a doc written in the Portuguese format no longer parses.

- Engine messages, doc headings and labels, spec-row columns and CLI words are
  English. The mechanic's "Docs language" check flags Portuguese.
- The Go fork submodule is read from `gated.config.json`: the package with
  `kind: "submodule"` and `runner: "go"` (its `dir`, default its id) and its new
  `nestedModules` list. Nothing names `gateway-go` any more.
- `test/not-run.txt` and the skip logic of `run-tests` are gone: the suite runs
  every test it has. `gated hook-tests` runs a project's `.claude/hooks` test
  files whole.
- `examples/vendored-cutover/cutover.mjs` reads the project's own edits from a
  plan (`cutover.json`, see `cutover.example.json`); `CUTOVER.md` is a generic
  guide.
- The agent prompts' tenancy and privacy rules are generic (the tenant key,
  privacy law).
- The engine's domain heuristics have generic defaults and config keys for a
  project's own words (README, "Set up a repository"): `tenancyWords` for
  `retire`'s tenancy floor (the built-in words are now English), `permsContent`
  and the new `moneyContent` for the summary's risk tags, `sessionClient` for
  the mobile session rule (off without it), `worktreePorts` for the worktree
  `.env` ports (the default list has `GATEWAY_PORT` in place of the old
  gateway key). A project that relied on the old built-in words sets them here.
- The OKF e-mail check exempts only the `g.us` and `c.us` chat-id domains.
- `gated` moves from `bin/` to `cli/` (claude.ai refuses a plugin with files
  in `bin/`; `claude plugin validate --strict` fails on it). The SessionStart
  hook puts `cli/` first on the Bash PATH through `CLAUDE_ENV_FILE`, beside
  `GATED_ENGINE`; start a new session after updating.
- Ready for the claude.ai plugin directory: an icon (`.claude-plugin/icon.png`),
  `homepage`, and `network.hosts: []` (the plugin reaches no host of its own).
  Requires Claude Code 2.1.328 or later.

## 0.3.1 — 2026-12-02

Ports the one engine change the source monorepo made after the 0.3.0 snapshot; nothing else.

- `gate-mechanic` runs `scripts/path-names.test.mjs`, when the project has it,
  in every scope that runs tests (`specific` and `all`), once and sorted with
  the other script tests (source `30d0efec3`, folders-without-spaces AC-6).
- `IMPORTED_FROM` moves to `30d0efec3`, so `cutover.mjs` accepts
  the source's current `development`.

## 0.3.0 — 2026-12-01

The plugin is now the pipeline that ran inside a private monorepo, not a
rewrite of it. Earlier 0.x releases (the simplified rebuild) are replaced.

- Engine scripts in `scripts/`, agents, skills (`feature`, `fix`, `hotfix`,
  `retire`, `heavy-config`), protocol slices and templates imported from
  the source at `9440fc4` (see `IMPORTED_FROM`).
- Repository adapter `gated.config.json` replaces the hard-coded app registry
  and risk axes; `gated config check|show|init`.
- `gated <tool>` on the Bash PATH replaces `node .claude/hooks/<tool>.mjs`;
  private hook scripts are not reachable through it.
- New hooks: `session-marker` (SessionStart) and `guard-engine` (protects the
  installed engine and its data).
- Items record the plugin version; `wf stage` refuses after an engine change.
- Agents are namespaced `gated-pipeline:<name>`.
- New skill `/gated-pipeline:setup`.
- `GATED_ENGINE` (the engine's `scripts/` path) for project code that loads an
  engine module: set by `gated`, by the Stryker runs of `gate-mutate`,
  `retire` and `test-dedupe`, and exported to the Bash tool at SessionStart;
  `gated path [module]` prints it.
- `gated hook-tests`: runs a project's own `.claude/hooks/*.test.mjs` in the
  vendored layout they were written for; `gate-mechanic` runs it.
- `gate-mechanic` no longer fails to load in a project without a Go package.
- `merge-approved` re-plans from the merged tree when a branch changes only
  `gated.config.json` (it looked for registry changes under `.claude/hooks/`
  and `packages/` only).
- `examples/vendored-cutover/`: the cut-over script refuses a vendored engine that
  drifted from `IMPORTED_FROM`, renames the kept skill and item templates to
  `gated <tool>`, and makes `stryker.config.mjs` name the fix when
  `GATED_ENGINE` is unset.
