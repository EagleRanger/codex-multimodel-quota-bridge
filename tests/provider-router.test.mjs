import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { buildMainInjectionSource } from "../vendor/codex-model-picker/src/main-injection-source.mjs";

const pluginRoot = fileURLToPath(new URL("..", import.meta.url));

async function getFreePort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function waitForLine(stream, predicate, timeoutMs = 10_000) {
  return new Promise((resolve, reject) => {
    let buffer = "";
    const timer = setTimeout(() => finish(new Error("Timed out waiting for child output.")), timeoutMs);
    const onData = (chunk) => {
      buffer += chunk;
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (predicate(line)) return finish(null, line);
      }
    };
    const finish = (error, value) => {
      clearTimeout(timer);
      stream.off("data", onData);
      if (error) reject(error); else resolve(value);
    };
    stream.on("data", onData);
  });
}

function installRouter(providerByModel, responder = null) {
  const captured = [];
  const viewMessages = [];
  const original = (_event, message) => {
    captured.push(message);
    return typeof responder === "function" ? responder(message) : "ok";
  };
  const handlers = new Map([["codex_desktop:message-from-view", original]]);
  const context = vm.createContext({
    setTimeout,
    require(name) {
      assert.equal(name, "electron");
      return { ipcMain: { _invokeHandlers: handlers } };
    },
  });
  const source = buildMainInjectionSource({ providerByModel, defaultProvider: "openai" });
  const result = new vm.Script(source).runInContext(context);
  assert.equal(result.status, "patched");
  const event = {
    sender: {
      send(channel, message) {
        viewMessages.push({ channel, message });
      },
    },
  };
  return {
    captured,
    viewMessages,
    event,
    diagnostics: result,
    handler: handlers.get("codex_desktop:message-from-view"),
  };
}

test("provider router assigns DeepSeek and OpenAI when a new task starts", () => {
  const { captured, handler } = installRouter({
    "deepseek-flash": "deepseek",
    "deepseek-v4-pro": "deepseek",
  });
  handler({}, {
    type: "app-server-request",
    request: { method: "thread/start", params: { model: "deepseek-flash", modelProvider: "openai" } },
  });
  handler({}, {
    request: { method: "thread/start", params: { model: "gpt-6-astra" } },
  });
  assert.equal(captured[0].request.params.modelProvider, "deepseek");
  assert.equal(captured[1].request.params.modelProvider, "openai");
});

test("provider router assigns providers when an existing task resumes or forks", () => {
  const { captured, handler } = installRouter({ "deepseek-flash": "deepseek" });
  handler({}, {
    request: { method: "thread/resume", params: { threadId: "old", model: "deepseek-flash" } },
  });
  handler({}, {
    request: { method: "thread/fork", params: { threadId: "old", model: "gpt-6-astra" } },
  });
  assert.equal(captured[0].request.params.modelProvider, "deepseek");
  assert.equal(captured[1].request.params.modelProvider, "openai");
});

test("provider router carries an existing task model choice into a model-less native fork", async () => {
  const { captured, viewMessages, event, diagnostics, handler } = installRouter({
    "deepseek-flash": "deepseek",
  });
  await handler(event, {
    request: {
      method: "thread/settings/update",
      params: { threadId: "source-thread", model: "deepseek-flash" },
    },
  });
  assert.equal(captured.length, 0);
  handler(event, {
    request: {
      method: "thread/fork",
      params: { threadId: "source-thread", model: null },
    },
  });
  assert.equal(captured[0].request.params.model, "deepseek-flash");
  assert.equal(captured[0].request.params.modelProvider, "deepseek");
  assert.equal(diagnostics.inferredForkModels, 1);
  assert.equal(viewMessages.length, 1);
  assert.equal(viewMessages[0].channel, "codex_desktop:message-for-view");
  assert.deepEqual(
    {
      type: viewMessages[0].message.type,
      sourceThreadId: viewMessages[0].message.sourceThreadId,
      model: viewMessages[0].message.model,
      provider: viewMessages[0].message.provider,
    },
    {
      type: "codex-provider-switch-request",
      sourceThreadId: "source-thread",
      model: "deepseek-flash",
      provider: "deepseek",
    },
  );
});

test("provider router releases an explicitly verified same-provider settings update", async () => {
  const { captured, handler } = installRouter({ "deepseek-flash": "deepseek" });
  await handler({}, {
    request: {
      method: "thread/settings/update",
      params: {
        threadId: "source-thread",
        model: "deepseek-flash",
        __codexProviderSwitchBypass: true,
      },
    },
  });
  assert.equal(captured.length, 1);
  assert.equal(captured[0].request.params.model, "deepseek-flash");
  assert.equal("__codexProviderSwitchBypass" in captured[0].request.params, false);
});

test("provider router learns an existing DeepSeek task from thread/read before an effort-only update", async () => {
  const { captured, viewMessages, event, diagnostics, handler } = installRouter(
    { "deepseek-flash": "deepseek" },
    (message) => message.request.method === "thread/read"
      ? { thread: { id: "deepseek-thread", model: "deepseek-flash", modelProvider: "deepseek" } }
      : "ok",
  );
  await handler(event, {
    request: { method: "thread/read", params: { threadId: "deepseek-thread", includeTurns: false } },
  });
  await handler(event, {
    request: {
      method: "thread/settings/update",
      params: { threadId: "deepseek-thread", model: "deepseek-flash", reasoningEffort: "high" },
    },
  });
  assert.equal(diagnostics.providerByThreadId["deepseek-thread"], "deepseek");
  assert.equal(captured.length, 2);
  assert.equal(captured[1].request.params.reasoningEffort, "high");
  assert.equal(viewMessages.length, 0);
});

