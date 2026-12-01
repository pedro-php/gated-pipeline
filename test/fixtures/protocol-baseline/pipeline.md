# Pipeline protocol — core (shared by /feature, /fix)

Two files: this one (read at start) and [`gate.md`](gate.md) (the validation gate — read **only** at `validation`).
`/hotfix` has its own lighter rules in its `SKILL.md`. Card (pt-BR): `docs/knowledge/pipeline.md`.

Pipeline: **specs → tests → implementation → validation → docs → done**, then the **user** approves
the merge. **One flow, no modes.** The user is present in `specs` only: the spec is published,
approved by a question in the chat, and from then on the run goes alone to the merge question — the
Stop hook (`guard-completion.mjs`) holds the turn in every stage but `specs`. `guard-stage.mjs` enforces stage order: no implementation source before
spec + tests exist, no edit of an existing test during `implementation`/`validation`.

## State — manage it only through the CLI (never hand-edit JSON)

```
node .claude/hooks/wf.mjs start <slug> <feature|fix>
node .claude/hooks/wf.mjs start <slug> hotfix <incident|small>
node .claude/hooks/wf.mjs stage <specs|tests|implementation|validation|docs>
node .claude/hooks/wf.mjs stage <next> --<escape> "<motivo>"   # escapes, all on the page:
#   tests: --no-interface · implementation: --no-red-check
#   validation: --force-lane (hotfix) --no-preflight --survivors · any: --rewind (going back)
node .claude/hooks/wf.mjs get
node .claude/hooks/wf.mjs tier                 # full|reduced + risk axes
node .claude/hooks/wf.mjs model <role> <id>
node .claude/hooks/wf.mjs test-lock <file>
node .claude/hooks/wf.mjs unlock-request <file> "<why>"
node .claude/hooks/wf.mjs spec-question        # specs only: the approval question, as JSON
node .claude/hooks/wf.mjs await "<question>"   # specs only
node .claude/hooks/wf.mjs bail "<motivo>"      # tests…validation: end a stuck run with a page
node .claude/hooks/wf.mjs merge-question [<branch>]
node .claude/hooks/wf.mjs round <premutate|start [--survivors "<motivo>"]|retry "<motivo>"|get>
node .claude/hooks/wf.mjs pref-get testScope
node .claude/hooks/wf.mjs pref-set testScope <all|specific>
node .claude/hooks/wf.mjs finish               # refuses without the published summary link
node .claude/hooks/wf.mjs finish --no-summary "<motivo>"
node .claude/hooks/wf.mjs finish --no-okf "<motivo>"   # never covers pii-suspect
node .claude/hooks/wf.mjs abandon              # only with explicit user approval
```

- One active item per worktree. `start` refuses while another is unfinished: report it and ask —
  **resume** or **abandon**.
- `<slug>` = kebab-case. Doc path is automatic: `docs/{features,fixes,hotfixes}/<date>-<slug>.md`, seeded by `start` (template + OKF frontmatter), never over a file.
- **Call `wf.mjs stage <next>` immediately before each stage** so the hook opens the right files.
  Each move runs its checks (listed under the stage) and refuses with the reason; every escape flag
  is recorded. Stages move **one step forward**; going back needs `--rewind "<motivo>"` (a page
  condition). The test lock and its snapshot survive a rewind.
- **Which tree gets written.** `wf` writes the state of your **cwd**'s tree (replies echo `root`)
  — run the copy in the tree you edit; **never** `cd` to the main tree.
