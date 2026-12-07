// The project's own words and paths come from gated.config.json, over generic
// defaults: `tenancyWords` (retire's tenancy floor), `permsContent` and
// `moneyContent` (the summary's risk tags), `sessionClient` (the mobile session
// rule) and `worktreePorts` (the keys a worktree's .env gets ports for).
// Run: node --test .claude/hooks/config-heuristics.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkConfig, revive } from './config.mjs';
import { tenancyMatch, TENANCY_WORDS } from './retire.mjs';
import { WORKTREE_PORT_KEYS, writeWorktreePorts } from './worktree-ports.mjs';

const check = (cfg) => checkConfig(revive(cfg));

test('tenancyMatch: the generic words, and a project word only when passed', () => {
  assert.ok(TENANCY_WORDS.includes('tenant'));
  assert.equal(tenancyMatch('x.spec.ts rejects another tenant'), true);
  assert.equal(tenancyMatch('x.spec.ts filters by accountId'), true);
  assert.equal(tenancyMatch('x.spec.ts ignores other account'), true);
  assert.equal(tenancyMatch('x.spec.ts filters by workspaceId'), false);
  assert.equal(tenancyMatch('x.spec.ts filters by workspaceId', ['workspaceid']), true);
  assert.equal(tenancyMatch('x.spec.ts ignores some team', ['some team']), true);
  assert.equal(tenancyMatch('x.spec.ts filters bySomeTeam', ['some team']), true);
});

test('config check: tenancyWords, moneyContent, sessionClient and worktreePorts', () => {
  assert.deepEqual(check({ tenancyWords: ['workspaceid', 'other team'], moneyContent: [{ regex: 'coupon' }], worktreePorts: ['APP_PORT'] }), []);
  assert.deepEqual(check({ tenancyWords: ['WorkspaceId'] }), ['tenancyWords: expected a list of lower-case words']);
  assert.deepEqual(check({ moneyContent: ['coupon'] }), ['moneyContent: expected a list of { "regex": … }']);
  assert.deepEqual(check({ worktreePorts: [] }), ['worktreePorts: expected a non-empty list of env keys']);
  assert.deepEqual(check({ worktreePorts: ['app_port'] }), ['worktreePorts: expected a non-empty list of env keys']);
  assert.deepEqual(check({ sessionClient: { dir: 'mobile/src', client: 'mobile/src/api/client.ts', sessionDirs: ['mobile/src/session'], header: { regex: 'x-client' } } }), []);
  assert.deepEqual(check({ sessionClient: { dir: 'mobile/src' } }), ['sessionClient.client: expected text']);
  assert.deepEqual(check({ sessionClient: { dir: 'm', client: 'c', header: 'x' } }), ['sessionClient.header: expected { "regex": … }']);
});

test('writeWorktreePorts writes the configured keys, the default keys without a config', () => {
  const own = mkdtempSync(join(tmpdir(), 'ports-'));
  writeFileSync(join(own, 'gated.config.json'), JSON.stringify({ worktreePorts: ['WEB_PORT', 'DB_PORT'] }));
  writeFileSync(join(own, '.env'), 'X=1\n');
  assert.equal(writeWorktreePorts(own, { isBound: () => false, listWorktrees: () => [] }).written, true);
  const keys = readFileSync(join(own, '.env'), 'utf8').split('\n').filter(Boolean).map((l) => l.split('=')[0]);
  assert.deepEqual(keys, ['X', 'WEB_PORT', 'DB_PORT']);

  const plain = mkdtempSync(join(tmpdir(), 'ports-'));
  writeFileSync(join(plain, 'gated.config.json'), '{}');
  writeFileSync(join(plain, '.env'), '');
  writeWorktreePorts(plain, { isBound: () => false, listWorktrees: () => [] });
  const got = readFileSync(join(plain, '.env'), 'utf8').split('\n').filter(Boolean).map((l) => l.split('=')[0]);
  assert.deepEqual(got, [...WORKTREE_PORT_KEYS]);
});