test("provider router leaves an untracked OpenAI task to Codex native model switching", () => {
  const { captured, viewMessages, handler } = installRouter({ "deepseek-flash": "deepseek" });
  handler({}, {
    request: {
      method: "thread/settings/update",
      params: { threadId: "openai-thread", model: "gpt-5.6-sol" },
    },
  });
  assert.equal(captured.length, 1);
  assert.equal(viewMessages.length, 0);
  assert.equal(captured[0].request.params.model, "gpt-5.6-sol");
});

test("provider router only holds a verified cross-provider model switch", async () => {
  const { captured, viewMessages, event, diagnostics, handler } = installRouter({ "deepseek-flash": "deepseek" });
  diagnostics.providerByThreadId["deepseek-thread"] = "deepseek";
  const intercepted = await handler(event, {
    request: {
      method: "thread/settings/update",
      params: { threadId: "deepseek-thread", model: "gpt-5.6-sol" },
    },
  });
  assert.equal(Object.keys(intercepted).length, 0);
  assert.equal(captured.length, 0);
  assert.equal(viewMessages.length, 1);
  assert.equal(viewMessages[0].message.provider, "openai");
  assert.equal(viewMessages[0].message.settings.model, "gpt-5.6-sol");

  diagnostics.providerByThreadId["same-deepseek-thread"] = "deepseek";
  handler(event, {
    request: {
      method: "thread/settings/update",
      params: { threadId: "same-deepseek-thread", model: "deepseek-flash" },
    },
  });
  assert.equal(captured.length, 1);
  assert.equal(viewMessages.length, 1);
});

test("provider router leaves provider sticky when resume or fork has no model choice", () => {
  const { captured, handler } = installRouter({ "deepseek-flash": "deepseek" });
  handler({}, {
    request: { method: "thread/resume", params: { threadId: "source-thread" } },
  });
  handler({}, {
    request: { method: "thread/fork", params: { threadId: "untracked-thread" } },
  });
  assert.equal("modelProvider" in captured[0].request.params, false);
  assert.equal("modelProvider" in captured[1].request.params, false);
});

test("provider router handles serialized messages and removes provider filtering", () => {
  const { captured, handler } = installRouter({ "deepseek-flash": "deepseek" });
  handler({}, JSON.stringify({
    request: { method: "thread/list", params: { limit: 20, modelProviders: ["openai"] } },
  }));
  const parsed = JSON.parse(captured[0]);
  assert.deepEqual(parsed.request.params.modelProviders, []);
});

test("provider router leaves ordinary turn input completely untouched", () => {
  const { captured, handler } = installRouter({ "deepseek-flash": "deepseek" });
  const input = { type: "text", text: "normal GPT turn" };
  input.self = input;
  handler({}, {
    request: { method: "turn/start", params: { threadId: "gpt-thread", input } },
  });
  assert.equal(captured.length, 1);
  assert.equal(captured[0].request.params.input, input);
  assert.equal(captured[0].request.params.input.self, input);
});

test("provider router rejects invalid provider mappings", () => {
  assert.throws(
    () => buildMainInjectionSource({ providerByModel: { "bad model": "deepseek" } }),
    /invalid/,
  );
});

test("main-process inspector installs and routes a real IPC handler", async () => {
  const port = await getFreePort();
  const fixture = new URL("./fixtures/fake-electron-main.cjs", import.meta.url);
  const child = spawn(process.execPath, [
    `--inspect=127.0.0.1:${port}`,
    fileURLToPath(fixture),
  ], { stdio: ["pipe", "pipe", "pipe"] });
  child.stdout.setEncoding("utf8");
  try {
    await waitForLine(child.stdout, (line) => line === "READY");
    const providerMap = Buffer.from(JSON.stringify({ "deepseek-v4-pro": "deepseek" })).toString("base64url");
    const result = spawnSync(process.execPath, [
      `${pluginRoot}/vendor/codex-model-picker/src/main-injector.mjs`,
      `--port=${port}`,
      `--provider-map=${providerMap}`,
      "--default-provider=openai",
    ], { encoding: "utf8", timeout: 35_000 });
    assert.equal(result.status, 0, result.stderr || result.stdout);

    const routedLine = waitForLine(child.stdout, (line) => line.startsWith("{"));
    child.stdin.write(`${JSON.stringify({ request: {
      method: "thread/start",
      params: { model: "deepseek-v4-pro" },
    } })}\n`);
    const routed = JSON.parse(await routedLine);
    assert.equal(routed.request.params.modelProvider, "deepseek");
  } finally {
    child.kill();
  }
});

test("main-process injector survives Electron becoming available after cold start", async () => {
  const port = await getFreePort();
  const fixture = new URL("./fixtures/fake-electron-main-delayed.cjs", import.meta.url);
  const child = spawn(process.execPath, [
    `--inspect=127.0.0.1:${port}`,
    fileURLToPath(fixture),
  ], { stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.setEncoding("utf8");
  try {
    await waitForLine(child.stdout, (line) => line === "READY");
    const providerMap = Buffer.from(JSON.stringify({ "deepseek-flash": "deepseek" })).toString("base64url");
    const result = spawnSync(process.execPath, [
      `${pluginRoot}/vendor/codex-model-picker/src/main-injector.mjs`,
      `--port=${port}`,
      `--provider-map=${providerMap}`,
      "--default-provider=openai",
    ], { encoding: "utf8", timeout: 35_000 });
    assert.equal(result.status, 0, result.stderr || result.stdout);
  } finally {
    child.kill();
  }
});
