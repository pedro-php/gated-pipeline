## Páginas publicadas

Two pages reach the **user**: the spec (always, before a single test exists) and the closing
summary, both published with the **Artifact** tool and linked from the item doc (`wf` enforces both
links: `stage tests`, `finish`). `/hotfix` has no specs stage, so only the summary.

**Facts come from a command, never from memory.** `node .claude/hooks/summary-facts.mjs` prints
JSON: item, diff, `AC-n`/`R-n` with their tests, gate tier/scope/verdict/rounds, integrity,
`contestedRows`, `bail`, models, risk, visual proof, prose, `okfBundle`, the **decision**, and
`missing` — what it could not establish. **`missing` weighs on the decision.**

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
| **Resumo** (docs, sempre — gerado) | As três primeiras seções em texto visível ≤ 2000 caracteres (`PAGE_TEXT_MAX`): **Decisão** (veredito, ação, motivos, condições) · **Em resumo** · **O que mudou**. Não cabendo, o gerador corta por prioridade e marca com `…`. Depois **Achados e próximos passos** (≤ 1000, `ACHADOS_TEXT_MAX`): linha gerada do portão + bullets do doc. Por fim, só quando se aplicam, **Avisos do teto** e **Testes enfraquecidos** (≤ 500 cada, `WARN_TEXT_MAX`). Sem cabeçalho nem rodapé |

A página da spec traz também o **registro de premissas** ao lado das respostas gravadas (`wf.mjs questions` imprime a linha-resumo: passadas, perguntadas, resolvidas por docs, estado).

**Prova visual** (decision only; `frontend/` without it is a condition). The item's e2e specs save
`page.screenshot()` into `e2e/evidencia/<slug>/` (gitignored; `visual.candidates`); upload them
as assets of the summary Artifact (`artifact-capabilities` skill, `assets`) and paste
`![legenda](url)` under `## Prova visual`, url **exactly** as returned. No e2e → `sem prova visual — <motivo>`.

**Mecânica**
- Resumo: `summary-page.mjs --out …`, publique esse arquivo; nunca edite o HTML gerado.
- Spec: casca `docs/templates/artifact-pagina.html` → scratchpad, preencha `<main>`, publique.
- Publicação: **Artifact** (`file_path`, `icon`, `title`); republicar passa a `url` existente.
- Link no doc (`## Spec publicada` / `## Resumo publicado`) **antes** de `wf.mjs spec-question` /
  `wf.mjs finish`; o placeholder não conta. Nada de segredo, token, `.env` ou dado de cliente.
- Escape gravado: `wf.mjs finish --no-summary "<motivo>"` (incidente de `/hotfix`; o `/fix` seguinte publica).
