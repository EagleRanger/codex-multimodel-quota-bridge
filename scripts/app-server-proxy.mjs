import { bindNativeTransport } from "./native-transport-lifecycle.mjs";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { resolveCodexCli } from "./codex-cli.mjs";
import { inspectModelContext } from "./model-context.mjs";
import { APP_SERVER_PROXY_VERSION, assertHeartbeatBinding, createAppServerRouter, heartbeatAutomationId, isNativeHeartbeatTurn } from "./app-server-proxy-core.mjs";

const args = process.argv.slice(2);
const isAppServer = args.includes("app-server");
const codexHome = process.env.CODEX_HOME || join(process.env.USERPROFILE, ".codex");
const routing = isAppServer
  ? JSON.parse(await readFile(join(codexHome, "desktop-model-providers.json"), "utf8"))
  : null;
const realCli = resolveCodexCli({
  preferInstalled: true,
  env: { ...process.env, CODEX_CLI_PATH: "" },
});
const child = spawn(realCli, args, {
  stdio: ["pipe", "pipe", "pipe"],
  windowsHide: true,
  env: { ...process.env, CODEX_CLI_PATH: "" },
});
let backendStopped = false;
let markSetupReady;
const setupReady = new Promise(resolve => { markSetupReady = resolve; });
let onBackendClosed = async () => {};
bindNativeTransport({ child,
  closeOnInputEnd: isAppServer,
  onStopped: () => { backendStopped = true; },
  onClosed: async result => { await setupReady; await onBackendClosed(result); },
});
child.stderr.pipe(process.stderr);

