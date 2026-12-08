// The doc language (`locale` in gated.config.json): the table in
// scripts/locale.mjs is the one place a doc string lives, the templates of
// both locales have the same shape, a pt-BR project gets the Portuguese
// templates and reads Portuguese docs, the docs-language check is off there,
// and an unknown locale is an error.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PLUGIN, hook, install, run } from './kit.mjs';
import { LOCALES, TABLE, L } from '../../scripts/locale.mjs';

const SCRIPTS = join(PLUGIN, 'scripts');
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Runs `code` (an ES module body) in a fresh node with GATED_LOCALE = `loc`;
// the locale is the process's, so each case gets its own process.
function inLocale(loc, code) {
  const env = { ...process.env };
  delete env.GATED_DEFAULT_CONFIG;
  if (loc === null) delete env.GATED_LOCALE;
  else env.GATED_LOCALE = loc;
  const cwd = mkdtempSync(join(tmpdir(), 'gp-locale-'));
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd, env, encoding: 'utf8' });
  return { ...r, json: r.status === 0 ? JSON.parse(r.stdout) : null };
}

test('every key of the table has a non-empty text in each locale, and every `…Re` key compiles', () => {
  for (const [key, row] of Object.entries(TABLE)) {
    assert.deepEqual(Object.keys(row).sort(), [...LOCALES].sort(), key);
    for (const loc of LOCALES) {
      assert.equal(typeof row[loc], 'string', `${key} ${loc}`);
      assert.ok(row[loc].length > 0, `${key} ${loc}`);
      if (key.endsWith('Re')) assert.doesNotThrow(() => new RegExp(row[loc], 'u'), `${key} ${loc}`);
    }
  }
  assert.throws(() => L('heading.nope'), /locale: no key 'heading\.nope'/);
  assert.equal(L('heading.specs', 'en'), 'Specifications');
  assert.equal(L('heading.specs', 'pt-BR'), 'Especificações');
});

test('no module but locale.mjs holds a doc heading or label: each reads it through L()', () => {
  const headings = new Set();
  const labels = new Set();
  for (const [key, row] of Object.entries(TABLE))
    for (const loc of LOCALES) {
      if (key.startsWith('heading.')) headings.add(row[loc]);
      if (key.startsWith('label.') && !key.endsWith('Re')) labels.add(row[loc]);
    }
  const alt = (set) => [...set].sort((a, b) => b.length - a.length).map(esc).join('|');
  const heading = new RegExp(`#{2,4}\\s+(?:${alt(headings)})(?!\\p{L})`, 'u');
  const label = new RegExp(`\\*\\*(?:${alt(labels)}):?\\*\\*`, 'u');
  const hits = [];
  // backwards-proof.mjs quotes engine source as its anchors: not a reader.
  for (const f of readdirSync(SCRIPTS).filter((f) => f.endsWith('.mjs') && f !== 'locale.mjs' && f !== 'backwards-proof.mjs'))
    readFileSync(join(SCRIPTS, f), 'utf8')
      .split('\n')
      .forEach((line, i) => {
        if (/^\s*(\/\/|\*)/.test(line)) return;
        if (heading.test(line) || label.test(line)) hits.push(`${f}:${i + 1}: ${line.trim()}`);
      });
  assert.deepEqual(hits, []);
});

