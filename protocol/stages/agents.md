## Token discipline — docs first, code last
1. Start from `docs/knowledge/index.md`; open the specific card/contract (big cards are folders: `index.md`, then one section file).
2. Read or grep `src/` **only** when docs give no answer — then update the card in the docs stage.
3. Subagents get the extract, not the doc: `gated spec-extract <doc>` prints Especificações (with the tables), Regras, Interface and Perguntas das amostras.
4. **Subagent briefs after `specs`** carry the `spec-extract.mjs` output — never the whole item doc nor
   `docs/knowledge/index.md`: the main agent names the cards the work needs. An agent that writes code
   or tests (`implementer`, `test-writer`, `test-owner`) also gets `docs/knowledge/conventions.md` + the
   `conventions-<pacote>.md` of each package it touches; `spec-writer` and `spec-questioner` research
   the docs themselves.
5. Scripted e2e runs go to subagent_type: "gated-pipeline:e2e-lane" (sonnet), never general-purpose; the main agent triages its report.
6. **Models are pinned in each agent's frontmatter.** Opus for reasoning roles — `spec-writer`,
   `test-owner`, `validator-depth` (depth, spec-blind and every refute the cascade leaves to it) — and
   two roles that launch an existing agent at another model/effort, `gated wf model <role> <id>
   --effort <e>`: the fixer `implementer-deep` (`implementer` on Opus, `xhigh`) and `depth-recheck` /
   `spec-blind-recheck` (`validator-depth` at `high`, round 2 over the fix diff). Sonnet for checklist
   roles (the spec questioner, the routed lenses, the e2e runner, the `mutant-writer` of the LLM mutants) and, at effort `medium` by decision
   of the user, for `implementer` and `test-writer`. Sonnet also goes first where a running test proves
   the result (the cascade): refute batches in rounds 1–2, `survivor`/`C` fixes and the stage runner;
   whatever would relax the gate stays on Opus.
7. **From `tests` on, one stage agent per stage.** Each stage runs in **one** `subagent_type: "gated-pipeline:pipeline-stage"` (opus, high), foreground, launched with the `brief` of `gated wf resume` and the model from `gated wf resume` (its `model`: Sonnet on the first launch of tests, implementation and docs, Opus otherwise) — the agent's frontmatter `opus` is only the default. You do only what the `action` of `resume` says, never read the slices of the launched stages, and after a compaction or in a new conversation run `gated wf resume` before anything else. The relaunch limit belongs to `resume` (at most 2 stage agents started, 3 launches). Record its model: `gated wf model pipeline-stage <id>`.
