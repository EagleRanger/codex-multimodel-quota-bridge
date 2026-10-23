import assert from "node:assert/strict";
import test from "node:test";
import { assertHeartbeatBinding, createAppServerRouter, heartbeatAutomationId, isNativeHeartbeatTurn } from "../scripts/app-server-proxy-core.mjs";

const router = () => createAppServerRouter({
  defaultProvider: "openai",
  providerByModel: {
    "glm-5.3-flash": "zai",
    "deepseek-flash": "deepseek",
  },
});

const heartbeat = (threadId = "glm", source = "automation_heartbeat") => ({
  id: "daily", method: "turn/start", params: { threadId,
    turnTrigger: "automation_heartbeat_scheduled", responsesapiClientMetadata: { source },
    input: [{ type: "text", text: "<heartbeat>\n<automation_id>daily</automation_id>\n<instructions>run once</instructions>\n</heartbeat>" }],
    model: "gpt-6-astra", effort: "xhigh", approvalPolicy: "never",
    collaborationMode: { mode: "default", settings: { model: "gpt-6-astra", reasoning_effort: "xhigh", developer_instructions: "keep" } },
  },
});

function readNative(subject, model = "glm-5.3-flash", provider = "zai", effort = "high", id = "glm") {
  subject.route({ id: "read", method: "thread/read", params: { threadId: id } });
  subject.observe({ id: "read", result: { thread: { id, model, modelProvider: provider, reasoningEffort: effort } } });
}

test("heartbeat keeps the bound native GLM model and effort despite a stale Astra collaboration snapshot", () => {
  const subject = router();
  readNative(subject);
  const input = heartbeat();
  const originalText = input.params.input[0].text;
  const result = subject.route(input);
  assert.equal(result.forward.params.model, "glm-5.3-flash");
  assert.equal(result.forward.params.effort, "high");
  assert.equal(result.forward.params.collaborationMode.settings.model, "glm-5.3-flash");
  assert.equal(result.forward.params.collaborationMode.settings.reasoning_effort, "high");
  assert.equal(result.forward.params.collaborationMode.settings.developer_instructions, "keep");
  assert.equal(result.forward.params.input[0].text, originalText);
  assert.equal(result.forward.params.approvalPolicy, "never");
  assert.equal(result.notifications.some(n => n.method === "codex/provider-switch-request"), false);
  assert.equal(result.notifications[0].params.heartbeat, true);
  assert.equal(result.notifications[0].params.recovery, true);
});

test("heartbeat accepts the latest native effort including a cleared effort instead of inherited defaults", () => {
  const subject = router();
  readNative(subject, "deepseek-flash", "deepseek", "high", "ds");
  readNative(subject, "deepseek-flash", "deepseek", null, "ds");
  const result = subject.route(heartbeat("ds"));
  assert.equal(result.forward.params.model, "deepseek-flash");
  assert.equal(result.forward.params.effort, null);
  assert.equal(result.forward.params.collaborationMode.settings.reasoning_effort, null);
});

test("heartbeat model/provider conflict or absent native selection fails without GUI side effects", () => {
  for (const corrupt of [false, true]) {
    const subject = router();
    subject.route({ id: 1, method: "codex/provider-families/sync", params: { version: 1, providerByThreadId: { glm: "zai" } } });
    if (corrupt) readNative(subject, "glm-5.3-flash", "openai");
    const result = subject.route(heartbeat());
    assert.equal(result.forward, undefined);
    assert.equal(result.reply.error.code, -32602);
    assert.deepEqual(result.notifications, []);
  }
});

test("native heartbeat identity and binding are checked independently of prompt instructions", () => {
  const request = heartbeat();
  assert.equal(heartbeatAutomationId(request), "daily");
  const binding = 'version = 1\nid = "daily"\nkind = "heartbeat"\nstatus = "ACTIVE"\ntarget_thread_id = "glm"\n';
  assert.equal(assertHeartbeatBinding(request, binding), "daily");
  assert.throws(() => assertHeartbeatBinding(request, binding.replace('"ACTIVE"', '"PAUSED"')));
  assert.throws(() => assertHeartbeatBinding(request, binding.replace('"glm"', '"other"')));
  assert.throws(() => heartbeatAutomationId({ ...request, params: { ...request.params, input: [{ type: "text", text: "<heartbeat><automation_id>../foreign</automation_id></heartbeat>" }] } }));
  assert.equal(isNativeHeartbeatTurn({ ...request, params: { ...request.params, turnTrigger: "composer_queue", responsesapiClientMetadata: { source: "automation" } } }), false);
});

