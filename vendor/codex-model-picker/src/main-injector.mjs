import { appendFile, readFile, writeFile } from "node:fs/promises";
import { buildMainInjectionSource, PROVIDER_ROUTER_VERSION } from "./main-injection-source.mjs";
import { buildInjectionSource, HOOK_VERSION } from "./injection-source.mjs";
import { isRetryableProviderRouterStatus } from "./main-injector-policy.mjs";

const args = new Map(process.argv.slice(2).map((arg) => {
  const [key, ...valueParts] = arg.replace(/^--/, "").split("=");
  return [key, valueParts.join("=")];
}));
const port = Number(args.get("port"));
const logPath = args.get("log");
const statePath = args.get("state");
const providerByModel = args.get("provider-map")
  ? JSON.parse(Buffer.from(args.get("provider-map"), "base64url").toString("utf8"))
  : {};
const defaultProvider = args.get("default-provider") || "openai";
const projectLoopRoots = args.get("project-loop-roots")
  ? JSON.parse(Buffer.from(args.get("project-loop-roots"), "base64url").toString("utf8"))
  : [];
const catalogModelSlugs = args.get("catalog-models")
  ? JSON.parse(Buffer.from(args.get("catalog-models"), "base64url").toString("utf8"))
  : [];
const includedModelSlugs = args.get("include-models")
  ? JSON.parse(Buffer.from(args.get("include-models"), "base64url").toString("utf8"))
  : [];
const timeoutMs = 30_000;

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error(`Invalid main-process inspector port: ${args.get("port") ?? "(missing)"}`);
}

async function log(message) {
  if (logPath) await appendFile(logPath, `[${new Date().toISOString()}] ${message}\n`, "utf8");
}

async function readJson(path, fallback = null) {
  try { return JSON.parse(await readFile(path, "utf8")); } catch { return fallback; }
}

async function writeState(patch) {
  if (!statePath) return;
  const current = (await readJson(statePath, {})) ?? {};
  await writeFile(statePath, JSON.stringify({ ...current, ...patch }, null, 2), "utf8");
}

async function waitForInspectorTarget() {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`, {
        signal: AbortSignal.timeout(1_000),
      });
      if (response.ok) {
        const targets = await response.json();
        const target = Array.isArray(targets) ? targets.find((item) => item.webSocketDebuggerUrl) : null;
        if (target) return target;
      }
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out waiting for Codex main-process inspector on port ${port}: ${lastError?.message ?? "no target"}`);
}

function connectInspector(webSocketUrl) {
  const socket = new WebSocket(webSocketUrl);
  const pending = new Map();
  let nextId = 1;
  const opened = new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (!message.id || !pending.has(message.id)) return;
    const request = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) request.reject(new Error(message.error.message));
    else request.resolve(message.result);
  });
  return {
    opened,
    close: () => socket.close(),
    send(method, params = {}) {
      const id = nextId++;
      socket.send(JSON.stringify({ id, method, params }));
      return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
    },
  };
}

const rendererHookSource = buildInjectionSource({
  catalogModels: catalogModelSlugs,
  additionalModels: includedModelSlugs,
});
const source = buildMainInjectionSource({
  providerByModel,
  defaultProvider,
  projectLoopRoots,
  rendererHookSource,
  rendererHookVersion: HOOK_VERSION,
});
const target = await waitForInspectorTarget();
const inspector = connectInspector(target.webSocketDebuggerUrl);
await inspector.opened;
try {
  await inspector.send("Runtime.enable");
  const deadline = Date.now() + timeoutMs;
  let verification;
  while (Date.now() < deadline) {
    const result = await inspector.send("Runtime.evaluate", {
      expression: source,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || "main-process injection failed");
    }
    verification = result.result?.value;
    if (verification?.status === "patched") break;
    if (verification?.status && !isRetryableProviderRouterStatus(verification.status)) {
      throw new Error(`Codex main-process provider router cannot be installed: ${JSON.stringify(verification)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (verification?.status !== "patched") {
    throw new Error(`Codex main-process provider router was not verified: ${JSON.stringify(verification)}`);
  }
  await writeState({
    providerRouter: {
      status: "verified",
      routerVersion: PROVIDER_ROUTER_VERSION,
      mainInspectorPort: port,
      verifiedAt: new Date().toISOString(),
    },
  });
  await log(`Provider router verified on main-process inspector port ${port}.`);
} finally {
  inspector.close();
}
