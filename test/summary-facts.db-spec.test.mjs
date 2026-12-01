// Feature db-indices: summary-facts must treat `*.db-spec.ts` as a test file,
// like gate-mechanic.mjs does — otherwise every AC pinned only by a
// Postgres-backed spec reads "não tem teste que o nomeie" and the page decides
// NÃO MERGEAR on a change whose gate passed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isTest } from "./summary-facts.mjs";

test("a Postgres-backed *.db-spec.ts is a test file", () => {
  assert.equal(isTest("server/src/db-indices/db-indices.chat.db-spec.ts"), true);
  assert.equal(isTest("server/src/push/push-subscription.repository.db-spec.ts"), true);
});

test("the other test shapes still count, and source does not", () => {
  assert.equal(isTest("server/src/chat/contact.repository.spec.ts"), true);
  assert.equal(isTest("frontend/src/usuario/HomePage.test.tsx"), true);
  assert.equal(isTest("e2e/tests/agenda.spec.ts"), true);
  assert.equal(isTest("server/src/chat/contact.repository.ts"), false);
  assert.equal(isTest("server/src/chat/db-spec.helper.ts"), false);
});
