---
type: Template
title: "Template do doc de fix"
description: "Modelo de que wf.mjs start semeia o doc de um /fix: problema observado, especificações com tabelas de exemplos, interface, validação e a prosa da página de resumo."
timestamp: 2026-12-07T13:17:15Z
---
<!-- Template para docs de /fix (correção de bug ou refactor). Prosa concisa + Mermaid. -->
<!-- Regras OKF deste doc (docs/knowledge/okf.md):
     - o frontmatter (type, title, description, timestamp) é gerado por `gated wf start` — não o copie do template;
     - `description`: troque o texto provisório por uma frase em pt-BR sobre o que o item entrega, até o estágio docs;
     - links internos raiz-absolutos (`/knowledge/…`), nunca relativos — o `spec-question` confere;
     - depois da última edição em docs/ e antes do `finish`: `gated okf-migrate --stamp` e commit. -->

# Fix: <name>

- **Slug:** <slug>
- **Date:** <YYYY-MM-DD>
- **Kind:** bug | refactor
- **Status:** specs | tests | implementation | validation | docs | done

## Problema
**Observado:** <o que acontece> · **Esperado:** <o que deveria acontecer>
**Impacto / raio de alcance:** <quem/o que é afetado>
**Contradições / desvios verificados:** <vs docs/contratos>

## Especificações
**Objetivo:** <o comportamento certo depois do fix — para um refactor: o que deve permanecer igual>

**Critérios de aceitação** _(todo AC fixado por um teste que nomeie seu ID)_
<!-- Tabela de exemplos: todo AC traz, logo abaixo, uma tabela cuja primeira coluna é `ex` (uma
     letra por linha, nunca número), as colunas de entrada e ao menos uma coluna `esperado`
     (ou `esperado: <o quê>`, uma por resultado). As linhas aprovadas viram os testes
     (`spec-rows/<slug>.json`). Cubra caso normal, entrada inválida, sem permissão ou outra conta,
     e vazio. AC que não cabe em tabela leva `**Sem tabela:** <motivo>` na própria linha.
     Só dado sintético nas células — nunca dado de cliente; não repita ids de AC nas células.
     `gated wf stage tests` recusa AC sem tabela e sem marcador. -->
- [ ] **AC-1** — <condição única e verificável> · **Falha:** <o que quebra se faltar> · **Log:** <ponto de log de decisão, opcional>

  | ex | <entrada> | <quem / estado> | esperado |
  |---|---|---|---|
  | a | <caso que hoje falha> | <…> | <resultado certo> |
  | b | <caso normal, que não pode mudar> | <…> | <resultado> |
  | c | <entrada inválida ou vazia> | <sem permissão ou outra conta> | <recusa> |

- [ ] **AC-2** — <condição única e verificável> · **Falha:** <o que quebra se faltar> · **Sem tabela:** <por que não cabe numa tabela>

**Escopo:** dentro — <…> · fora — <…>

**Premissas e questões em aberto** _(todo item destina cada premissa; a lista vai até a próxima linha que começa com `**`)_
<!-- Um bullet por premissa, na coluna 0, com destino obrigatório:
       - <premissa> — perguntado Q-<n>[, Q-<m>…] → <resposta>
       - <premissa> — resolvido por <fonte>[ · <fonte>…] → <conclusão>
         (fonte: link raiz-absoluto `[x](/caminho.md)` para um doc sob `docs/`, ou `caminho[:N[-M]]` em código)
       - _(nenhuma)_ — registro vazio, sozinho na lista. -->
- <premissa> — resolvido por <fonte> → <conclusão>

## Regras
<!-- Opcional. Invariantes que valem para toda entrada, uma por bullet: `- **R-n** — <fórmula>`
     (ex.: `- **R-1** — ∀ pedido p: total(p) ≥ 0`). Cada `R-n` é tratado como um AC: precisa de um
     teste que o nomeie (propriedade, escrita à mão) e não leva tabela. -->
- _(nenhuma)_

## Interface
<!-- Todo nome que os testes vão tocar: rotas + DTOs, assinaturas de repository, payloads de socket,
     rótulos e papéis de UI. Um por linha. `novo` não pode existir ainda; `existente` tem de existir
     em server/src, socket/src, frontend/src, shared ou .claude. `interface-check.mjs` confere em
     `gated wf stage tests` (escape `--no-interface "<motivo>"`). -->
