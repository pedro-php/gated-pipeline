# gated-pipeline

A Claude Code plugin that runs feature work, fixes and hotfixes through a gated
pipeline: spec → tests (red first) → implementation → validation (mechanic
gate, mutation testing, independent judges) → merge. Hooks enforce the stage
order — the model cannot edit source before its tests are locked, cannot edit a
locked test outside the test-owner agent, and cannot finish an item whose gate
has not passed.

It is the pipeline that ran inside a private monorepo (`.claude/hooks`,
`.claude/agents`, `.claude/skills`), extracted so any repository can enable it.
See `IMPORTED_FROM` for the exact snapshot.

## Install

```
/plugin marketplace add pedro-php/gated-pipeline
/plugin install gated-pipeline@pedro-php-gated
```

Pin a release in a team repository's `.claude/settings.json`:

```json
{
  "extraKnownMarketplaces": {
    "pedro-php-gated": { "source": { "source": "github", "repo": "pedro-php/gated-pipeline", "ref": "v0.5.12" } }
  },
  "enabledPlugins": { "gated-pipeline@pedro-php-gated": true },
  "permissions": { "allow": ["Bash(gated *)"] }
}
```

Settings alone enable the plugin but do not install it. Each person then runs,
once, in the repository:

```
claude plugin install gated-pipeline@pedro-php-gated --scope project
```

Without that install record Claude Code loads the plugin after the session has
started, so its SessionStart hook does not run and `gated` is not on the Bash
PATH. The plugin notices: it rewrites each `gated` call to its own path for
that session and says, once, what to run. In the default permission mode the
rewritten calls ask for approval, since they no longer match `Bash(gated *)`.

Requires Node.js 24 and Claude Code 2.1.328 or later.

## Set up a repository

Run `/gated-pipeline:setup`. It proposes — and writes only after you approve —
three things:

- `gated.config.json` at the repository root: the apps (packages), their
  lint/build/typecheck/test commands, the test-file pattern, the risk axes that
  force the full gate, and the base branch. `gated config init` drafts it from
  the `package.json` files it finds; `gated config check` validates it.
- `Bash(gated *)` in `permissions.allow`.
- `.claude/state/` in `.gitignore` (per-worktree pipeline state).

Regular expressions in the config are written as `{ "regex": "…", "flags": "…" }`.
A malformed config fails loud: no hook silently drops a package from the gate.

The engine's domain heuristics have generic defaults; a project adds its own
words and paths in the config:

