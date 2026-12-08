---
type: Template
title: "Template do doc de hotfix"
description: "Modelo de que wf.mjs start semeia o doc de um /hotfix: o que quebrou, o conserto mínimo, o teste de regressão, a validação e a prosa da página de resumo."
timestamp: 2026-12-07T13:17:15Z
---
<!-- Template para docs de /hotfix — faixa leve (incident | small). Corpo ≤ ~15 linhas, sem Mermaid. -->
<!-- Regras OKF deste doc (docs/knowledge/okf.md):
     - o frontmatter (type, title, description, timestamp) é gerado por `gated wf start` — não o copie do template;
     - `description`: troque o texto provisório por uma frase em pt-BR sobre o que o item entrega, até o estágio docs;
     - links internos raiz-absolutos (`/knowledge/…`), nunca relativos — o `finish` confere;
     - depois da última edição em docs/ e antes do `finish`: `gated okf-migrate --stamp` e commit. -->

# Hotfix: <name>

- **Slug:** <slug>
- **Date:** <YYYY-MM-DD>
- **Tipo:** <incident | small>

## O que quebrou
<uma ou duas linhas>

## Fix
<a mudança mínima>

## Teste
<caminho do teste de regressão (VERMELHO antes, VERDE depois), ou "skipped: <motivo>">

## Validação
lint <…> · build <…> · test <…> · juiz `depth` <sem blocker | blocker consertado: … | major consertado (small): …> · Resultado: <PASS | ROUND CAP REACHED>

## Adiado
<majors (incident) e minors do juiz, cada um com `/fix <slug>` sugerido; card de `docs/knowledge/` desatualizado; e2e: nenhum (hotfix) — ou "nada">

## Impacto
<uma linha — quem/o que isso afeta>

<!-- Prosa do resumo, uma linha cada; a página (`summary-page.mjs`) pinta "Em resumo" e "O que
     mudou" em até 2000 caracteres visíveis, e "Achados e próximos passos" em até 1000 à parte. `finish` recusa com
     "Em resumo" vazio ou acima de 600 caracteres, e com "O que mudou", "Pré-mortem" ou **Sinal:**
     vazios — ou `finish --no-summary "<motivo>"`. "Testes enfraquecidos" e "Avisos do teto" são
     obrigatórias quando se aplicam (até 500 caracteres cada na página). -->

## Origem
<!-- Preenchida pelo agente `origin-tracer` via `gated origin write` (nunca à mão);
     fica fora de `## Especificações`/`## Regras`. Formato de cada linha (≤ 200 caracteres no motivo):
     `- **<specs|docs|correção|backfill>:** <classe> · origem: `<slug do item>` · confiança: <alta|média|baixa> · evidência: <sha curto> · motivo: <texto>`
     Classes: lacuna-de-spec, implementação, regressão, externa, desconhecida, não-determinada, não-se-aplica. -->
- _(preenchido pelo origin-tracer)_

## Em resumo
<!-- 1–2 frases, até 600 caracteres: o que foi feito. -->
<…>

## O que mudou
- <mudança visível>

## Achados e próximos passos
<!-- 4ª seção da página de resumo, até 1000 caracteres visíveis (`ACHADOS_TEXT_MAX`), fora dos 2000
     das outras três. A página abre com uma linha gerada dos fatos (rodadas, confirmados, adiados,
     retries); aqui vão os bullets que a explicam: o que o portão achou e o que falta fazer, com
     ids e paths — nunca dado de cliente. `gated wf finish` recusa a seção vazia. -->
- <achado ou próximo passo>

## Testes enfraquecidos
<!-- Obrigatória quando um teste travado foi alterado pelo dono do teste ou o portão apontou
     enfraquecimento: `gated wf finish` recusa a seção vazia nesse caso. Resuma o que mudou em cada
     arquivo e por quê (até 500 caracteres visíveis na página). Ids e caminhos — nunca trecho de
     teste, de log ou dado de cliente. Sem enfraquecimento: `_(nenhum)_`. -->
- _(nenhum)_

## Avisos do teto
<!-- Obrigatória quando a rodada única do hotfix terminou sem PASS (o teto do hotfix é 1 rodada):
     `gated wf finish` recusa a seção vazia nesse caso. Diga o que ficou aberto e o risco de mergear
     assim (até 500 caracteres visíveis na página). Ids e caminhos — nunca trecho de teste, de log
     ou dado de cliente. Rodada com PASS: `_(nenhum)_`. -->
- _(nenhum)_

## Prova visual
- <![legenda](https://…) ou sem prova visual — motivo>

## Pré-mortem
- <causa provável → sinal que a denuncia>

## Reversão
- **Sinal:** <o que manda reverter>
- **Limiar:** <a partir de quanto>

## Não testado
- <o que ficou sem teste — motivo>

## Decisões
- <decisão — por quê — consequência>

## Resumo publicado
<!-- Hotfix não tem estágio specs nem modo pause: só a página de resumo, e `gated wf finish` recusa
     sem o link. Sem rede/sem tempo: `finish --no-summary "<motivo>"` e o motivo fica no arquivo. -->
- _(publique a página e cole o link aqui)_

## Custo em tokens

<!-- gerado por token-ledger.mjs; não edite -->

- **Total:** sem dados — nenhum transcrito do item
