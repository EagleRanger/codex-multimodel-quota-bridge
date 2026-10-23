import assert from "node:assert/strict";
import test from "node:test";
import { readResetObservations } from "../scripts/reset-observations.mjs";

test("missing evidence fails closed without preventing quota reads", async () => {
  const r = await readResetObservations("does-not-exist/reset-history.json");
  assert.equal(r.ok, false);
  assert.deepEqual(r.observations, []);
});
