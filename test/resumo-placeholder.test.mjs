// Fix: resumo-placeholder-residual — a template placeholder line left next to
// real prose in `## Em resumo` must not survive into the summary.
// Run: node --test .claude/hooks/resumo-placeholder.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { summaryText, missingProse, SUMMARY_TOO_LONG } from './state.mjs';
import { HOOK_MODULES } from './test-kit.mjs';

const HOOKS = dirname(fileURLToPath(import.meta.url));
const REPO = join(HOOKS, '..', '..');
const ENV = { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1' };

// `resumo` is the raw body of `## Em resumo`.
function doc(resumo) {
  return [
    '# Fix: item x',
    '',
    '## Em resumo',
    resumo,
    '',
    '## O que mudou',
    '- algo',
    '',
    '## Pré-mortem',
    '- a → b',
    '',
    '## Reversão',
    '- **Sinal:** 5xx',
    '',
    // gate-convergencia-v2 AC-15: finish also asks for this section.
    '## Achados e próximos passos',
    '- algo a seguir',
    '',
    '## Resumo publicado',
    '- https://claude.ai/artifact/Fx7exampleLinkFixture0',
    '',
  ].join('\n');
}

function sh(cwd, cmd, args) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}

// A throwaway repo with an active item whose doc is `text`.
function item(text) {
  const root = mkdtempSync(join(tmpdir(), 'wt-placeholder-'));
  mkdirSync(join(root, '.claude', 'hooks'), { recursive: true });
  // gate-convergencia-v2: summary-facts may import its gate siblings now.
  for (const f of HOOK_MODULES) {
    copyFileSync(join(HOOKS, f), join(root, '.claude', 'hooks', f));
  }
  mkdirSync(join(root, 'docs', 'templates'), { recursive: true });
  copyFileSync(join(REPO, 'docs', 'templates', 'artifact-pagina.html'), join(root, 'docs', 'templates', 'artifact-pagina.html'));
  sh(root, 'git', ['init', '-q', '-b', 'development']);
  sh(root, 'git', ['config', 'user.email', 't@t']);
  sh(root, 'git', ['config', 'user.name', 't']);
  writeFileSync(join(root, 'README.md'), 'base\n');
  sh(root, 'git', ['add', '-A']);
  sh(root, 'git', ['commit', '-qm', 'base']);
  sh(root, 'git', ['checkout', '-qb', 'work']);
  const r = spawnSync('node', [join(root, '.claude', 'hooks', 'wf.mjs'), 'start', 'item-x', 'fix', 'auto'], { cwd: root, encoding: 'utf8', env: ENV });
  const path = join(root, JSON.parse(r.stdout).artifacts.doc);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return root;
}
const run = (root, script, args = []) =>
  spawnSync('node', [join(root, '.claude', 'hooks', script), ...args], { cwd: root, encoding: 'utf8', env: ENV });

test('resumo-placeholder AC-1: a <…> line above the prose is dropped', () => {
  assert.equal(summaryText(doc('<…>\nFeito X de verdade.')), 'Feito X de verdade.');
  assert.ok(!missingProse(doc('<…>\nFeito X de verdade.')).some((m) => /Em resumo/.test(m)));
});

test('resumo-placeholder AC-1: the published page does not show the placeholder', () => {
  const root = item(doc('<2–4 frases: o que foi feito>\nFeito X de verdade.'));
  const out = join(mkdtempSync(join(tmpdir(), 'wt-placeholder-out-')), 'resumo.html');
  const r = run(root, 'summary-page.mjs', ['--out', out]);
  assert.equal(r.status, 0, r.stderr);
  const html = readFileSync(out, 'utf8');
  const i = html.indexOf('>Em resumo</h2>');
  const sec = html.slice(i, html.indexOf('<h2', i + 1));
  assert.match(sec, /<p>Feito X de verdade\.<\/p>/);
  assert.doesNotMatch(sec, /2–4 frases/);
});

for (const [label, body] of [
  ['below the prose', 'Feito X de verdade.\n<…>'],
  ['between two prose lines', 'Feito X\n<…>\nde verdade.'],
  ['in the _(…)_ form', '_(escreva o resumo)_\nFeito X de verdade.'],
]) {
  test(`resumo-placeholder AC-2: a placeholder ${label} is dropped`, () => {
    assert.equal(summaryText(doc(body)), 'Feito X de verdade.');
  });
}

test('resumo-placeholder AC-3: only placeholder lines → null, gap, finish refuses', () => {
  // Ends in `_(…)_` on purpose: joined, `<…> <outra> _(…)_` is neither `<…>` nor
  // `_(…)_` as a whole, so only a per-line check catches it.
  const text = doc('<…>\n<outra instrução>\n_(escreva o resumo)_');
  assert.equal(summaryText(text), null);
  assert.ok(missingProse(text).includes('## Em resumo'));
  const r = run(item(text), 'wf.mjs', ['finish']);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /Em resumo/);
});

test('resumo-placeholder AC-4: a dropped placeholder does not count toward the 600 limit', () => {
  const prose = 'a'.repeat(590);
  const text = doc(`<2–4 frases, um parágrafo, até 600 caracteres>\n${prose}`);
  assert.equal(summaryText(text), prose);
  assert.ok(!missingProse(text).includes(SUMMARY_TOO_LONG));
});
