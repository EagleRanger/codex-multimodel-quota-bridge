import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executeSubagentSpec, normalizeSpec } from "../scripts/subagent-dispatch.mjs";

test("default route is GLM Flash, DeepSeek Flash, then Terra High", () => {
  const spec = normalizeSpec({ version: 1, task: "bounded work" });
  assert.deepEqual(spec.candidates, [
    { provider: "zai", model: "glm-5.3-flash", effort: "high" },
    { provider: "deepseek", model: "deepseek-flash", effort: "high" },
    { provider: "openai", model: "gpt-5.6-terra", effort: "high" },
  ]);
});

test("falls through only when thread creation fails and returns the verified route", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "subagent-dispatch-"));
  const calls = [];
  const fake = {
    request: async (method, params) => {
      calls.push({ method, params });
      if (method === "initialize") return {};
      if (method === "thread/start" && params.modelProvider === "zai") throw new Error("provider unavailable");
      if (method === "thread/start") return { thread: { id: "child-1", modelProvider: params.modelProvider, model: params.model } };
      if (method === "turn/start") return { turn: { id: "turn-1" } };
      throw new Error(`unexpected ${method}`);
    },
    notify: () => {},
    waitFor: async () => ({ method: "turn/completed", params: { threadId: "child-1", turn: { id: "turn-1", status: "completed", items: [{ type: "agentMessage", text: "progress", phase: "commentary" }, { type: "agentMessage", text: "done", phase: "final_answer" }] } } }),
    close: () => {},
  };
  try {
    const result = await executeSubagentSpec({ version: 1, task: "bounded work", cwd }, { makeClient: () => fake });
    assert.equal(result.provider, "deepseek");
    assert.equal(result.model, "deepseek-flash");
    assert.equal(result.startFailures.length, 1);
    assert.equal(result.reply, "done");
    assert.equal(calls.filter((call) => call.method === "turn/start").length, 1);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("does not replay a failed turn on the next provider", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "subagent-dispatch-"));
  let starts = 0;
  const fake = {
    request: async (method, params) => {
      if (method === "initialize") return {};
      if (method === "thread/start") { starts += 1; return { thread: { id: "child-1", modelProvider: params.modelProvider, model: params.model } }; }
      if (method === "turn/start") return { turn: { id: "turn-1" } };
      throw new Error(`unexpected ${method}`);
    },
    notify: () => {},
    waitFor: async () => ({ method: "turn/completed", params: { threadId: "child-1", turn: { id: "turn-1", status: "failed", error: { message: "tool failed after write" } } } }),
    close: () => {},
  };
  try {
    await assert.rejects(() => executeSubagentSpec({ version: 1, task: "bounded work", cwd }, { makeClient: () => fake }), /tool failed after write/);
    assert.equal(starts, 1);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