if (!isAppServer) {
  process.stdin.pipe(child.stdin);
  child.stdout.pipe(process.stdout);
  markSetupReady();
} else {
  const stateRoot = join(process.env.LOCALAPPDATA || join(process.env.USERPROFILE, "AppData", "Local"), "CodexModelPicker");
  const providerMapPath = join(stateRoot, "app-server-provider-map.json");
  await mkdir(stateRoot, { recursive: true });
  const router = createAppServerRouter({
    providerByModel: routing.model_providers ?? {},
    defaultProvider: routing.default_provider ?? "openai",
  });
  try {
    const saved = JSON.parse(await readFile(providerMapPath, "utf8"));
    const restored = router.route({ id: "restore", method: "codex/provider-families/sync", params: saved });
    if (restored.reply?.error) throw new Error(restored.reply.error.message);
  } catch (error) {
    if (error?.code !== "ENOENT") process.stderr.write(`Provider map was not restored: ${String(error?.message ?? error)}\n`);
  }
  const statePath = join(stateRoot, "app-server-proxy-state.json");
  const state = {
    version: APP_SERVER_PROXY_VERSION,
    status: "active",
    pid: process.pid,
    realCli,
    startedAt: new Date().toISOString(),
    providerIds: [routing.default_provider ?? "openai", ...new Set(Object.values(routing.model_providers ?? {}))],
  };
  const tempPath = `${statePath}.${process.pid}.tmp`;
  await writeFile(tempPath, JSON.stringify(state, null, 2), "utf8");
  await rename(tempPath, statePath);

  const pendingNative = new Set();
  const emit = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
  const reply = (id, result, error) => emit(error
    ? { id, error: { code: -32000, message: String(error?.message ?? error) } }
    : { id, result });
  let providerMapWrite = Promise.resolve();
  const resumeReads = new Map();
  let nextResumeReadId = 1;
  const backendError = () => new Error('Local Codex backend exited; completion is unconfirmed. Check the task before retrying; no request was replayed.');
  const writeNative = message => {
    if (backendStopped) { if (message.id != null) reply(message.id, null, backendError()); return; }
    if (message.id != null) pendingNative.add(message.id);
    child.stdin.write(JSON.stringify(message) + "\n");
  };
  const forwardRouted = (message) => {
    const routed = router.route(message);
    for (const notification of routed.notifications) emit(notification);
    if (routed.reply) emit(routed.reply);
    else writeNative(routed.forward);
  };
  const hydrateResume = message => new Promise((resolve, reject) => {
    if (backendStopped) { reject(backendError()); return; }
    const id = `picker-resume-read-${process.pid}-${nextResumeReadId++}`;
    const timer = setTimeout(() => {
      resumeReads.delete(id);
      reject(new Error("读取原生模型设置超时；未使用全局默认恢复任务。"));
    }, 12_000);
    resumeReads.set(id, {
      resolve(value) { clearTimeout(timer); resolve(value); },
      reject(error) { clearTimeout(timer); reject(error); },
    });
    const read = router.route({ id, method: "thread/read", params: { threadId: message.params.threadId, includeTurns: false } });
    writeNative(read.forward);
  });
  const verifyHeartbeatBinding = async message => {
    const id = heartbeatAutomationId(message);
    const content = await readFile(join(codexHome, "automations", id, "automation.toml"), "utf8");
    assertHeartbeatBinding(message, content);
  };
  async function saveProviderMap(params) {
    const temp = `${providerMapPath}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(temp, JSON.stringify(params), "utf8");
    await rename(temp, providerMapPath);
  }

  async function readProjectLoop(params = {}) {
    const cwd = typeof params.cwd === "string" ? params.cwd.trim() : "";
    if (!cwd || !isAbsolute(cwd)) return { status: "unavailable", reason: "源任务工作目录不是绝对路径。" };
    const title = typeof params.threadTitle === "string" ? params.threadTitle : "";
    const rule = (routing.project_loop_roots ?? []).find((item) =>
      String(item.cwd).toLowerCase() === cwd.toLowerCase() &&
      (!item.titleIncludes || title.toLowerCase().includes(String(item.titleIncludes).toLowerCase())));
    const rootValue = rule?.projectRoot ?? cwd;
    if (!isAbsolute(rootValue)) return { status: "unavailable", reason: "项目 Loop 根目录不是绝对路径。" };
    const root = resolve(rootValue);
    const maxChars = Math.min(Math.max(Number(params.maxChars) || 8_000, 1_024), 8_000);
    for (const file of ["STATE.md", "PROJECT_LOOP.md"]) {
      try {
        const content = await readFile(join(root, ".project-reasoning", file), "utf8");
        return {
          status: "loaded", source: `.project-reasoning/${file}`,
          root: root.toLowerCase() === resolve(cwd).toLowerCase() ? undefined : root,
          truncated: content.length > maxChars, content: content.slice(0, maxChars),
        };
      } catch (error) {
        if (error?.code !== "ENOENT" && error?.code !== "ENOTDIR") {
          return { status: "unavailable", reason: `读取项目 Loop 失败：${String(error?.message ?? error)}` };
        }
      }
    }
    return { status: "missing", reason: "工作目录中没有 .project-reasoning/STATE.md 或 PROJECT_LOOP.md。" };
  }

  createInterface({ input: child.stdout, crlfDelay: Infinity }).on("line", (line) => {
    try {
      const message = JSON.parse(line);
      pendingNative.delete(message.id);
      router.observe(message);
      // Private metadata reads are not desktop responses, and must not leak
      // into receipt matching or become duplicate user requests.
      if (String(message.id ?? "").startsWith(`picker-resume-read-${process.pid}-`)) {
        const waiter = resumeReads.get(message.id);
        resumeReads.delete(message.id);
        if (waiter) {
          if (message.error) waiter.reject(new Error(message.error.message));
          else if (!message.result?.thread) waiter.reject(new Error("原生任务设置读取没有返回任务，未恢复。"));
          else waiter.resolve(message.result);
        }
        return;
      }
    } catch {}
    process.stdout.write(`${line}\n`);
  });
  createInterface({ input: process.stdin, crlfDelay: Infinity }).on("line", (line) => {
    let message;
    try { message = JSON.parse(line); }
    catch { if (!backendStopped) child.stdin.write(`${line}\n`); return; }
    if (message.method === "codex/quota/read") {
      void fetch("http://127.0.0.1:18781/api/quotas", {
        signal: AbortSignal.timeout(22_000),
        headers: { Accept: "application/json" },
      }).then(async (response) => {
        if (!response.ok) throw new Error(`Quota service returned HTTP ${response.status}`);
        return response.json();
      }).then((result) => reply(message.id, result), (error) => reply(message.id, null, error));
      return;
    }
    if (message.method === "codex/tibo/read") {
      const tiboUrl = new URL("http://127.0.0.1:18781/api/tibo-reset-signals");
      if (message.params?.force === "1") tiboUrl.searchParams.set("force", "1");
      void fetch(tiboUrl, {
        signal: AbortSignal.timeout(18_000),
        headers: { Accept: "application/json" },
      }).then(async (response) => {
        if (!response.ok) throw new Error(`Tibo signal service returned HTTP ${response.status}`);
        return response.json();
      }).then((result) => reply(message.id, result), (error) => reply(message.id, null, error));
      return;
    }
    if (message.method === "codex/project-loop/read") {
      void readProjectLoop(message.params).then(
        (result) => reply(message.id, result),
        (error) => reply(message.id, null, error),
      );
      return;
    }
    if (message.method === "codex/model-context/read") {
      const params = message.params ?? {};
      void hydrateResume(message).then(({ thread }) => inspectModelContext({
        thread, threadId: params.threadId, model: params.model, provider: params.provider,
        codexHome, providerForModel: router.providerForModel,
      })).then(result => reply(message.id, result), error => reply(message.id, null, error));
      return;
    }
    if (message.method === "codex/provider-families/sync") {
      const routed = router.route(message);
      if (routed.reply?.error) emit(routed.reply);
      else {
        providerMapWrite = providerMapWrite.catch(() => {}).then(() => saveProviderMap(message.params));
        void providerMapWrite.then(
        () => emit(routed.reply),
        (error) => reply(message.id, null, error),
        );
      }
      return;
    }
    if (isNativeHeartbeatTurn(message)) {
      // Read both native binding and native task settings on every automatic
      // run. Check binding again after the await, then forward exactly once.
      void verifyHeartbeatBinding(message).then(() => hydrateResume(message))
        .then(async ({ thread }) => {
          const context = await inspectModelContext({ thread, threadId: message.params.threadId,
            model: thread.model, provider: thread.modelProvider, codexHome, providerForModel: router.providerForModel });
          if (context.status !== 'compatible') throw new Error('定时目标旧上下文尚未通过供应商核验；未执行。核验状态：' + context.status + '；原因：' + (context.reason ?? ('旧模型 ' + context.previousModel + ' / ' + context.previousProvider)) + '。请先通过模型切换完成原生上下文整理。');
        })
        .then(() => verifyHeartbeatBinding(message))
        .then(() => forwardRouted(message), error => reply(message.id, null, error));
      return;
    }
    if (router.needsResumeHydration(message)) {
      void hydrateResume(message).then(() => forwardRouted(message), error => reply(message.id, null, error));
      return;
    }
    forwardRouted(message);
  }).on("close", () => child.stdin.end());
  onBackendClosed = async result => {
    for (const waiter of resumeReads.values()) waiter.reject(backendError());
    resumeReads.clear();
    for (const id of pendingNative) {
      if (!String(id).startsWith('picker-resume-read-')) reply(id, null, backendError());
    }
    pendingNative.clear();
    await providerMapWrite.catch(() => {});
    const current = JSON.parse(await readFile(statePath, 'utf8'));
    if (current.pid === process.pid) {
      const temp = statePath + '.' + process.pid + '.closed.tmp';
      await writeFile(temp, JSON.stringify({ ...state, status: 'closed', exit: result, closedAt: new Date().toISOString() }, null, 2));
      await rename(temp, statePath);
    }
  };
  markSetupReady();
}
