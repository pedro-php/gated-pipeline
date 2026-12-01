---
type: Template
title: "Template do doc de feature"
description: "Modelo de que wf.mjs start semeia o doc de uma /feature: especificações com tabelas de exemplos, regras, interface, plano, validação e a prosa da página de resumo."
timestamp: 2026-11-12T17:12:19Z
---
<!-- Template para docs de /feature. Preenchido progressivamente ao longo dos estágios do pipeline.
     Mantenha legível por humanos E por IA: prosa concisa + um diagrama Mermaid. -->
<!-- Regras OKF deste doc (docs/knowledge/okf.md):
     - o frontmatter (type, title, description, timestamp) é gerado por `wf.mjs start` — não o copie do template;
     - `description`: troque o texto provisório por uma frase em pt-BR sobre o que o item entrega, até o estágio docs;
     - links internos raiz-absolutos (`/knowledge/…`), nunca relativos — o `spec-question` confere;
     - depois da última edição em docs/ e antes do `finish`: `node scripts/okf-migrate.mjs --stamp` e commit. -->

# Feature: <name>

- **Slug:** <slug>
- **Date:** <YYYY-MM-DD>
- **Status:** specs | tests | implementation | validation | docs | done

## Especificações
**Objetivo / valor para o usuário:** <o que e por quê>

**Critérios de aceitação** _(numerados para rastreabilidade — todo AC deve ser fixado por um teste que nomeie seu ID)_
<!-- Tabela de exemplos: todo AC traz, logo abaixo, uma tabela cuja primeira coluna é `ex` (uma
     letra por linha, nunca número), as colunas de entrada e ao menos uma coluna `esperado`
     (ou `esperado: <o quê>`, uma por resultado). As linhas aprovadas viram os testes
     (`spec-rows/<slug>.json`). Cubra caso normal, entrada inválida, sem permissão ou outra conta,
     e vazio. AC que não cabe em tabela leva `**Sem tabela:** <motivo>` na própria linha.
     Só dado sintético nas células — nunca dado de cliente; não repita ids de AC nas células.
     `wf.mjs stage tests` recusa AC sem tabela e sem marcador. -->
- [ ] **AC-1** — <condição única e verificável> · **Falha:** <o que quebra se faltar> · **Log:** <ponto de log de decisão, opcional>

  | ex | <entrada> | <quem / estado> | esperado |
  |---|---|---|---|
  | a | <caso normal> | <…> | <resultado> |
  | b | <entrada inválida> | <…> | <recusa> |
  | c | <…> | <sem permissão ou outra conta> | <recusa> |
  | d | <vazio> | <…> | <resultado> |

- [ ] **AC-2** — <condição única e verificável> · **Falha:** <o que quebra se faltar> · **Sem tabela:** <por que não cabe numa tabela>

**Escopo:** dentro — <…> · fora — <…>

**Premissas e questões em aberto** _(todo item destina cada premissa; a lista vai até a próxima linha que começa com `**`)_
<!-- Um bullet por premissa, na coluna 0, com destino obrigatório:
       - <premissa> — perguntado Q-<n>[, Q-<m>…] → <resposta>
       - <premissa> — resolvido por <fonte>[ · <fonte>…] → <conclusão>
         (fonte: link raiz-absoluto `[x](/caminho.md)` para um doc sob `docs/`, ou `caminho[:N[-M]]` em código)
       - _(nenhuma)_ — registro vazio, sozinho na lista.
     Cada pergunta feita ao usuário (`Q-n`) tem de ser citada aqui. Não há destino "assumido": o `spec-question` recusa. -->
- <premissa> — perguntado Q-<n> → <resposta>

**Contradições / desvios verificados:** <docs/contratos/specs anteriores revisados; conflitos encontrados e resolvidos>

## Regras
<!-- Opcional. Invariantes que valem para toda entrada, uma por bullet: `- **R-n** — <fórmula>`
     (ex.: `- **R-1** — ∀ pedido p: total(p) ≥ 0`). Cada `R-n` é tratado como um AC: precisa de um
     teste que o nomeie (propriedade, escrita à mão) e não leva tabela. -->
- _(nenhuma)_