function selectNative(subject, model = "gpt-6.1-sol", effort = "high", error = null) {
  subject.route({ id: "picker", method: "thread/settings/update", params: { threadId: "cad", model, reasoningEffort: effort } });
  subject.observe(error ? { id: "picker", error } : { id: "picker", result: {} });
}

test("resume preserves native model and effort against omitted or stale global defaults", () => {
  const subject = router();
  selectNative(subject, "gpt-6.1-sol", "xhigh");
  for (const snapshot of [{}, { model: "gpt-6-astra", reasoningEffort: "high" }]) {
    const result = subject.route({ id: 3, method: "thread/resume", params: { threadId: "cad", ...snapshot } });
    assert.equal(result.forward.params.model, "gpt-6.1-sol");
    assert.equal(result.forward.params.reasoningEffort, "xhigh");
  }
});

test("a native read hydrates selection before the first resume", () => {
  const subject = router();
  const resume = { id: "resume", method: "thread/resume", params: { threadId: "cad", model: "gpt-6-astra", reasoningEffort: "xhigh" } };
  assert.equal(subject.needsResumeHydration(resume), true);
  subject.route({ id: "read", method: "thread/read", params: { threadId: "cad" } });
  subject.observe({ id: "read", result: { thread: { id: "cad", model: "gpt-6.1-sol", modelProvider: "openai", reasoningEffort: "high" } } });
  assert.equal(subject.needsResumeHydration(resume), false);
  const result = subject.route(resume);
  assert.equal(result.forward.params.model, "gpt-6.1-sol");
  assert.equal(result.forward.params.reasoningEffort, "high");
});

test("stale Astra turn and collaboration snapshots keep the native selected model", () => {
  const subject = router();
  selectNative(subject);
  for (const method of ["turn/start", "turn/steer", "thread/queue/add"]) {
    const result = subject.route({ id: 2, method, params: { threadId: "cad", model: "gpt-6-astra", effort: "xhigh", collaborationMode: { mode: "default", settings: { model: "gpt-6-astra", reasoning_effort: "xhigh" } }, input: [{ type: "text", text: "once" }] } });
    assert.equal(result.forward.params.model, "gpt-6.1-sol");
    assert.equal(result.forward.params.effort, "high");
    assert.equal(result.forward.params.collaborationMode.settings.model, "gpt-6.1-sol");
    assert.equal(result.forward.params.collaborationMode.settings.reasoning_effort, "high");
    assert.equal(result.forward.params.input[0].text, "once");
  }
});

test("manual Astra selection succeeds, failed selection does not change the next turn", () => {
  const subject = router();
  selectNative(subject);
  selectNative(subject, "gpt-6-astra", "xhigh", { message: "rejected" });
  assert.equal(subject.route({ id: 2, method: "turn/start", params: { threadId: "cad", model: "gpt-6-astra" } }).forward.params.model, "gpt-6.1-sol");
  selectNative(subject, "gpt-6-astra", "xhigh");
  const resumed = subject.route({ id: 3, method: "thread/resume", params: { threadId: "cad", model: "gpt-6.1-sol" } });
  assert.equal(resumed.forward.params.model, "gpt-6-astra");
  assert.equal(resumed.forward.params.reasoningEffort, "xhigh");
  assert.equal(subject.route({ id: 4, method: "turn/start", params: { threadId: "cad", model: "gpt-6-astra" } }).forward.params.model, "gpt-6-astra");
});

test("manual Astra cross-provider selection still requires the provider handoff", () => {
  const subject = router();
  subject.route({ id: "family", method: "codex/provider-families/sync", params: { version: 1, providerByThreadId: { cad: "zai" } } });
  selectNative(subject, "glm-5.3-flash");
  const result = subject.route({ id: 2, method: "turn/start", params: { threadId: "cad", model: "gpt-6-astra" } });
  assert.equal(result.forward, undefined);
  assert.equal(result.notifications[0].method, "codex/provider-switch-request");
});

test("new external tasks and resumes carry their actual provider", () => {
  const subject = router();
  const start = { id: 1, method: "thread/start", params: { model: "glm-5.3-flash" } };
  assert.equal(subject.route(start).forward.params.modelProvider, "zai");
  subject.observe({ id: 1, result: { thread: { id: "glm-task", model: "glm-5.3-flash" } } });
  const resume = { id: 2, method: "thread/resume", params: { threadId: "glm-task" } };
  assert.equal(subject.route(resume).forward.params.modelProvider, "zai");
});

