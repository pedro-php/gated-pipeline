---
type: Template
title: "Template do doc de retire"
description: "Modelo de que wf.mjs start semeia o doc de um /retire: o alvo e as premissas, o plano de linhas P-n e as páginas publicadas."
timestamp: 2026-11-24T14:38:07Z
---
<!-- Template para docs de /retire — a faixa que aposenta testes com prova. Sem código: só testes, docs/ e .claude/test-harness.json. -->
<!-- Regras OKF deste doc (docs/knowledge/okf.md):
     - o frontmatter (type, title, description, timestamp) é gerado por `gated wf start` — não o copie do template;
     - `description`: troque o texto provisório por uma frase em pt-BR sobre o que o item entrega, até o estágio docs;
     - links internos raiz-absolutos (`/knowledge/…`), nunca relativos — o `finish` confere. -->

# Retire: <name>

- **Slug:** <slug>
- **Date:** <YYYY-MM-DD>

## Escopo da aposentadoria
Alvo: `<caminho ou glob>`

**Premissas**
<!-- Um bullet por premissa, com destino: `- <premissa> — perguntado Q-<n> → <resposta>`,
     `- <premissa> — resolvido por <fonte> → <conclusão>` ou `- _(nenhuma)_`, sozinho. -->
- <premissa> — perguntado Q-<n> → <resposta>

## Especificações
<!-- Formato da linha do plano, gravada por `gated retire plan` (não escreva à mão): **P-n** — delete · `<arquivo de teste>` › `<título completo>` · <motivo> · covered by `<arquivo de teste>` › `<título completo>` · found · risk: no (a gramática da linha é sempre em inglês) -->

## Regras
- **R-1** — só testes, `docs/` e `.claude/test-harness.json` mudam: nenhum código de produção é tocado.

## Plano publicado
- <link da página do plano>

## Validação
<!-- A prova roda no estágio tests, assunto a assunto: `gated retire prove <assunto>` (cobertura antes e depois; em caminho de risco, Stryker só sobre as linhas dos candidatos de risco); depois um validator-depth propõe testemunhas que `gated retire witness <P-n> <patch>` julga; candidato que falha volta por `gated retire restore`. O `stage validation` recusa assunto sem prova da árvore atual ou candidato sem veredito. A validação é só o mecânico (portão + `gated retire check`), sem juiz; um FAIL se conserta só com `gated retire restore <P-n|G-n> --reason <motivo>`. -->

## Em resumo
<o que foi aposentado e a prova, em pt-BR>

## O que mudou
<testes apagados, fundidos ou movidos para o harness>

## Achados e próximos passos
<achados dos juizes e o que ficou para depois>

## Pré-mortem
<como esta aposentadoria poderia esconder uma regressão>

## Reversão
<como desfazer: reverter o commit do item restaura os testes>

## Resumo publicado
- <link da página de resumo>

## Custo em tokens

<!-- gerado por token-ledger.mjs; não edite -->

- **Total:** sem dados — nenhum transcrito do item
