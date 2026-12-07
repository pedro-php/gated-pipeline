// Fix landing-no-registro, AC-10 — `.html` counts as a file name in
// checkInterface. Before the fix, `existing: terms.html` was read as a dotted
// name and looked up by its last segment, the token `html`, which every static
// page of the landing carries (`<!doctype html>`): an invented page name was
// approved. The spec rows of AC-10 (landing-registro.test.mjs) never meet that
// case — row c's page exists, row d is `new` — so it is pinned here.
// Run: node --test .claude/hooks/landing-interface-html.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

import { loadPackages } from './packages.mjs';
import { repoSearch, checkInterface } from './interface-check.mjs';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
function put(root, rel, text) {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
}

// A repo whose landing serves real pages and links one of them from its code:
// the token `html` occurs in the searched text, the invented page does not.
function landingRepo() {
  const root = mkdtempSync(join(tmpdir(), 'landing-html-'));
  temps.push(root);
  put(root, 'landing/package.json', JSON.stringify({ name: 'landing', private: true }));
  put(root, 'landing/public/terms.html', '<!doctype html>\n<html><head><title>Terms</title></head><body><p>x</p></body></html>\n');
  put(root, 'landing/src/links.ts', 'export const TERMS = "/terms.html";\n');
  return root;
}

test('AC-10: existing <name>.html that appears in no file is refused, though the token html is in the searched text', () => {
  const root = landingRepo();
  const search = repoSearch(root, loadPackages(root).entries);
  assert.equal(search('html'), true, 'precondition: the landing pages carry the token html');
  for (const name of ['madeUpPage987.html', 'made-up-removal.html']) {
    const res = checkInterface([{ kind: 'existing', name }], search);
    assert.equal(res.ok, false, `${name}: ${JSON.stringify(res)}`);
    assert.equal(res.problems.length, 1, `${name}: ${JSON.stringify(res)}`);
    assert.equal(res.problems[0].name, name);
  }
});

test('AC-10: an existing .html name is looked up by its whole name, not by html', () => {
  for (const name of ['terms.html', 'data-removal.html', 'landing/public/sub/page.html']) {
    const seen = [];
    checkInterface([{ kind: 'existing', name }], (token) => {
      seen.push(token);
      return true;
    });
    assert.deepEqual(seen, [name], name);
  }
});