- **After specs the run never stops for the user.** No way forward (contradictory spec, no heavy
  slot, the spec needs reopening) → `wf.mjs bail "<motivo>"`: records stage and reason, stops this
  worktree's heavy step, jumps to `docs`; the page says **NÃO MERGEAR** — `run encerrado em
  <estágio>: <motivo>`. `finish` still needs the published page. `wf.mjs await` exists only in `specs`.
  The Stop hook self-releases after 3 blocked stops at one stage — a bug: report it.
- **Every agent's output starts with `MODEL: <id>`.** Record it: `wf.mjs model <role> <id>` (roles:
  `spec-writer`, `spec-questioner`, `test-writer`, `implementer`, `test-owner`, lenses); the page
  flags a silent model change.
- **Items started before this flow** (no `flow: 2`) finish under the old rules (no spec approval,
  frozen spec or new mandatory sections); the merge question applies to them too.

## Path rules the hook enforces
- `docs/**` → writable every stage.
- test files (`*.spec.ts`, `*.db-spec.ts`, `*.test.ts(x)`, `*.e2e-spec.ts`, anything under `e2e/`) → writable from tests stage on. Test-support code under `src/` counts as test: `__tests__/`, `__mocks__/`, `test-utils/`, `fixtures/`, `setupTests.*`, `{jest,vitest}.setup.*`.
- **stubs** — at stage `tests`, a **new** file under `src/` may be created only when it carries the marker `@pipeline-stub` and only `throw new Error('NotImplemented…')` (no `if (`, `for (`, `while (`, `await `, `.map(`). Editing an existing `src/` file stays denied.
- impl source (`server/src/**`, `socket/src/**`, `frontend/src/**`, `packages/<nome>/src/**`) → writable from implementation stage on.
- **test lock** — entering `implementation` records every existing test file; during `implementation` and `validation` Edit/Write on them is denied to every agent but the `test-owner` holding an `unlock-request` of this session (see implementation). New test files are allowed. Bash is never denied because of the lock: the `lock-restore.mjs` hook puts back, from the lock snapshot, any locked test a command changed or deleted, and logs it in `test-lock.log` (on the page). Every unlock stays in `unlock-history.jsonl` until the next `start`. Exception: a deleted test listed as ``- **Remove** `<path>` — <why>`` in the approved `## Regras` stays deleted.
- `.claude/state/spec-approval.json` and `approvals/` → only the `answer-gate.mjs` hook, from the user's answer; no tool writes them and Bash naming `answer-gate` is denied. `unlocks.json`, `unlock-history.jsonl`, `test-lock.log` → only the hooks (`unlock-record.mjs`, `lock-restore.mjs`, the guard); `current.json` and `unlock-requests.json` → only `wf.mjs`. `gated-heavy/` → no tool: `config.json` only the user (`/heavy-config`); `queue.json`, `tickets.json` only `heavy-slot.mjs`.
- `git push`/`pull`/`reset`/`update-ref`/`branch -f`/`fetch` moving `development`/`main` → denied (also via `-C <dir>` or `cd`); `git merge <item branch>` → denied without a recorded approval of its `HEAD`.
- everything else (configs, `package.json`) → always writable.

The stage rules apply to **Bash too** (redirects, `tee`, `sed -i`, `mv`/`cp`).

**Worktree path rule.** A worktree (`.claude/worktrees/<name>/`) is a separate on-disk copy:
**always** prefix Read/Edit/Write paths with its root. `guard-worktree-path.mjs` denies main-tree
edits and prints the corrected path.

## Token discipline — docs first, code last
1. Start from `docs/knowledge/index.md`; open the specific card/contract (big cards are folders: `index.md`, then one section file).
2. Read or grep `src/` **only** when docs give no answer — then update the card in the docs stage.
3. Subagents get the extract, not the doc: `node .claude/hooks/spec-extract.mjs <doc>` prints Especificações (with the tables), Regras, Interface and Perguntas das amostras.

## Stage duties

**specs** — **Never guess, and ask a lot.** This stage is the **last contact** with the user before the merge question: ask every question now (`AskUserQuestion`, as many calls as it takes) — behaviour, edges, each doubtful table row, scope, and `testScope` (`all`/`specific`, `wf.mjs pref-set`) when `pref-get` is null. Hunt **contradictions, drift, inconsistencies** vs `docs/knowledge/`, prior specs and code before writing. "Premissas e questões em aberto" must be empty/resolved before advancing.
- **Writer: Opus at high effort.** Session not on Opus → spawn the `spec-writer` agent (request, the user's answers, doc path); you review.
- **Example tables.** Under each `AC-n` line, a markdown table whose first column is `ex` (a letter per row), then the inputs, then at least one column starting with `esperado`. The rows are what the user approves and what the tests run. An AC that fits no table carries `**Sem tabela:** <motivo>` on its line (each one is a page condition). Optional `## Regras`: invariants as `- **R-n** — <fórmula>`, each pinned by a hand-written test. Synthetic data only — never customer data. `stage tests` refuses an AC with neither table nor marker, and a malformed table (`spec-rows.mjs`).
- **`## Interface`** — every name the tests will touch (routes + DTOs, repository signatures, socket payloads, UI labels/roles), one per line: `- novo: \`X\`` (must not exist yet) or `- existente: \`X\`` (must exist in `server/src`, `socket/src`, `frontend/src`, `packages/<nome>/`, `shared`, `.claude`). `interface-check.mjs` runs on `stage tests`; escape `--no-interface "<motivo>"`.
- **Every `AC-n` line carries `**Falha:**`** (what breaks if it is missing) — `stage tests` refuses one without it. Optional `**Log:**`: the decision-log point (`docs/knowledge/conventions.md` › "Log de decisão").
- **Sample questions.** Spawn **3** `spec-questioner` agents (sonnet) in one message, independent contexts, each with one checklist (edges and missing rows · testability & Interface · tenancy, perms, personal data/LGPD) and the `spec-extract.mjs` output. The writer triages (answers what docs/code settle, drops false alarms) and records each question with its fate in `## Perguntas das amostras`; the rest goes to the user now.
- **Publish and approve — always.** Publish the spec page ([Páginas publicadas](#páginas-publicadas)), link it under `## Spec publicada`, run `wf.mjs spec-question` and ask the user with `AskUserQuestion` using **exactly** the printed `question` and the labels `approve`/`reject`. The hook records the approval with the fingerprint of `## Especificações` + `## Regras`; `Revisar spec` → revise, republish, ask again. `stage tests` refuses, in this order: bad examples, no page link, no approval, approval of another fingerprint. It then generates `spec-rows/<slug>.json` (`spec-rows.mjs gen`).
- **OKF** (`docs/knowledge/okf.md`): root-absolute links (`/knowledge/x.md`; a doc not yet written, in code); `spec-question` refuses bad frontmatter, relative or broken links, personal data.
- **The approved spec is frozen.** A later change to `## Especificações`/`## Regras` makes every stage move and `finish` refuse with `a spec mudou depois da aprovação` (checkbox marks and `## Linhas contestadas` do not count); `stage specs --rewind` is refused → `wf.mjs bail`. A changed `## Interface` is a page condition.

**tests** — **Failing** tests that pin the spec, written by the `test-writer` agent (opus) from the `spec-extract.mjs` output only — never the implementation, never your context:
- `server/` → Jest `*.spec.ts` (Postgres repository specs: `*.db-spec.ts`, `npm --prefix server run test:db`) · `socket/`, `packages/<nome>/` → Jest `*.spec.ts` · `frontend/` → Vitest + RTL `*.test.tsx` · end-to-end → Playwright under `e2e/` · pure logic → `fast-check` property tests.
- **Tests come from the rows.** An AC with a table gets a runner over `specRows('<slug>', 'AC-n')` (`spec-rows/load.cjs`), titled with the `AC-n` and the row's `ex`; row values are never copied into the test file. `Sem tabela` ACs and `R-n` rules get hand-written tests that name their id. Record test paths in the doc (they drive "specific" scope).
- It may create **stubs** so tests compile. New tests never read `src/` as text (`prisma/migrations/**` SQL is allowed). Package rules (`docs/knowledge/`): `conventions-server.md`, `conventions-socket.md`, `conventions-frontend.md`, `conventions-packages.md`.
- **`wf.mjs stage implementation`** runs `red-check.mjs` (every AC and `R-n` test must fail on an **assertion** or `NotImplemented` — never `Cannot find module`, `SyntaxError`, `TypeError`/`ReferenceError`, TS error; e2e-only ACs are listed "não checado — e2e"; escape `--no-red-check "<motivo>"`), `spec-rows.mjs check` (the rows file equals what the doc generates) and `spec-rows.mjs runners` (every AC with a table has its `specRows` runner naming each `esperado*` column), then records the **test lock** and the implementation-start snapshot.

**implementation** — done by the `implementer` subagent (opus, xhigh), never by you. Its brief is the spec extract, the test paths and the conventions files (`docs/knowledge/conventions.md` + the package file) — **nothing about what happens after it hands back**. It ships documented API surfaces (REST → Swagger `@Api*`; socket event → entry in `docs/knowledge/contracts/socket-events/`), DB access only in `*.repository.ts`, and the spec's `**Log:**` points (`debug`; `event`, `contaId`, `conversationId`, `decision`, `reason` — ids only).
- **A test that conflicts with the spec** → `wf.mjs unlock-request <file> "<why>"`, then spawn the `test-owner` agent (opus, fresh context: spec extract, test, failure, reason — never the implementation). Its edit is allowed at once; `unlock-record.mjs` records it (`via: "test-owner"`), the page says `teste alterado pelo dono do teste: <arquivo>`, and any weakening is summarized in `## Testes enfraquecidos`.
- **An example row that is wrong** → the run continues: add `` - `AC-n.x` — <motivo> `` under `## Linhas contestadas`, run `node .claude/hooks/spec-rows.mjs gen` (`specRows` then skips that row). The page carries `linha de exemplo contestada: AC-n.x — <motivo>` — never a plain MERGE. Never edit the table.

**Leaving implementation** — `stage validation` needs the `preflight` judge and `round premutate` on this tree ([`gate.md`](gate.md) › "Before round 1").

**validation** — read [`gate.md`](gate.md) now. Tier by script (`wf.mjs tier`), mechanic by script (`gate-mechanic.mjs`), routed judges that must reproduce, cap 3 rounds, fixes by the `implementer`.

**docs** — `wf.mjs stage docs` runs `okf-migrate.mjs --stamp` (reply `okfStamp`). Finalize the item doc (outcome, decisions, **Mermaid** diagram; provisional `description` → one pt-BR sentence), update affected `docs/knowledge/` cards/contracts, write the page's prose. After the last `docs/` edit: `node scripts/okf-migrate.mjs --stamp` + commit. Then **generate and publish the summary page**, link it under `## Resumo publicado`, then `wf.mjs finish` — it checks the full OKF bundle too (`--no-okf "<motivo>"`, never `pii-suspect`, also after `bail`).

**E2E is declared, never omitted** — a new user-facing flow states in "Resultado" whether it gained e2e; if not, deferred work, **named, with the reason** — as are unfixed single-judge `minor`s.

## Merge — only the user approves

After `finish`, in every lane: run `wf.mjs merge-question` and ask the user with `AskUserQuestion`
**exactly** the printed `question` (`Mergear <branch> @ <sha8> em development? Página: <veredito>`),
labels `approve`/`reject`, next to the page link (`approve` = `Mergear`, or `Mergear mesmo assim` —
an override — when the page says NÃO MERGEAR or has no decision). `answer-gate.mjs` writes the
approval (branch, `HEAD`, decision) into the **main checkout's** `.claude/state/approvals/`; another
text, sha or verdict records nothing. Then, **from the main checkout** (a worktree session cannot
merge), `node .claude/hooks/merge-approved.mjs <branch>`: a **local** `git merge --no-ff`, never
push, refused off `development`, when the branch moved or nothing merged; then typecheck of the
changed packages and the item's e2e specs. `Não mergear` → stop. Later merges: `wf.mjs merge-question <branch>`.

## Páginas publicadas

Two pages reach the **user**: the spec (always, before a single test exists) and the closing
summary. Both are published with the **Artifact** tool as a small HTML page
and linked from the item doc; `wf` enforces both links (`stage tests`, `finish`). `/hotfix` has no
specs stage, so only the summary.

**Facts come from a command, never from memory.** `node .claude/hooks/summary-facts.mjs` prints
JSON: item, diff against `development`, `AC-n`/`R-n` with their tests, gate tier/scope/verdict and
rounds, integrity (weakening, `.only`/`skip`, Stryker, test lock), `contestedRows`, `bail`, models,
risk, visual proof, prose, `okfBundle`, the **decision**, and `missing` — what it could not
establish. **`missing` weighs on the decision.**

**The summary page is generated, not hand-filled.** `node .claude/hooks/summary-page.mjs --out
<scratchpad>/resumo.html` renders it from those facts. The agent writes **prose into the item doc**
and nowhere else — `## Em resumo` (one paragraph, ≤ 600 characters), `## O que mudou`,
`## Achados e próximos passos`, `## Avisos do teto`, `## Testes enfraquecidos`, `## Prova visual`,
`## Pré-mortem`, `## Reversão` (`**Sinal:**`, `**Limiar:**`), `## Não testado`, `## Decisões` — and
the verdict comes from `decide()`, never from the agent:

| Veredito | Quando |
|---|---|
| **NÃO MERGEAR** | veredito do gate ausente ou `FAIL` · `AC-n` ou `R-n` sem teste que o nomeie (`**Prova:** portão` + PASS + `Escopo: all` = condição) · `[blocker]` adiado/aberto · `.only` adicionado · bundle OKF inválido · run encerrado por `bail` (e, junto, spec alterada depois da aprovação) |
| **MERGE COM CONDIÇÕES** | nenhuma acima, mas: `ROUND CAP REACHED` · achado adiado/aberto · linha de exemplo contestada · AC sem tabela de exemplos · Interface alterada depois da aprovação · teste alterado pelo dono do teste · mutante vivo (fora de caminho de risco = aviso, só a contagem) · migração · feature sem e2e · AC "não checado — e2e" · `## Riscos não provados` não vazio · `--rewind` e demais escapes · `skip`/`todo` adicionado · `frontend/` sem prova visual · `## Não testado` não vazio · `missing` não vazio |
| **MERGE** | nada acima |

Severity prefixes the finding in its `Rodadas do portão` row (`[blocker]`, `[major]`, `[minor]`).
`wf.mjs finish` refuses a doc without `Em resumo` (or over 600 characters), `O que
mudou`, `Achados e próximos passos`, `Pré-mortem` or the `**Sinal:**` of `Reversão`. It also refuses
an empty **`## Avisos do teto`** when the cap was reached (what still fails, per finding) and an
empty **`## Testes enfraquecidos`** when a test was weakened or unlocked (file, change, why) —
`_(nenhum)_` counts as empty there. Both cite ids and paths, never excerpts.

| Página | Seções, nessa ordem |
|---|---|
| **Spec** (sempre, antes de `tests`) | cabeçalho (item · tipo · data · **aguardando aprovação**) · **Objetivo** em uma frase · **Critérios de aceitação** `AC-n`, um por linha, com a **Falha** e a **tabela de exemplos** — é isso que o usuário aprova · **Regras** · **Interface** · **Escopo** dentro/fora · **Contradições verificadas** · **Perguntas das amostras** e o que foi respondido · **Plano**: pacotes e contratos afetados, tier previsto |
| **Resumo** (docs, sempre — gerado) | As três primeiras seções em texto visível ≤ 2000 caracteres (`PAGE_TEXT_MAX`): **Decisão** (veredito, ação, motivos, condições) · **Em resumo** · **O que mudou**. Não cabendo, o gerador corta por prioridade e marca com `…`, e informa `textLength` e `truncated`. Depois **Achados e próximos passos** (≤ 1000, `ACHADOS_TEXT_MAX`): linha gerada do portão + bullets do doc. Por fim, só quando se aplicam, **Avisos do teto** e **Testes enfraquecidos** (≤ 500 cada, `WARN_TEXT_MAX`). Sem cabeçalho nem rodapé |

**Prova visual** (decision only; `frontend/` without it is a condition). The item's e2e specs save
`page.screenshot()` into `e2e/evidencia/<slug>/` (gitignored; `visual.candidates`); upload them
as assets of the summary Artifact (`artifact-capabilities` skill, `assets`) and paste
`![legenda](url)` under `## Prova visual`, url **exactly** as returned. No e2e → `sem prova visual — <motivo>`.

**Mecânica**
- Resumo: `summary-page.mjs --out …`, then publish that file; never edit the generated HTML.
- Spec: casca `docs/templates/artifact-pagina.html` → scratchpad, preencha `<main>`, publique.
- Publicação: **Artifact** (`file_path`, `icon`, `title`); republicar passa a `url` existente.
- Link no doc (`## Spec publicada` / `## Resumo publicado`) **antes** de `wf.mjs spec-question` /
  `wf.mjs finish`; o placeholder não conta. Nada de segredo, token, `.env` ou dado de cliente.
- Escape gravado: `wf.mjs finish --no-summary "<motivo>"` (incidente de `/hotfix`; o `/fix` seguinte publica).

## Validation gate

Lives in [`gate.md`](gate.md). Read it when you enter `validation`, not before.