- novo: `<nome>`
- existente: `<nome>`

## Telas
<!-- O que o usuário vai ver: cada tela que esta spec cria ou muda, um bullet por desenho (um estado
     com aparência diferente é um desenho próprio), citando os ACs que ela mostra
       - **S-1** — lista de pedidos, vazia · AC-1, AC-3
     Nada visível muda → `- _(nenhum)_`, sozinho. O agente principal desenha as telas
     (`gated wf screens <arquivo.html>`) e a página da spec as mostra; `spec-question` recusa este
     placeholder e uma tela listada sem desenho. Congelada com a aprovação. -->
- **S-1** — <tela, estado> · <AC-n>

## Substitui
<!-- Os testes existentes cujo comportamento esta spec muda, um bullet por teste
       - `<caminho>` › `<título>` — substituído por AC-n
     ou, para um arquivo inteiro,
       - `<caminho>` — arquivo inteiro, substituído por AC-n
     Nenhum → `- _(nenhum)_`, sozinho.
     O AC-n tem de existir nas Especificações deste doc. Teste de tenancy/permissão substituído
     aparece para o usuário antes da aprovação. `gated wf stage tests` recusa este placeholder, a seção
     vazia e linha fora do formato. -->
- <caminho> › <título> — substituído por <AC-n>

## Arquivos de teste novos
<!-- Opcional. Teste novo vai para um arquivo de teste existente do módulo, com o título
     `<slug> AC-n`; um arquivo de teste novo num módulo que já tem teste reprova no portão (`fold`).
     Justifique a exceção, um bullet por arquivo:
       - `<caminho>` — <motivo>
     O arquivo justificado não reprova e aparece na página como informação. -->
- _(nenhum)_

## Candidatos a aposentar
<!-- Testes que este item torna redundantes, um bullet por teste, para o /retire colher:
       - `<arquivo>` › `<título>` — <motivo>
     Nenhum → `- _(nenhum)_`. O `gated wf stage docs` acrescenta os que o portão já sabe redundantes.
     O `finish` confere só o formato (não se o teste existe) e recusa a linha-modelo acima. -->
- _(nenhum)_

## Perguntas das amostras
<!-- As 3 amostras `spec-questioner` (bordas; testabilidade e Interface; tenancy/perms/LGPD). O
     escritor responde o que docs/código resolvem, descarta alarme falso e leva o resto ao usuário:
     `specs` é o último ponto de contato antes do merge. `gated wf stage tests` recusa esta seção só com o placeholder. -->
- <pergunta — amostra — respondida (onde) · descartada (por quê) · perguntada ao usuário → resposta>

## Causa raiz
<a causa real assim que encontrada — para um refactor: o objetivo + comportamento que deve permanecer inalterado>

## Reprodução / teste de regressão
- <path — o teste que falha antes do fix (ou testes de caracterização para um refactor)>

```mermaid
%% Optional: before vs after flow, if the change alters a flow.
flowchart LR
  A[trigger] --> B[bug] 
  A --> C[fixed behavior]
```

## Fix
<o que mudou e por quê; arquivos notáveis>

## Validação
- Escopo: <all | specific> · Resultado: <PASS/FAIL>
- lint <…> · build <…> · unit <…> · e2e <…>

### Rodadas do portão
_(uma linha por achado, com o prefixo de severidade no achado — `[blocker]`, `[major]` ou `[minor]`:
a página de resumo recusa mergear com `[blocker]` adiado ou aberto; categorias A–G em
`gated wf protocol validation-fix`)_

| rodada | achado | lente | categoria | teste RED | resultado |
|---|---|---|---|---|---|
| 1 | <[blocker·major·minor] file:line — defeito> | <tenancy-perms · concurrency · input-validation · contract · depth · spec-blind · mecânico> | <A–G> | <path › nome, ou —> | <CONFIRMED · refutado · não reproduziu · adiado> |

## Testes alterados entre rodadas
<!-- gate-diff.mjs weakened lê esta seção: um arquivo listado aqui justifica asserção removida ou
     afrouxada, teste removido ou skip entre rodadas. Só com a decisão do usuário que mudou a spec. -->
- _(nenhum)_

## Mutantes equivalentes
<!-- gate-mutate.mjs lê esta seção: `caminho:linha` listado aqui justifica um mutante sobrevivente. -->
- _(nenhum)_