## Interface
<!-- Todo nome que os testes vão tocar: rotas + DTOs, assinaturas de repository, payloads de socket,
     rótulos e papéis de UI. Um por linha. `novo` não pode existir ainda; `existente` tem de existir
     em server/src, socket/src, frontend/src, shared ou .claude. `interface-check.mjs` confere em
     `wf.mjs stage tests` (escape `--no-interface "<motivo>"`). -->
- novo: `<nome>`
- existente: `<nome>`

## Substitui
<!-- Os testes existentes cujo comportamento esta spec muda, um bullet por teste
       - `<caminho>` › `<título>` — substituído por AC-n
     ou, para um arquivo inteiro,
       - `<caminho>` — arquivo inteiro, substituído por AC-n
     Nenhum → `- _(nenhum)_`, sozinho.
     O AC-n tem de existir nas Especificações deste doc. Teste de tenancy/permissão substituído
     aparece para o usuário antes da aprovação. `wf.mjs stage tests` recusa este placeholder, a seção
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
     Nenhum → `- _(nenhum)_`. O `wf.mjs stage docs` acrescenta os que o portão já sabe redundantes.
     O `finish` confere só o formato (não se o teste existe) e recusa a linha-modelo acima. -->
- _(nenhum)_

## Perguntas das amostras
<!-- As 3 amostras `spec-questioner` (bordas; testabilidade e Interface; tenancy/perms/LGPD). O
     escritor responde o que docs/código resolvem, descarta alarme falso e leva o resto ao usuário:
     `specs` é o último ponto de contato antes do merge. `wf.mjs stage tests` recusa esta seção só com o placeholder. -->
- <pergunta — amostra — respondida (onde) · descartada (por quê) · perguntada ao usuário → resposta>

## Design
```mermaid
%% Replace with the flow/components this feature adds or changes.
sequenceDiagram
  participant FE as Frontend
  participant API as Backend
  FE->>API: ...
  API-->>FE: ...
```
Pacotes afetados: <server | socket | frontend> · Contratos afetados: <rest-api | socket-events>

**Camadas (server):** controller → service → **repository** — acesso a tabelas (Prisma/SQL) SÓ via
`*.repository.ts`; services só regra de negócio. Liste os repositories novos/alterados aqui.

## Testes
- <path — fixa **AC-n**, **AC-m**>

## Implementação
- <decisões-chave, arquivos notáveis, trade-offs>

## Validação
- Escopo: <all | specific> · **Nível do gate: <full | reduced>** — <saída de `wf.mjs tier`: eixos de risco que o diff toca, ou nenhum>
- Resultado: <PASS/FAIL>
- lint <…> · build <…> · unit <…> · e2e <…>

### Rodadas do portão
_(uma linha por achado, com o prefixo de severidade no achado — `[blocker]`, `[major]` ou `[minor]`:
a página de resumo recusa mergear com `[blocker]` adiado ou aberto; categorias A–G em
`node .claude/hooks/wf.mjs protocol validation-fix`)_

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
     (`AC-n` = o critério, `x` = o `ex` da linha). Rode `node .claude/hooks/spec-rows.mjs gen` em
     seguida: a linha sai dos testes e vira condição na página de resumo. O motivo cita ids e
     caminhos — nunca trecho de teste, de log ou dado de cliente. -->
- _(nenhuma)_

## Testes enfraquecidos
<!-- Obrigatória quando um teste travado foi alterado pelo dono do teste ou o portão apontou
     enfraquecimento: `wf.mjs finish` recusa a seção vazia nesse caso. Resuma o que mudou em cada
     arquivo e por quê (até 500 caracteres visíveis na página). Ids e caminhos — nunca trecho de
     teste, de log ou dado de cliente. Sem enfraquecimento: `_(nenhum)_`. -->
- _(nenhum)_

## Avisos do teto
<!-- Obrigatória quando o portão chegou ao teto de rodadas sem PASS: `wf.mjs finish` recusa a
     seção vazia nesse caso. Diga o que ficou aberto e o risco de mergear assim (até 500 caracteres
     visíveis na página). Ids e caminhos — nunca trecho de teste, de log ou dado de cliente.
     Teto não atingido: `_(nenhum)_`. -->