| Key | What it adds |
|---|---|
| `permsContent` | regexes: content that puts a file on the perms axis and tags the summary's perms risk |
| `moneyContent` | regexes: content that tags the summary's money risk (default: price, payment, billing, …) |
| `okfTechDomains` | chat-id domains whose addresses the OKF privacy check reads as technical ids, not e-mails (built in: `g.us`, `c.us`; e.g. `s.whatsapp.net`) |
| `tenancyWords` | lower-case words of the project's tenant key and phrasing, for `retire`'s tenancy floor (default: accountid, other account, tenant, permiss, forbidden) |
| `sessionClient` | `{ dir, client, sessionDirs, header }`: the mobile session rule — only `client` may fetch or send the auth headers; nothing under `dir` stores tokens in AsyncStorage or logs them. No key, no rule |
| `worktreePorts` | the `.env` keys a worktree gets its own port for (default: `APP_PORT`, `FRONTEND_PORT`, … `GATEWAY_PORT`, `LANDING_PORT`) |
| `packages[].nestedModules` | on the Go submodule package: nested Go modules the gate leaves alone |
| `packages[].mounts` | on the Go submodule package: `{ "specRows"?, "shared"? }`, the container paths `go-run` mounts the root's `spec-rows/` and `shared/` at, read-only (default `/gated/spec-rows`, `/gated/shared`). Each must be absolute and normalized, without `:`, `,` or control characters, and off the paths the container needs (`/go`, `/src`, `/usr`, … the workdir, the Go cache): anything else is refused as `mount path refused` |
| `designSystem` | `{ "dir": "design-system", "packages": ["web"] }`: the design system the UI of those packages follows, a committed directory or, with `artifact` in place of `dir`, a claude.ai artifact ([below](#design-system)). No key, no rule |
| `branches.hotfixBases` | the branches a `/hotfix` may fork from and merge back into, each one of `branches.mainline` (default: only `branches.base`). With two or more, `/hotfix` asks per item, right after the kind, and the item's diff, page, OKF stamp and merge all use the chosen base. Example: `["development", "main"]` lets an emergency fix go straight to `main` |
| `branches.afterMergeHint` | `{ "<branch>": "<text>" }`: a line `merge-approved` prints after a merge into that branch (e.g. the deploy command). Printed only, never run. A merge into a base other than `branches.base` also prints the back-merge (`main now ahead of development: merge main into development next`) |
| `origin.pipelineStart`, `origin.timeZone` | the day the pipeline started (YYYY-MM-DD) and its IANA time zone (default UTC): older commits trace to `pre-pipeline`, older docs are not backfilled |

Spec and summary templates come from the plugin; put your own in
`docs/templates/` to override them.

### Design system

`designSystem` names the design system the UI packages follow. The simplest
form is a directory of the repository: export the design system from claude.ai,
unpack the zip, commit the folder.

```json
"designSystem": { "dir": "design-system", "packages": ["web"] }
```

The directory holds a `README.md` (or `project/README.md`, or `index.html`) at
its top: point `dir` at the folder inside the zip, not at the one around it.
Every worktree and teammate has it, and a new version of the design system is an
ordinary commit. Keep it outside `docs/` when `okf` is on.

The other form names the claude.ai artifact itself, always read live:

```json
"designSystem": { "artifact": "https://claude.ai/artifact/<id>", "packages": ["web"] }
```

The main agent reads it with the claude-artifacts tools and hands the files over
with `gated wf design-system import <dir> <version>`; a version is read once per
machine, later items take it with `gated wf design-system use <version>`.
Whoever runs an item needs access to the artifact.

With either form:

- The protocol of each stage names the design system, and `gated spec-extract`,
  which every test writer, implementer and judge with a spec receives, says
  where its files are and that UI uses their tokens and components.
- A `/feature` or `/fix` that changes one of those packages cannot enter
  implementation or validation without the files. `--no-design-system
  "<reason>"` goes on and becomes a condition on the summary page.
- In validation, a `design-system` judge compares the changed UI source with
  the system. A `/hotfix` is told about the system but not held to it.

### Screens in the spec

A `/feature` or `/fix` that changes what the user sees draws it before asking
for approval. The spec lists each screen under `## Screens` (`- **S-1** — order
list, empty · AC-1`), or `- _(none)_`; the main agent draws them as static HTML
in the product's own look (its design system, when `designSystem` names one)
and the spec page shows them next to the criteria.

`gated wf screens <file.html>` hands the drawings over. The approval question is
refused while a listed screen is not drawn, and the approval covers the
drawings: a change after it stops the run like a change to the criteria.
`gated spec-extract` points test writers, implementers and judges at them.

### Doc language

`"locale"` in `gated.config.json` is the language of the item docs: `"en"`
(default) or `"pt-BR"`. It picks the templates (`templates/<locale>/`), the
headings, labels and spec-row column words the engine reads and writes, and the
summary page's labels. With `pt-BR` the mechanic's docs-language check is off
(its FACTS say `off (locale pt-BR)`), and `gated wf protocol` ends with the
glossary of the section names. Engine messages, agent prompts and the protocol
stay English. Any other value is an error. Do not switch an existing
repository's locale without migrating its docs: the engine reads earlier item
docs, and under the other locale their sections read as missing.

## Use

| Command | For |
|---|---|
| `/gated-pipeline:feature <what>` | new behaviour, with an interview and a spec |
| `/gated-pipeline:fix <what is broken>` | a bug, reproduced by a red test first |
| `/gated-pipeline:hotfix <incident>` | production incident, shortest safe path (from `development`, or from `main` when `branches.hotfixBases` offers it) |
| `/gated-pipeline:retire <what>` | remove dead code or tests with proof |
| `/gated-pipeline:heavy-config` | tune how many heavy jobs (Stryker, e2e) run at once |

The model drives the pipeline with the `gated` command (`cli/gated`, put on
the Bash PATH by the plugin's SessionStart hook): `gated wf start|stage|get|…`, `gated gate-mechanic`,
`gated gate-mutate`, `gated merge-approved` and the other public tools. Tools
that are hooks (`interview-record`, `unlock-record`, `answer-gate`, …) are not
callable through `gated`.

### Project code that needs the engine

The engine's path changes with every plugin version, so a project never writes
it down. `GATED_ENGINE` holds the absolute path of the engine's `scripts/`
directory: `gated` sets it for every tool and every process a tool starts
(Stryker under `gate-mutate`, `retire`, `test-dedupe`; the commands
`gate-mechanic` runs), and the plugin's SessionStart hook exports it to the
Bash tool. `gated path` prints it; `gated path <module>` prints one module's
path. A project file loads an engine module with

```js
import { pathToFileURL } from 'node:url';
if (!process.env.GATED_ENGINE) throw new Error('GATED_ENGINE is not set: run through `gated`');
const { gateJestOptions, gateStrykerOptions } = await import(pathToFileURL(`${process.env.GATED_ENGINE}/stryker-gate-options.mjs`).href);
```

(that is how a `stryker.config.mjs` takes the gate's Stryker options). Outside
Claude Code, set it from a checkout of the pinned tag. A small helper with no
pipeline meaning (`run-as-main`) is better inlined.

A project that ran the pipeline vendored may keep tests in `.claude/hooks`
that check its own content against the pipeline and import the engine by
relative path. `gated hook-tests [file…]` runs them unchanged: it builds the
vendored layout in a temporary git worktree of the project (its uncommitted
changes and `node_modules` brought in; this engine, its test kits, agents and
protocol under `.claude`; the plugin's hooks and `Bash(gated *)` written back
as vendored settings), with the project's `gated.config.json` as the registry
of the fixture repos the tests make. `gate-mechanic` runs it when the project
has `.claude/hooks/*.test.mjs`.

## How the plugin protects itself

The engine lives in `~/.claude/plugins/cache/…`, outside the project. The
`guard-engine` hook denies edits under `~/.claude/plugins` (and the plugin data
directory), shell commands that name it other than plain readers, and `gated`
calls to private tools. Naming the engine through `$GATED_ENGINE`,
`$(gated path …)` or `$(gated root)` in a command counts as naming it. An item records the plugin version at `wf start`;
`wf stage` refuses if the engine changed under it. `wf start` also refuses
until the plugin's SessionStart hook has run in the session — enable the
plugin, then start a new session (or `/reload-plugins`).

## Limitations

- Apps must live in subdirectories (`server/`, `web/`, `packages/*`); a
  single package at the repository root is not classified as an app yet.
- Agents and protocol text carry conventions of the source monorepo (NestJS +
  Prisma server, React frontends, a Go service, Expo mobile); a project with a
  different stack follows them where they apply and its own CLAUDE.md where
  they do not.
- The OKF knowledge bundle (`docs/` as an Open Knowledge Format bundle,
  regenerated by `gated okf-migrate`) is opt-in: `"okf": true` in
  `gated.config.json`. Its privacy check knows Brazilian phone numbers and
  CPF/CNPJ.
- Mutation testing assumes StrykerJS (Jest or Vitest runner).
- Linux is the tested platform; heavy jobs use `systemd-run --user` scopes
  when available.

## Develop

```
npm test                                  # the engine suite (node --test)
node scripts/run-tests.mjs wf.test.mjs -- --test-concurrency=4
claude plugin validate . --strict
claude --plugin-dir .                     # dogfood the checkout in a session
```

The tests came from the repository where the engine lived in `.claude/hooks`
and still address it by those paths. `scripts/run-tests.mjs` assembles that
layout in a temporary directory (engine + tests in `.claude/hooks`, agents,
protocol as `.claude/skills/_pipeline`, templates as `docs/templates`) and runs
them there unchanged; the engine detects the vendored layout and behaves
exactly as before. `test/plugin/*.test.mjs` run in place and pin what only the
installed-plugin layout does. `test/fixtures/gated.config.json` is the fixture
monorepo's config. The md
the plugin ships names its tools `gated <tool>`; the mirror renders it back to
the vendored form, reference by reference (`test/fixtures/vendored-forms.json`),
so the suite's wording checks hold the shipped text to the same text, renamed.

A checkout loaded with `--plugin-dir` is not under `~/.claude/plugins` and so
is not protected by `guard-engine`.

## License

Apache-2.0
