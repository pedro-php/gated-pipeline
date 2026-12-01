// heavy-step-queue AC-7 regression: an owner whose clock runs ahead must not
// call a lock/ that is still forming (no owner.json, fresh mtime) stale. Found
// under load in the full hooks suite: the +1 h owner of AC-5 removed a lock a
// live taker had just made, and that taker died on ENOENT writing owner.json.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { gitRepo, tmp, sleep, spawnOwner, killAll, waitFor, join, existsSync, mkdirSync } from './heavy-kit.mjs';

after(killAll);

test('AC-7: an owner whose clock is 1 h ahead still treats a fresh ownerless lock/ as forming', async () => {
  const dir = tmp('heavy-race-');
  const root = gitRepo('wt-race');
  mkdirSync(join(dir, 'lock'));
  const ahead = spawnOwner('ahead', {
    cwd: root,
    env: { HEAVY_SLOT_DIR: dir, HEAVY_SLOT_POLL_MS: '20', OWNER_ROOT: root, OWNER_SKEW_MS: String(3600_000) },
  });
  await waitFor(() => ahead.ev('asking'), { what: 'owner asking', owners: [ahead] });
  await sleep(1200);
  assert.ok(existsSync(join(dir, 'lock')), 'the forming lock/ must survive a taker with a skewed clock');
  assert.equal(ahead.ev('start'), undefined, 'the taker must still be waiting on the mutex');
  rmSync(join(dir, 'lock'), { recursive: true, force: true });
  await waitFor(() => ahead.ev('done'), { what: 'owner done after the lock is released', owners: [ahead] });
  await ahead.exited;
  assert.equal(ahead.code, 0, ahead.stderr());
});