test("cross-provider model selection signals handoff and leaves source model intact", () => {
  const subject = router();
  subject.route({ id: 1, method: "codex/provider-families/sync", params: {
    version: 1, providerByThreadId: { source: "zai" },
  } });
  const selected = subject.route({ id: 2, method: "thread/settings/update", params: {
    threadId: "source", model: "deepseek-flash", reasoningEffort: "high",
  } });
  assert.deepEqual(selected.reply, { id: 2, result: {} });
  assert.equal(selected.notifications[0].method, "codex/provider-switch-request");
  assert.equal(selected.notifications[0].params.provider, "deepseek");
  const same = subject.route({ id: 3, method: "thread/resume", params: { threadId: "source" } });
  assert.equal(same.forward.params.modelProvider, "zai");
  const stale = subject.route({ id: 4, method: "thread/resume", params: {
    threadId: "source", model: "deepseek-flash", reasoningEffort: "high",
  } });
  assert.equal(stale.forward.params.modelProvider, "zai");
  assert.equal(stale.forward.params.model, undefined);
  assert.equal(stale.forward.params.reasoningEffort, undefined);
});

test("full settings snapshot preserves access update without forwarding external model", () => {
  const subject = router();
  const selected = subject.route({ id: 1, method: "thread/settings/update", params: {
    threadId: "openai-task", model: "deepseek-flash", approvalPolicy: "never",
  } });
  assert.equal(selected.forward.params.model, undefined);
  assert.equal(selected.forward.params.approvalPolicy, "never");
  assert.equal(selected.notifications.length, 1);
});

test("same-provider selection and model list pass through", () => {
  const subject = router();
  subject.route({ id: 1, method: "codex/provider-families/sync", params: {
    version: 1, providerByThreadId: { source: "deepseek" },
  } });
  const selected = subject.route({ id: 2, method: "thread/settings/update", params: {
    threadId: "source", model: "deepseek-flash",
  } });
  assert.equal(selected.notifications.length, 0);
  assert.equal(selected.forward.params.model, "deepseek-flash");
  const listed = subject.route({ id: 3, method: "thread/list", params: { modelProviders: ["openai"] } });
  assert.deepEqual(listed.forward.params.modelProviders, []);
});

test("provider sync validates identity and router status is read-only", () => {
  const subject = router();
  const bad = subject.route({ id: 1, method: "codex/provider-families/sync", params: {
    version: 1, providerByThreadId: { source: "unknown" },
  } });
  assert.equal(bad.reply.error.code, -32602);
  const status = subject.route({ id: 2, method: "codex/provider-router/status", params: {} });
  assert.equal(status.reply.result.status, "active");
  assert.equal(status.reply.result.counts.starts, 0);
});

test("unmarked direct turn model override cannot send GPT through the GLM slot", () => {
  const subject = router();
  subject.route({ id: 1, method: "codex/provider-families/sync", params: { version: 1, providerByThreadId: { source: "zai" } } });
  const result = subject.route({ id: 2, method: "turn/start", params: {
    threadId: "source", model: "gpt-6-sol", effort: "xhigh", input: [{ type: "text", text: "run once" }],
  } });
  assert.equal(result.forward, undefined);
  assert.equal(result.reply.error.code, -32602);
  assert.equal(result.notifications.length, 1);
  assert.equal(result.notifications[0].method, "codex/provider-switch-request");
  assert.equal(result.notifications[0].params.provider, "openai");
  assert.equal(result.notifications[0].params.settings.reasoningEffort, "xhigh");
});

test("same provider turns pass; collaboration model overrides cannot bypass provider identity", () => {
  const subject = router();
  subject.route({ id: 1, method: "codex/provider-families/sync", params: { version: 1, providerByThreadId: { source: "zai" } } });
  for (const method of ["turn/start", "turn/steer", "thread/queue/add"]) {
    const good = subject.route({ id: 2, method, params: { threadId: "source", model: "glm-5.3-flash" } });
    assert.equal(good.forward.method, method);
    const bad = subject.route({ id: 3, method, params: { threadId: "source", collaborationMode: { settings: { model: "gpt-6-luna" } } } });
    assert.equal(bad.forward, undefined);
    assert.ok(bad.reply.error);
    const mixed = subject.route({ id: 4, method, params: { threadId: 'source', model: 'glm-5.3-flash', collaborationMode: { settings: { model: 'gpt-6-luna' } } } });
    assert.equal(mixed.forward, undefined);
    assert.ok(mixed.reply.error);
  }
});