test('the templates of each locale are the same files, with the same headings in the same order through the table', () => {
  const files = (loc) => readdirSync(join(PLUGIN, 'templates', loc)).sort();
  assert.deepEqual(files('pt-BR'), files('en'));
  const enToPt = new Map(Object.entries(TABLE).filter(([k]) => k.startsWith('heading.')).map(([, r]) => [r.en, r['pt-BR']]));
  const heads = (loc, f) =>
    readFileSync(join(PLUGIN, 'templates', loc, f), 'utf8')
      .replace(/<!--[\s\S]*?-->/g, '')
      .split('\n')
      .filter((l) => /^#{2,4} /.test(l))
      .map((l) => [l.match(/^#+/)[0], l.replace(/^#+ /, '').trim()]);
  for (const f of files('en').filter((f) => f.endsWith('.md'))) {
    const en = heads('en', f);
    assert.deepEqual(
      heads('pt-BR', f),
      en.map(([h, t]) => [h, enToPt.get(t) ?? `<${t}: not in the table>`]),
      f,
    );
  }
});

test('locale(): GATED_LOCALE wins over the config, an unknown value is an error, no config means en', () => {
  const code = `const { locale } = await import(${JSON.stringify(join(SCRIPTS, 'locale.mjs'))}); console.log(JSON.stringify(locale()));`;
  assert.equal(inLocale('pt-BR', code).json, 'pt-BR');
  assert.equal(inLocale(null, code).json, 'en');
  const bad = inLocale('fr', code);
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /GATED_LOCALE: unknown locale 'fr'/);
});

test('gated config check: "locale" is "en" or "pt-BR", anything else is refused; the project config sets the locale', () => {
  const t = install();
  const write = (cfg) => writeFileSync(join(t.project, 'gated.config.json'), JSON.stringify(cfg));
  write({ locale: 'fr' });
  const bad = run(t, 'gated', ['config', 'check']);
  assert.notEqual(bad.status, 0);
  assert.match(bad.stdout + bad.stderr, /locale: expected "en" or "pt-BR"/);
  write({ locale: 'pt-BR' });
  const ok = run(t, 'gated', ['config', 'check']);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  // The engine reads the project's locale: `wf start` seeds the Portuguese template.
  hook(t, 'session-marker', { hook_event_name: 'SessionStart' });
  const started = run(t, 'gated', ['wf', 'start', 'x', 'fix']);
  assert.equal(started.status, 0, started.stderr);
  const doc = readFileSync(join(t.project, started.json.artifacts.doc), 'utf8');
  assert.match(doc, /^## Especificações$/m);
  assert.match(doc, /^## Causa raiz$/m);
  assert.doesNotMatch(doc, /^## Specifications$/m);
});

test('docs language: with en a Portuguese line in docs/ is flagged; with pt-BR the check is off and FACTS say so', () => {
  const pt = 'Esta linha é uma frase que não está em inglês para os leitores da área.';
  const code = `
    const m = await import(${JSON.stringify(join(SCRIPTS, 'gate-mechanic.mjs'))});
    const added = [{ file: 'docs/x.md', line: 3, text: ${JSON.stringify(pt)} }];
    const g = m.conventionGreps({ root: process.cwd(), files: [], doc: '', tests: [], added, registry: [] });
    console.log(JSON.stringify({ docsLanguage: g.docsLanguage, docsLocale: g.docsLocale ?? null }));`;
  assert.deepEqual(inLocale('en', code).json, { docsLanguage: ['docs/x.md:3'], docsLocale: null });
  const ptRun = inLocale('pt-BR', code);
  assert.deepEqual(ptRun.json, { docsLanguage: [], docsLocale: 'pt-BR' }, ptRun.stderr);
  const facts = `
    const m = await import(${JSON.stringify(join(SCRIPTS, 'gate-mechanic.mjs'))});
    const facts = (greps) => ({ scope: 'specific', round: 1, tier: 'reduced', axes: [], files: [], commands: [], db: { run: false, reason: 'no repository changed' }, weakened: 'clean', mutants: 'clean', specRows: 'clean', lenses: [], greps: { acCoverage: 'skipped', repositories: [], swagger: [], asyncApi: [], pinned: [], sourceText: [], ...greps } });
    const line = (greps) => m.renderFacts(facts(greps)).split('\\n').find((l) => l.startsWith('- Docs language:'));
    console.log(JSON.stringify([line({ docsLanguage: ['docs/x.md:3'] }), line({ docsLanguage: [], docsLocale: 'pt-BR' })]));`;
  const r = inLocale('en', facts);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json[0], '- Docs language: docs/x.md:3');
  assert.equal(r.json[1], '- Docs language: off (locale pt-BR)');
});

test('wf protocol: a pt-BR project gets the glossary of headings and labels after the slices; an en one none', () => {
  const code = `
    const p = await import(${JSON.stringify(join(SCRIPTS, 'protocol-slices.mjs'))});
    console.log(JSON.stringify({ pt: p.docGlossary('pt-BR'), en: p.docGlossary('en') }));`;
  const { json } = inLocale('en', code);
  assert.equal(json.en, null);
  assert.match(json.pt, /^### Doc language: pt-BR$/m);
  assert.match(json.pt, /^\| Specifications \| Especificações \|$/m);
  assert.match(json.pt, /^\| Failure \| Falha \|$/m);
  assert.match(json.pt, /^\| expected \| esperado \|$/m);
  // A heading that reads the same in both (Interface) is left out; no regex source leaks in.
  assert.doesNotMatch(json.pt, /\| Interface \|/);
  assert.doesNotMatch(json.pt, /\\\[/);
});

// A pt-BR fix doc that passes the specs → tests checks (the en one is in plugin-mode.test.mjs).
const DOC_PT = [
  '# Fix: x',
  '',
  '## Especificações',
  '**Critérios de aceite**',
  '- [ ] **AC-1** — faz X · **Sem tabela:** fixture sem exemplos · **Falha:** X não acontece',
  '- [ ] **AC-2** — soma dois números · **Falha:** a soma sai errada',
  '',
  '  | ex | a | b | esperado |',
  '  |---|---|---|---|',
  '  | a | 1 | 2 | 3 |',
  '  | b | 2 | 2 | 4 |',
  '',
  '## Regras',
  '- **R-1** — nada além disso',
  '',
  '## Interface',
  '- _(nenhum)_',
  '',
  '## Perguntas das amostras',
  '- _(nenhuma)_',
  '',
  '## Spec publicada',
  '- https://claude.ai/public/artifacts/fixture-spec',
  '',
].join('\n');

const CHECKLISTS = ['interview-scope', 'interview-edges', 'interview-tenancy'];
function questionerStop(t, checklist, name) {
  const tpath = join(t.project, '.claude', 'state', `${name}.jsonl`);
  const report = `MODEL: m\nCHECKLIST: ${checklist}\nNEW: 0`;
  writeFileSync(
    tpath,
    [
      { type: 'user', message: { role: 'user', content: `Item x\nCHECKLIST: ${checklist}` } },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: report }] } },
    ].map((l) => JSON.stringify(l)).join('\n') + '\n',
  );
  return hook(t, 'interview-record', { hook_event_name: 'SubagentStop', agent_type: 'gated-pipeline:spec-questioner', agent_id: name, agent_transcript_path: tpath, last_assistant_message: report });
}

test('a pt-BR item through cli/gated: the Portuguese spec is approved and its example rows land in spec-rows/', () => {
  const t = install();
  writeFileSync(join(t.project, 'gated.config.json'), JSON.stringify({ locale: 'pt-BR' }));
  hook(t, 'session-marker', { hook_event_name: 'SessionStart' });
  const started = run(t, 'gated', ['wf', 'start', 'x', 'fix']);
  assert.equal(started.status, 0, started.stderr);
  const seeded = readFileSync(join(t.project, started.json.artifacts.doc), 'utf8');
  assert.match(seeded, /^## Especificações$/m);
  CHECKLISTS.forEach((c, i) => questionerStop(t, c, `q${i}`));
  writeFileSync(join(t.project, started.json.artifacts.doc), DOC_PT);
  const q = run(t, 'gated', ['wf', 'spec-question']);
  assert.equal(q.status, 0, q.stderr);
  const answer = hook(t, 'answer-gate', {
    hook_event_name: 'PostToolUse',
    tool_name: 'AskUserQuestion',
    tool_input: { questions: [{ question: q.json.question, options: [{ label: q.json.approve }, { label: q.json.reject }] }] },
    tool_response: { answers: { [q.json.question]: q.json.approve } },
  });
  assert.equal(answer.status, 0, answer.stderr);
  const staged = run(t, 'gated', ['wf', 'stage', 'tests']);
  assert.equal(staged.status, 0, staged.stderr);
  const rows = JSON.parse(readFileSync(join(t.project, 'spec-rows', 'x.json'), 'utf8'));
  assert.deepEqual(rows.acs['AC-2'].columns, ['a', 'b', 'esperado']);
  assert.deepEqual(rows.acs['AC-2'].rows.map((r) => r.ex), ['a', 'b']);
  assert.ok(!rows.acs['AC-1'], 'AC-1 has no table');
});

test('the same pt-BR doc read as en has no spec section: a project must not switch locale without migrating its docs', () => {
  const code = `
    const s = await import(${JSON.stringify(join(SCRIPTS, 'spec-rows.mjs'))});
    console.log(JSON.stringify(s.checkExamples(${JSON.stringify(DOC_PT)}).map((p) => p.problem)));`;
  assert.deepEqual(inLocale('pt-BR', code).json, []);
  assert.ok(inLocale('en', code).json.includes('no-acs'));
});

// defect-origin-trace under pt-BR: the `## Origem` line keeps the source monorepo's words;
// the engine reads them back to its canonical (en) values and writes and shows the doc's.
test('origin: a pt-BR `## Origem` parses to canonical values, and write, format and the page speak pt-BR', () => {
  const code = `
    const o = await import(${JSON.stringify(join(SCRIPTS, 'origin.mjs'))});
    const p = await import(${JSON.stringify(join(SCRIPTS, 'summary-page.mjs'))});
    const doc = '# Fix: x\\n\\n## Origem\\n- **specs:** regressão · origem: \`item-a\` · confiança: média · evidência: 1234567 · motivo: o item a quebrou o critério antigo\\n- **correção:** lacuna-de-spec · origem: \`pré-pipeline\` · confiança: alta · evidência: — · motivo: a spec não tinha o critério de borda\\n\\n## Em resumo\\nx\\n';
    const parsed = o.parseOrigin(doc);
    const fin = o.finalOrigin(parsed.entries);
    const en = '- **docs:** regression · origin: \`item-a\` · confidence: high · evidence: — · reason: an English line is out of format here';
    console.log(JSON.stringify({
      parsed,
      final: fin.final,
      line: o.originLine(fin.divergences[0]),
      written: o.writeOrigin('# y\\n\\n## Em resumo\\nz\\n', o.originLine(parsed.entries[0])),
      english: o.parseOrigin('## Origem\\n' + en + '\\n').invalid.length,
      page: p.originPageLines({ origin: fin }),
    }));`;
  const r = inLocale('pt-BR', code);
  assert.equal(r.status, 0, r.stderr);
  const { parsed, final, line, written, english, page } = r.json;
  assert.deepEqual(parsed.invalid, []);
  assert.deepEqual(parsed.entries.map((e) => [e.source, e.class, e.confidence, e.origins]), [
    ['specs', 'regression', 'medium', ['item-a']],
    ['correction', 'spec-gap', 'high', ['pre-pipeline']],
  ]);
  assert.equal(final.source, 'correction');
  assert.equal(line, '- **specs:** regressão · origem: `item-a` · confiança: média · evidência: 1234567 · motivo: o item a quebrou o critério antigo');
  assert.match(written, /^## Origem\n- \*\*specs:\*\* regressão .*\n\n## Em resumo$/m);
  assert.equal(english, 1);
  assert.deepEqual(page, ['Origem: lacuna-de-spec · pré-pipeline · confiança alta', 'diverge de specs: regressão · item-a']);

  const fmt = spawnSync(process.execPath, [join(SCRIPTS, 'origin.mjs'), 'format'], { env: { ...process.env, GATED_LOCALE: 'pt-BR' }, encoding: 'utf8' });
  assert.equal(fmt.status, 0, fmt.stderr);
  assert.match(fmt.stdout, /^Section: ## Origem$/m);
  assert.match(fmt.stdout, /· origem: `<item slug>` · confiança: <confidence> · evidência: <short sha> · motivo: <text>$/m);
  assert.match(fmt.stdout, /^Classes: `regressão`, `implementação`, `lacuna-de-spec`, `externa`, `desconhecida`, `não-determinada`, `não-se-aplica`$/m);
});

test('origin: pipelineStart and timeZone come from the config; without them no commit is pre-pipeline', () => {
  const root = mkdtempSync(join(tmpdir(), 'gp-origin-'));
  const git = (...a) => spawnSync('git', a, { cwd: root, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_DATE: '2026-09-30T12:00:00Z', GIT_COMMITTER_DATE: '2026-09-30T12:00:00Z' } });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'T');
  git('config', 'user.email', 't@example.test');
  writeFileSync(join(root, 'a.txt'), 'a\n');
  git('add', '.');
  git('commit', '-qm', 'old');
  const sha = git('rev-parse', 'HEAD').stdout.trim();
  const resolve = () => {
    const env = { ...process.env };
    delete env.GATED_DEFAULT_CONFIG;
    delete env.GATED_LOCALE;
    return spawnSync(process.execPath, [join(SCRIPTS, 'origin.mjs'), 'resolve', sha], { cwd: root, env, encoding: 'utf8' }).stdout.trim();
  };
  assert.equal(resolve(), 'null');
  writeFileSync(join(root, 'gated.config.json'), JSON.stringify({ origin: { pipelineStart: '2026-10-01', timeZone: 'America/Sao_Paulo' } }));
  assert.equal(resolve(), 'pre-pipeline');
  writeFileSync(join(root, 'gated.config.json'), JSON.stringify({ origin: { pipelineStart: '2026-09-30' } }));
  assert.equal(resolve(), 'null');
});

// The `.okf-pii-allow.json` entries keep the key of the doc language (v0.3.1 docs: `motivo`).
test('okf: the pii allow-list reads `reason` under en and `motivo` under pt-BR', () => {
  const code = (key) => `
    import { mkdtempSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    import { tmpdir } from 'node:os';
    const { readAllowList } = await import(${JSON.stringify(join(SCRIPTS, 'okf-check.mjs'))});
    const dir = mkdtempSync(join(tmpdir(), 'gp-allow-'));
    writeFileSync(join(dir, '.okf-pii-allow.json'), JSON.stringify([{ file: 'a.md', ${key}: 'the spec quotes the detector examples', max: 2 }]));
    console.log(JSON.stringify(readAllowList(dir, 't')));`;
  const enOk = inLocale('en', code('reason'));
  assert.equal(enOk.status, 0, enOk.stderr);
  assert.equal(enOk.json.entries[0].reason, 'the spec quotes the detector examples');
  assert.equal(inLocale('en', code('motivo')).json.entries, null);
  const ptOk = inLocale('pt-BR', code('motivo'));
  assert.equal(ptOk.json.entries[0].reason, 'the spec quotes the detector examples');
  assert.equal(inLocale('pt-BR', code('reason')).json.entries, null);
});

test('okf: okfTechDomains in gated.config.json adds chat-id domains the privacy check exempts', () => {
  const root = mkdtempSync(join(tmpdir(), 'gp-tech-'));
  const env = { ...process.env, CLAUDE_PROJECT_DIR: root };
  delete env.GATED_DEFAULT_CONFIG;
  const check = () => {
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `
      const { piiMatches } = await import(${JSON.stringify(join(SCRIPTS, 'okf-check.mjs'))});
      console.log(JSON.stringify(piiMatches('jid 5511987650000@s.whatsapp.net and 120363@g.us').map((m) => m.kind)));`], { cwd: root, env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  assert.ok(check().includes('email'), 'without the key an s.whatsapp.net address is an e-mail');
  writeFileSync(join(root, 'gated.config.json'), JSON.stringify({ okfTechDomains: ['s.whatsapp.net'] }));
  assert.ok(!check().includes('email'), 'with the key it is a technical id');
  writeFileSync(join(root, 'gated.config.json'), JSON.stringify({ okfTechDomains: ['Not A Domain'] }));
  const bad = spawnSync(join(PLUGIN, 'cli', 'gated'), ['config', 'check'], { cwd: root, env, encoding: 'utf8' });
  assert.notEqual(bad.status, 0);
  assert.match(bad.stdout + bad.stderr, /okfTechDomains: expected a list of lower-case domains/);
});

test('okf-migrate: a generated index.md speaks the doc language (title, description, heading)', () => {
  for (const [loc, title, description] of [
    ['en', 'Index of /features/', 'Generated index: one file of /features/ per line.'],
    ['pt-BR', 'Índice de /features/', 'Índice gerado: um arquivo de /features/ por linha.'],
  ]) {
    const root = mkdtempSync(join(tmpdir(), 'gp-okf-index-'));
    mkdirSync(join(root, 'features'));
    writeFileSync(join(root, 'features', 'a.md'), '# A\n\nText.\n');
    const env = { ...process.env, GATED_LOCALE: loc };
    const r = spawnSync(process.execPath, [join(SCRIPTS, 'okf-migrate.mjs'), '--root', root], { cwd: root, env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const index = readFileSync(join(root, 'features', 'index.md'), 'utf8');
    assert.match(index, new RegExp(`^title: "${title}"$`, 'm'), `${loc}: ${index}`);
    assert.match(index, new RegExp(`^description: "${description.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"$`, 'm'), loc);
    assert.match(index, new RegExp(`^# ${title}$`, 'm'), loc);
  }
});
