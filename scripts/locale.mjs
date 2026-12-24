// The language of a project's item docs: `"locale"` in gated.config.json,
// `"en"` (default) or `"pt-BR"`.
//
// Only the text that faces the docs is localized: item doc headings, the
// labels and placeholders the engine reads or writes inside a doc, the
// spec-row column words, the summary page's labels and the templates
// (templates/<locale>/). Engine messages, agent prompts and the protocol stay
// English. This table is the one place a doc string lives: every module reads
// it through `L(key)`, and test/plugin/locale.test.mjs refuses a heading
// literal anywhere else in scripts/.
//
// The locale is the process's: GATED_LOCALE (tests, one-off runs) wins, else
// the project's config, else "en". An unknown value is an error, never a
// silent fallback: a pt-BR repo read as English would find every section
// missing.
import { engineProject } from "./plugin-root.mjs";
import { loadConfig } from "./config.mjs";

export const LOCALES = Object.freeze(["en", "pt-BR"]);
export const DEFAULT_LOCALE = "en";

// key → { en, "pt-BR" }. Headings are the bare title (no `## `).
export const TABLE = Object.freeze({
  // ------------------------------------------------------- item doc headings
  "heading.problem": { en: "Problem", "pt-BR": "Problema" },
  "heading.specs": { en: "Specifications", "pt-BR": "Especificações" },
  "heading.rules": { en: "Rules", "pt-BR": "Regras" },
  "heading.interface": { en: "Interface", "pt-BR": "Interface" },
  "heading.screens": { en: "Screens", "pt-BR": "Telas" },
  "heading.replaces": { en: "Replaces", "pt-BR": "Substitui" },
  "heading.newTestFiles": { en: "New test files", "pt-BR": "Arquivos de teste novos" },
  "heading.retireCandidates": { en: "Retirement candidates", "pt-BR": "Candidatos a aposentar" },
  "heading.sampleQuestions": { en: "Sample questions", "pt-BR": "Perguntas das amostras" },
  "heading.rootCause": { en: "Root cause", "pt-BR": "Causa raiz" },
  "heading.repro": { en: "Reproduction / regression test", "pt-BR": "Reprodução / teste de regressão" },
  "heading.validation": { en: "Validation", "pt-BR": "Validação" },
  "heading.gateRounds": { en: "Gate rounds", "pt-BR": "Rodadas do portão" },
  "heading.testsChanged": { en: "Tests changed between rounds", "pt-BR": "Testes alterados entre rodadas" },
  "heading.equivMutants": { en: "Equivalent mutants", "pt-BR": "Mutantes equivalentes" },
  "heading.unprovenRisks": { en: "Unproven risks", "pt-BR": "Riscos não provados" },
  "heading.contestedRows": { en: "Contested rows", "pt-BR": "Linhas contestadas" },
  "heading.weakenedTests": { en: "Weakened tests", "pt-BR": "Testes enfraquecidos" },
  "heading.capWarnings": { en: "Cap warnings", "pt-BR": "Avisos do teto" },
  "heading.prevention": { en: "Prevention and next steps", "pt-BR": "Prevenção e próximos passos" },
  "heading.outcome": { en: "Outcome and next steps", "pt-BR": "Resultado e próximos passos" },
  "heading.impact": { en: "Impact", "pt-BR": "Impacto" },
  "heading.deferred": { en: "Deferred", "pt-BR": "Adiado" },
  "heading.origin": { en: "Origin", "pt-BR": "Origem" },
  "heading.inShort": { en: "In short", "pt-BR": "Em resumo" },
  "heading.whatChanged": { en: "What changed", "pt-BR": "O que mudou" },
  "heading.findings": { en: "Findings and next steps", "pt-BR": "Achados e próximos passos" },
  "heading.visualProof": { en: "Visual proof", "pt-BR": "Prova visual" },
  "heading.preMortem": { en: "Pre-mortem", "pt-BR": "Pré-mortem" },
  "heading.rollback": { en: "Rollback", "pt-BR": "Reversão" },
  "heading.notTested": { en: "Not tested", "pt-BR": "Não testado" },
  "heading.decisions": { en: "Decisions", "pt-BR": "Decisões" },
  "heading.tokenCost": { en: "Token cost", "pt-BR": "Custo em tokens" },
  "heading.publishedSpec": { en: "Published spec", "pt-BR": "Spec publicada" },
  "heading.publishedSummary": { en: "Published summary", "pt-BR": "Resumo publicado" },
  "heading.retireScope": { en: "Retirement scope", "pt-BR": "Escopo da aposentadoria" },
  "heading.publishedScope": { en: "Published scope", "pt-BR": "Escopo publicado" },
  "heading.publishedPlan": { en: "Published plan", "pt-BR": "Plano publicado" },
  // Template headings the engine does not read; here for the glossary and the
  // templates' shape (test/plugin/locale.test.mjs).
  "heading.design": { en: "Design", "pt-BR": "Design" },
  "heading.tests": { en: "Tests", "pt-BR": "Testes" },
  "heading.implementation": { en: "Implementation", "pt-BR": "Implementação" },
  "heading.fix": { en: "Fix", "pt-BR": "Fix" },
  "heading.whatBroke": { en: "What broke", "pt-BR": "O que quebrou" },
  "heading.test": { en: "Test", "pt-BR": "Teste" },

  // ---------------------------------------------- bold labels inside a section
  // A key ending in `Re` is a RegExp source (it matches the label's spellings).
  "label.signal": { en: "Signal", "pt-BR": "Sinal" },
  "label.threshold": { en: "Threshold", "pt-BR": "Limiar" },
  "label.noTable": { en: "No table", "pt-BR": "Sem tabela" },
  "label.goal": { en: "Goal", "pt-BR": "Objetivo" },
  "label.premises": { en: "Premises", "pt-BR": "Premissas" },
  "label.premisesOpen": { en: "Premises and open questions", "pt-BR": "Premissas e questões em aberto" },
  "label.premisesOpenRe": { en: "Premises and open questions", "pt-BR": "Premissas e quest[õo]es em aberto" },
  "label.failure": { en: "Failure", "pt-BR": "Falha" },
  "label.result": { en: "Result", "pt-BR": "Resultado" },
  "label.scope": { en: "Scope", "pt-BR": "Escopo" },
  "label.gateTierRe": { en: "Gate tier", "pt-BR": "N[íi]vel do gate" },
  "label.e2eCoverage": { en: "E2E coverage", "pt-BR": "Cobertura e2e" },
  "label.deferredWork": { en: "Deferred work", "pt-BR": "Trabalho adiado" },
  "label.goalValueRe": { en: "Goal \\/ user value", "pt-BR": "Objetivo \\/ valor para o usu[áa]rio" },
  "label.contradictionsRe": {
    en: "Contradictions \\/ drift checked",
    "pt-BR": "Contradi[çc][õo]es \\/ desvios verificados",
  },
  "label.observed": { en: "Observed", "pt-BR": "Observado" },
  "label.target": { en: "Target", "pt-BR": "Alvo" },
  "label.hotfixKind": { en: "Kind", "pt-BR": "Tipo" },
  // A fix's kind (bug | refactor) and an item's date: English labels in both templates.
  "label.fixKind": { en: "Kind", "pt-BR": "Kind" },
  "label.date": { en: "Date", "pt-BR": "Date" },

  // ------------------------------------------------------ spec-row column words
  "column.expected": { en: "expected", "pt-BR": "esperado" },
  "column.round": { en: "round", "pt-BR": "rodada" },

  // ------------------------------------------------- placeholders in a section
  "placeholder.none": { en: "none", "pt-BR": "nenhum" },
  "placeholder.noEntries": { en: "no entries", "pt-BR": "nenhuma" },
  "placeholder.noneInRun": { en: "none in this run", "pt-BR": "nenhuma neste run" },
  "placeholder.premiseAsked": {
    en: "- <premise> — asked Q-<n> → <answer>",
    "pt-BR": "- <premissa> — perguntado Q-<n> → <resposta>",
  },
  "placeholder.replaces": {
    en: "- <path> › <title> — replaced by <AC-n>",
    "pt-BR": "- <caminho> › <título> — substituído por <AC-n>",
  },

  // --------------------------------------------- words inside a section's rows
  "premise.asked": { en: "asked", "pt-BR": "perguntado" },
  "premise.resolvedBy": { en: "resolved by", "pt-BR": "resolvido por" },
  "premise.assumed": { en: "assumed", "pt-BR": "assumid" },
  "iface.new": { en: "new", "pt-BR": "novo" },
  "iface.existing": { en: "existing", "pt-BR": "existente" },
  "replaces.by": { en: "replaced by", "pt-BR": "substituído por" },
  "replaces.wholeFile": { en: "whole file", "pt-BR": "arquivo inteiro" },
  "rounds.confirmedRe": { en: "confirmed", "pt-BR": "confirm(?:ed|ad(?:os|as|o|a))" },
  "rounds.negationRe": { en: "not|un", "pt-BR": "não|nao|not|un" },
  "rounds.mechanic": { en: "mechanic", "pt-BR": "mecânico" },
  "rounds.mechanicAscii": { en: "mechanic", "pt-BR": "mecanico" },
  "rounds.notReproducedRe": { en: "not reproduced", "pt-BR": "n[ãa]o reproduz" },
  "rounds.refutedRe": { en: "refuted", "pt-BR": "refutad" },
  "rounds.openRe": { en: "deferred|open", "pt-BR": "adiad|aberto" },
  "e2e.noRe": { en: "NO", "pt-BR": "N[ÃA]O" },
  "marker.gateProof": { en: "**Proof:** gate (whole suite)", "pt-BR": "**Prova:** portão (suíte inteira)" },

  // ------------------------------------------- a `## Origin` line (origin.mjs)
  // `- **<source>:** <class> · origin: `<slug>` · confidence: <c> · evidence: <e> · reason: <text>`
  "origin.source.correction": { en: "correction", "pt-BR": "correção" },
  "origin.class.regression": { en: "regression", "pt-BR": "regressão" },
  "origin.class.implementation": { en: "implementation", "pt-BR": "implementação" },
  "origin.class.specGap": { en: "spec-gap", "pt-BR": "lacuna-de-spec" },
  "origin.class.external": { en: "external", "pt-BR": "externa" },
  "origin.class.unknown": { en: "unknown", "pt-BR": "desconhecida" },
  "origin.class.undetermined": { en: "undetermined", "pt-BR": "não-determinada" },
  "origin.class.notApplicable": { en: "not-applicable", "pt-BR": "não-se-aplica" },
  "origin.confidence.high": { en: "high", "pt-BR": "alta" },
  "origin.confidence.medium": { en: "medium", "pt-BR": "média" },
  "origin.confidence.low": { en: "low", "pt-BR": "baixa" },
  "origin.field.origin": { en: "origin", "pt-BR": "origem" },
  "origin.field.confidence": { en: "confidence", "pt-BR": "confiança" },
  "origin.field.evidence": { en: "evidence", "pt-BR": "evidência" },
  "origin.field.reason": { en: "reason", "pt-BR": "motivo" },
  "origin.prePipeline": { en: "pre-pipeline", "pt-BR": "pré-pipeline" },
  "origin.nd.cap": { en: "cap of 40 calls reached", "pt-BR": "teto de 40 chamadas atingido" },
  "origin.nd.time": { en: "tracer gave no answer within the time limit", "pt-BR": "tracer sem resposta no tempo limite" },
  "origin.nd.format": { en: "tracer failed: output out of format", "pt-BR": "tracer falhou: saída fora do formato" },
  "origin.diverges": { en: "diverges from", "pt-BR": "diverge de" },

  // ---------------------------------------------------------- the summary page
  "page.none": { en: "none", "pt-BR": "nenhum" },
  "page.decision": { en: "Decision", "pt-BR": "Decisão" },
  "page.missing": { en: "missing", "pt-BR": "faltando" },
  "page.summaryTitle": { en: "Summary", "pt-BR": "Resumo" },
  "page.tokenColumns": {
    en: "stage|input|write 5m|write 1h|cache read|output|US$",
    "pt-BR": "estágio|entrada|escrita 5m|escrita 1h|leitura cache|saída|US$",
  },

  // ------------------------------------- the token cost section and its card
  "ledger.mainRole": { en: "main", "pt-BR": "principal" },
  "ledger.stageUnknown": { en: "stage ?", "pt-BR": "estágio ?" },
  "ledger.preStart": { en: "pre-start", "pt-BR": "pré-início" },
  "ledger.comment": {
    en: "generated by token-ledger.mjs; do not edit",
    "pt-BR": "gerado por token-ledger.mjs; não edite",
  },
  "ledger.noData": { en: "no data", "pt-BR": "sem dados" },
  "ledger.stageColumns": {
    en: "stage|input|write 5m|write 1h|cache read|output|US$",
    "pt-BR": "estágio|entrada|escrita 5m|escrita 1h|leitura cache|saída|US$",
  },
  "ledger.roleColumns": { en: "stage|role|calls|tokens|US$", "pt-BR": "estágio|papel|chamadas|tokens|US$" },
  "ledger.unpriced": { en: "unpriced", "pt-BR": "sem preço" },
  "ledger.cut": { en: "cut", "pt-BR": "corte" },
  "ledger.page": { en: "page", "pt-BR": "página" },
  "ledger.partial": { en: "partial", "pt-BR": "parcial" },
  "ledger.cardOutside": { en: "Outside items", "pt-BR": "Fora de item" },
  "ledger.cardOutsideColumns": {
    en: "day|input|write 5m|write 1h|cache read|output|US$",
    "pt-BR": "dia|entrada|escrita 5m|escrita 1h|leitura cache|saída|US$",
  },
  "ledger.cardTitle": { en: "Token cost by item, lane and day", "pt-BR": "Custo em tokens por item, faixa e dia" },
  "ledger.cardDescription": {
    en: "Token and US$ cost of each pipeline item, by lane, and the spend outside items by day; generated by token-ledger.mjs, do not edit.",
    "pt-BR":
      "Custo em tokens e US$ de cada item do pipeline, por faixa e o gasto fora de item por dia; gerado por token-ledger.mjs, não edite.",
  },
  "ledger.cardIntro": {
    en: "Generated by <cli>; do not edit. Source: the cost section of each item doc and the transcripts.",
    "pt-BR": "Gerado por <cli>; não edite. Fonte: a seção de custo de cada doc de item e os transcritos.",
  },
  "ledger.cardByItem": { en: "By item", "pt-BR": "Por item" },
  "ledger.cardItemColumns": { en: "date|slug|lane|tokens|US$", "pt-BR": "data|slug|faixa|tokens|US$" },
  "ledger.cardByLane": { en: "By lane", "pt-BR": "Por faixa" },
  "ledger.cardLaneColumns": {
    en: "lane|items with data|avg US$|median",
    "pt-BR": "faixa|itens com dados|US$ médio|mediana",
  },
  "ledger.cardLaneStageColumns": { en: "lane|stage|avg US$", "pt-BR": "faixa|estágio|US$ médio" },
  "ledger.transcriptsBefore": { en: "transcripts before", "pt-BR": "transcritos anteriores a" },
  "ledger.noTranscript": { en: "no transcript of the item", "pt-BR": "nenhum transcrito do item" },
  "ledger.cardFile": { en: "token-cost.md", "pt-BR": "custo-tokens.md" },

  // ------------------------------------------------------------ the OKF tree
  "okf.logTitle": { en: "Change history", "pt-BR": "Histórico de mudanças" },
  "okf.logDescription": {
    en: "The 200 most recent items (features, fixes, hotfixes), newest first.",
    "pt-BR": "Os 200 itens mais recentes (features, fixes, hotfixes), do mais novo para o mais antigo.",
  },
  "okf.packagesLabel": { en: "Affected packages", "pt-BR": "Pacotes afetados" },
  // The text key of a `.okf-pii-allow.json` entry: { file, <key>, max? }.
  "okf.allowReason": { en: "reason", "pt-BR": "motivo" },
  "okf.noItems": { en: "no items", "pt-BR": "nenhum item" },
  // A generated index.md: its title is "<indexOf> <where>"; {where} is the folder.
  "okf.indexOf": { en: "Index of", "pt-BR": "Índice de" },
  "okf.indexDescription": {
    en: "Generated index: one file of {where} per line.",
    "pt-BR": "Índice gerado: um arquivo de {where} por linha.",
  },
  "okf.syntheticEmail": { en: "contact@example.com", "pt-BR": "contato@exemplo.com" },
});

const valid = (loc) => LOCALES.includes(loc);

let current = null;

// The locale of this process (see the head of the file).
export function locale() {
  if (current) return current;
  const env = process.env.GATED_LOCALE;
  if (env !== undefined && env !== "") {
    if (!valid(env)) throw new Error(`GATED_LOCALE: unknown locale '${env}' (expected ${LOCALES.join(" | ")})`);
    return (current = env);
  }
  let cfg;
  try {
    cfg = loadConfig(engineProject());
  } catch (e) {
    // A bad locale is this module's to refuse. Any other config problem fails
    // loud where the config is read for its own sake; here it must not take
    // down every module that imports the table.
    if (/\blocale:/.test(e.message)) throw e;
    return (current = DEFAULT_LOCALE);
  }
  return (current = cfg.locale ?? DEFAULT_LOCALE);
}

// The text of `key` in the current locale (or in `loc`).
export function L(key, loc = locale()) {
  const row = TABLE[key];
  if (!row) throw new Error(`locale: no key '${key}'`);
  return row[loc];
}

// `text` escaped for a RegExp source.
export const reEsc = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// A source that matches the title of heading `key` (escaped).
export const headingSrc = (key, loc) => reEsc(L(key, loc));
