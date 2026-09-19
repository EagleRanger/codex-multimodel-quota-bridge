import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import {
  buildInjectionSource,
  shouldHideRetiredModelLabel,
} from "../vendor/codex-model-picker/src/injection-source.mjs";

test("retired GLM aliases are hidden while current GLM models stay visible", () => {
  const catalog = ["glm-5.3", "glm-5.3-flash"];
  assert.equal(shouldHideRetiredModelLabel("GLM-4.5", catalog), true);
  assert.equal(shouldHideRetiredModelLabel("GLM-5.3-FLASHX", catalog), true);
  assert.equal(shouldHideRetiredModelLabel("GLM-5.3", catalog), false);
  assert.equal(shouldHideRetiredModelLabel("GLM-5.3-FLASH", catalog), false);
  assert.equal(shouldHideRetiredModelLabel("GPT-5.5", catalog), false);
});

function installFixture({ sourceProvider, sourceModel, targetProvider, targetModel, targetInitiallyHidden = false, prepaired = false, omitReadProvider = false, omitInitialPairedMetadata = false }) {
  const listeners = new Map();
  const requests = [];
  let targetOpens = 0;
  let targetOpensAtTurnStart = null;
  let listExpansions = 0;
  let targetVisible = !targetInitiallyHidden;
  let targetReads = 0;
  const emit = (type, data) => {
    for (const listener of listeners.get(type) ?? []) listener(data);
  };
  const targetThread = {
    id: "target-thread",
    forkedFromId: "source-thread",
    ...(omitReadProvider ? {} : { modelProvider: targetProvider }),
    model: targetModel,
  };
  const bridge = {
    sendMessageFromView(message) {
      requests.push(message.request);
      const { id, method, params } = message.request;
      let result = {};
      if (method === "thread/read" && params.threadId === "source-thread") {
        result = { thread: { id: "source-thread", name: "Source", ...(omitReadProvider ? {} : { modelProvider: sourceProvider }), model: sourceModel } };
      }
      if (method === "thread/read" && params.threadId === "target-thread") {
        targetReads += 1;
        result = { thread: omitInitialPairedMetadata && targetReads === 1 ? { id: "target-thread" } : targetThread };
      }
      if (method === "thread/start") {
        result = { thread: targetThread };
      }
      if (method === "thread/resume") result = { thread: targetThread };
      if (method === "thread/turns/list") result = { data: [] };
      if (method === "turn/start") {
        targetOpensAtTurnStart = targetOpens;
        result = { turn: { id: "handoff-turn" } };
      }
      setTimeout(() => {
        emit("message", { data: { type: "mcp-response", message: { id, result } } });
        if (method === "turn/start") {
          setTimeout(() => emit("message", { data: {
            type: "mcp-notification",
            method: "turn/completed",
            params: { threadId: "target-thread", turn: { id: "handoff-turn", status: "completed" } },
          } }), 1);
        }
      }, 0);
    },
  };
  const targetRow = {
    dataset: {
      appActionSidebarThreadId: "local:target-thread",
      appActionSidebarThreadSelected: "false",
      appActionSidebarThreadActive: "false",
    },
    click() {
      targetOpens += 1;
      this.dataset.appActionSidebarThreadSelected = "true";
    },
  };
  const showMoreButton = {
    textContent: "展开显示",
    click() {
      listExpansions += 1;
      targetVisible = true;
    },
  };
  const body = { appendChild() {} };
  const document = {
    body,
    getElementById() { return null; },
    createElement() { return { style: {}, remove() {} }; },
    querySelectorAll(selector) {
      if (selector === '[data-app-action-sidebar-thread-id]') return targetVisible ? [targetRow] : [];
      if (selector === "button") return [showMoreButton];
      return [];
    },
  };
  const window = {
    electronBridge: bridge,
    postMessage(data) {
      emit("message", { data });
    },
    addEventListener(type, listener) {
      const current = listeners.get(type) ?? [];
      current.push(listener);
      listeners.set(type, current);
    },
  };
  const stored = new Map();
  if (prepaired) {
    stored.set("codex-provider-thread-families-v1", JSON.stringify({
      version: 1,
      threadToFamily: { "source-thread": "source-thread", "target-thread": "source-thread" },
      families: { "source-thread": { providers: { [sourceProvider]: "source-thread", [targetProvider]: "target-thread" } } },
    }));
  }
  const localStorage = {
    getItem(key) { return stored.get(key) ?? null; },
    setItem(key, value) { stored.set(key, value); },
  };
  const context = vm.createContext({
    window,
    document,
    localStorage,
    setTimeout,
    clearTimeout,
    console,
  });
  new vm.Script(buildInjectionSource({
    catalogModels: sourceProvider === "openai" ? [sourceModel] : [targetModel],
    additionalModels: sourceProvider === "deepseek" ? [sourceModel] : [targetModel],
  })).runInContext(context);
  return {
    context,
    requests,
    emitSwitch(settings = null) {
      emit("message", {
        data: {
          type: "codex-provider-switch-request",
          sourceThreadId: "source-thread",
          model: targetModel,
          provider: targetProvider,
          ...(settings ? { settings } : {}),
        },
      });
    },
    get targetOpens() { return targetOpens; },
    get targetOpensAtTurnStart() { return targetOpensAtTurnStart; },
    get listExpansions() { return listExpansions; },
  };
}

