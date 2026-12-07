// Feature db-indices: summary-facts must treat `*.db-spec.ts` as a test file,
// like gate-mechanic.mjs does — otherwise every AC pinned only by a
// Postgres-backed spec reads "has no test that names it" and the page decides
// DO NOT MERGE on a change whose gate passed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isTest } from "./summary-facts.mjs";

test("a Postgres-backed *.db-spec.ts is a test file", () => {
  assert.equal(isTest("server/src/db-indices/db-indices.orders.db-spec.ts"), true);
  assert.equal(isTest("server/src/notifications/subscription.repository.db-spec.ts"), true);
});

test("the other test shapes still count, and source does not", () => {
  assert.equal(isTest("server/src/orders/order.repository.spec.ts"), true);
  assert.equal(isTest("frontend/src/user/HomePage.test.tsx"), true);
  assert.equal(isTest("e2e/tests/calendar.spec.ts"), true);
  assert.equal(isTest("server/src/orders/order.repository.ts"), false);
  assert.equal(isTest("server/src/orders/db-spec.helper.ts"), false);
});