## Riscos não provados
<!-- Achado real que ninguém conseguiu reproduzir como teste falhando (corrida, vazamento entre
     contas). Não vazio = MERGE COM CONDIÇÕES. -->
- _(nenhum)_

## Linhas contestadas
<!-- Linha de exemplo que se mostrou errada ou impossível DEPOIS da aprovação da spec. A spec não
     muda: a linha é citada aqui, um bullet por linha, no formato  - `AC-n.x` — <motivo>
     (`AC-n` = o critério, `x` = o `ex` da linha). Rode `gated spec-rows gen` em
     seguida: a linha sai dos testes e vira condição na página de resumo. O motivo cita ids e
     caminhos — nunca trecho de teste, de log ou dado de cliente. -->
- _(nenhuma)_

## Testes enfraquecidos
<!-- Obrigatória quando um teste travado foi alterado pelo dono do teste ou o portão apontou
     enfraquecimento: `gated wf finish` recusa a seção vazia nesse caso. Resuma o que mudou em cada
     arquivo e por quê (até 500 caracteres visíveis na página). Ids e caminhos — nunca trecho de
     teste, de log ou dado de cliente. Sem enfraquecimento: `_(nenhum)_`. -->
- _(nenhum)_

## Avisos do teto
<!-- Obrigatória quando o portão chegou ao teto de rodadas sem PASS: `gated wf finish` recusa a
     seção vazia nesse caso. Diga o que ficou aberto e o risco de mergear assim (até 500 caracteres
     visíveis na página). Ids e caminhos — nunca trecho de teste, de log ou dado de cliente.
     Teto não atingido: `_(nenhum)_`. -->
- _(nenhum)_

## Prevenção e próximos passos
- <como essa classe de bug é prevenida> · <docs/knowledge atualizados>

<!-- Prosa da página de resumo (`summary-page.mjs`); ver feature.md. `gated wf finish` recusa com
     "Em resumo" vazio ou acima de 600 caracteres, e com "O que mudou", "Pré-mortem" ou o **Sinal:**
     de "Reversão" vazios. -->

## Origem
<!-- Preenchida pelo agente `origin-tracer` via `gated origin write` (nunca à mão);
     fica fora de `## Especificações`/`## Regras`. Formato de cada linha (≤ 200 caracteres no motivo):
     `- **<specs|docs|correção|backfill>:** <classe> · origem: `<slug do item>` · confiança: <alta|média|baixa> · evidência: <sha curto> · motivo: <texto>`
     Classes: lacuna-de-spec, implementação, regressão, externa, desconhecida, não-determinada, não-se-aplica. -->
- _(preenchido pelo origin-tracer)_

## Em resumo
<!-- 2–4 frases, um parágrafo, até 600 caracteres: o que foi feito e por quê, para quem só vai ler
     a decisão e esta seção. Aparece logo abaixo da decisão na página, cujos 2000 caracteres visíveis
     são divididos com a decisão e "O que mudou" — prefira ~300. -->
<…>

## O que mudou
- <mudança visível, em termos de produto>

## Achados e próximos passos
<!-- 4ª seção da página de resumo, até 1000 caracteres visíveis (`ACHADOS_TEXT_MAX`), fora dos 2000
     das outras três. A página abre com uma linha gerada dos fatos (rodadas, confirmados, adiados,
     retries); aqui vão os bullets que a explicam: o que o portão achou e o que falta fazer, com
     ids e paths — nunca dado de cliente. `gated wf finish` recusa a seção vazia. -->
- <achado ou próximo passo>

## Prova visual
<!-- Pesa quando o diff toca frontend/: `![legenda](url)` de asset do Artifact (capturas em
     `e2e/evidencia/<slug>/`, url exata do upload — `/_blob/<id>` ou `https://…`), ou
     "sem prova visual — <motivo>". -->
- <![legenda](https://…) ou sem prova visual — motivo>

## Pré-mortem
- <causa provável → sinal que a denuncia>

## Reversão
- **Sinal:** <métrica, log ou sintoma que manda reverter>
- **Limiar:** <a partir de quanto, por quanto tempo>

## Não testado
- <o que ficou sem teste — motivo>

## Decisões
- <decisão — por quê — consequência>

## Custo em tokens

<!-- gerado por token-ledger.mjs; não edite -->

- **Total:** sem dados — nenhum transcrito do item