- _(nenhum)_

## Resultado e próximos passos
- <o que foi entregue> · <cards de docs/knowledge atualizados>
- **Cobertura e2e:** <spec criado em e2e/tests/… | NÃO ganhou — motivo>
- **Trabalho adiado** (inclua aqui todo `minor` de juiz único que ficou sem correção, com o motivo): <…>

<!-- As sete seções abaixo são a prosa do resumo. A página (`node .claude/hooks/summary-page.mjs`)
     pinta "Em resumo" e "O que mudou" sob a decisão, as três em até 2000 caracteres visíveis, e
     "Achados e próximos passos" em até 1000 à parte; "Avisos do teto" e "Testes enfraquecidos"
     (acima) entram depois, até 500 cada, só quando se aplicam — o gerador corta com `…`; as demais
     pesam na decisão e no `finish`. `wf.mjs finish` recusa com "Em resumo" vazio ou acima de
     600 caracteres, e com "O que mudou", "Pré-mortem" ou o **Sinal:** de "Reversão" vazios. Nas
     outras, `_(nenhum)_` é resposta; `<…>` não é. -->

## Em resumo
<!-- 2–4 frases, um parágrafo, até 600 caracteres: o que foi feito e por quê, para quem só vai ler
     a decisão e esta seção. Aparece logo abaixo da decisão na página, cujos 2000 caracteres visíveis
     são divididos com a decisão e "O que mudou" — prefira ~300. -->
<…>

## O que mudou
<!-- 3–6 bullets em termos de produto, agrupados por mudança visível — não por arquivo. -->
- <mudança visível, em termos de produto>

## Achados e próximos passos
<!-- 4ª seção da página de resumo, até 1000 caracteres visíveis (`ACHADOS_TEXT_MAX`), fora dos 2000
     das outras três. A página abre com uma linha gerada dos fatos (rodadas, confirmados, adiados,
     retries); aqui vão os bullets que a explicam: o que o portão achou e o que falta fazer, com
     ids e paths — nunca dado de cliente. `wf.mjs finish` recusa a seção vazia. -->
- <achado ou próximo passo>

## Prova visual
<!-- Pesa quando o diff toca frontend/. Os specs e2e do item salvam `page.screenshot()` em
     `e2e/evidencia/<slug>/`; suba cada imagem como asset do Artifact e cole `![legenda](url)` com
     a url EXATA do upload (`/_blob/<id>` relativo é aceito, assim como `https://…`).
     Sem imagem: um bullet "sem prova visual — <motivo>". -->
- <![legenda](https://…) ou sem prova visual — motivo>

## Pré-mortem
<!-- "Se isto causar um incidente semana que vem, a causa mais provável é…" — até 3 bullets. -->
- <causa provável → sinal que a denuncia>

## Reversão
- **Sinal:** <métrica, log ou sintoma que manda reverter>
- **Limiar:** <a partir de quanto, por quanto tempo>

## Não testado
<!-- Ambientes, fluxos e dependências reais que nada exercitou, cada um com o motivo. -->
- <o que ficou sem teste — motivo>

## Decisões
<!-- ADR curto: `decisão — por quê — consequência`. -->
- <decisão — por quê — consequência>

## Custo em tokens

<!-- gerado por token-ledger.mjs; não edite -->

- **Total:** sem dados — nenhum transcrito do item

## Spec publicada
<!-- Sempre: `wf.mjs spec-question` e `wf.mjs stage tests` recusam sem um link claude.ai aqui.
     Página publicada com a ferramenta Artifact a partir de docs/templates/artifact-pagina.html
     (contrato em `node .claude/hooks/wf.mjs protocol pages`). Republique no MESMO
     link a cada revisão da spec; o usuário aprova respondendo no chat à pergunta de
     `wf.mjs spec-question`, e depois disso `## Especificações` e `## Regras` não mudam. -->
- _(publique a página e cole o link aqui)_

## Resumo publicado
<!-- Estágio docs: `wf.mjs finish` recusa sem um link claude.ai aqui. Mesma casca, contrato do
     resumo. Fatos de `node .claude/hooks/summary-facts.mjs` — nada de memória. -->
- _(publique a página e cole o link aqui)_