test("same-provider model changes stay in the existing task", async () => {
  const fixture = installFixture({
    sourceProvider: "openai",
    sourceModel: "gpt-6-astra",
    targetProvider: "openai",
    targetModel: "gpt-5.6-sol",
  });
  fixture.emitSwitch({
    threadId: "source-thread",
    model: "gpt-5.6-sol",
    reasoningEffort: "high",
  });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(fixture.targetOpens, 0);
  assert.deepEqual(
    fixture.requests.map((request) => request.method),
    ["thread/read", "thread/settings/update"],
  );
  assert.equal(
    fixture.context.__CODEX_MODEL_PICKER_OVERRIDE__.providerSwitch.status,
    "same_provider",
  );
  const settingsUpdate = fixture.requests.find((request) => request.method === "thread/settings/update");
  assert.equal(settingsUpdate.params.reasoningEffort, "high");
  assert.equal(settingsUpdate.params.__codexProviderSwitchBypass, true);
});

test("an explicit empty-turn recovery interrupts only the named task turn", async () => {
  const fixture = installFixture({
    sourceProvider: "deepseek",
    sourceModel: "deepseek-flash",
    targetProvider: "deepseek",
    targetModel: "deepseek-flash",
  });
  await fixture.context.__CODEX_MODEL_PICKER_OVERRIDE__.interruptTurn("stuck-thread", "stuck-turn");
  const interrupt = fixture.requests.find((request) => request.method === "turn/interrupt");
  assert.deepEqual(
    { threadId: interrupt.params.threadId, turnId: interrupt.params.turnId },
    { threadId: "stuck-thread", turnId: "stuck-turn" },
  );
});

test("cross-provider model changes use a bounded handoff, verify, rename, and archive the source", async () => {
  const fixture = installFixture({
    sourceProvider: "openai",
    sourceModel: "gpt-6-astra",
    targetProvider: "deepseek",
    targetModel: "deepseek-flash",
    targetInitiallyHidden: true,
  });
  fixture.emitSwitch();
  await new Promise((resolve) => setTimeout(resolve, 850));
  assert.equal(fixture.targetOpens, 1);
  assert.equal(fixture.targetOpensAtTurnStart, 1);
  assert.equal(fixture.listExpansions, 1);
  assert.deepEqual(
    fixture.requests.map((request) => request.method),
    ["thread/read", "thread/turns/list", "thread/start", "thread/read", "thread/name/set", "turn/start", "thread/archive"],
  );
  const start = fixture.requests.find((request) => request.method === "thread/start");
  assert.equal(start.params.modelProvider, "deepseek");
  assert.match(start.params.developerInstructions, /codex-cross-provider-bounded-handoff/);
  const acknowledgement = fixture.requests.find((request) => request.method === "turn/start");
  assert.equal(acknowledgement.params.effort, "low");
  const status = fixture.context.__CODEX_MODEL_PICKER_OVERRIDE__.providerSwitch;
  assert.equal(status.status, "completed");
  assert.equal(status.lastTargetThreadId, "target-thread");
  assert.equal(status.created, 1);
});

test("cross-provider changes reuse and unarchive the existing provider-paired task", async () => {
  const fixture = installFixture({
    sourceProvider: "openai",
    sourceModel: "gpt-6-astra",
    targetProvider: "deepseek",
    targetModel: "deepseek-flash",
    prepaired: true,
  });
  fixture.emitSwitch();
  await new Promise((resolve) => setTimeout(resolve, 850));
  assert.equal(fixture.targetOpens, 1);
  assert.deepEqual(
    fixture.requests.map((request) => request.method),
    ["thread/read", "thread/turns/list", "thread/unarchive", "thread/resume", "thread/read", "thread/name/set", "turn/start", "thread/archive"],
  );
  assert.equal(fixture.requests.some((request) => request.method === "thread/start"), false);
  const resume = fixture.requests.find((request) => request.method === "thread/resume");
  assert.equal(resume.params.excludeTurns, undefined);
  assert.equal(resume.params.model, "deepseek-flash");
  const acknowledgement = fixture.requests.find((request) => request.method === "turn/start");
  assert.match(acknowledgement.params.input[0].text, /codex-cross-provider-bounded-handoff/);
  assert.equal(fixture.targetOpensAtTurnStart, 1);
  const status = fixture.context.__CODEX_MODEL_PICKER_OVERRIDE__.providerSwitch;
  assert.equal(status.status, "completed");
  assert.equal(status.reused, 1);
  assert.equal(status.created, 0);
});

test("paired tasks are reused when Codex omits modelProvider from an unloaded thread", async () => {
  const fixture = installFixture({
    sourceProvider: "openai",
    sourceModel: "gpt-6-astra",
    targetProvider: "deepseek",
    targetModel: "deepseek-flash",
    prepaired: true,
    omitReadProvider: true,
  });
  fixture.emitSwitch();
  await new Promise((resolve) => setTimeout(resolve, 850));
  assert.equal(fixture.requests.some((request) => request.method === "thread/start"), false);
  const status = fixture.context.__CODEX_MODEL_PICKER_OVERRIDE__.providerSwitch;
  assert.equal(status.status, "completed");
  assert.equal(status.reused, 1);
  assert.equal(status.created, 0);
});
