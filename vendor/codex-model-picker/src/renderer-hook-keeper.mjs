import { readFile, writeFile, appendFile } from "node:fs/promises";
import { join } from "node:path";
import { createCdpClient } from "./cdp-client.mjs";
import { fetchDevToolsTargets, selectCodexAppPages } from "./devtools.mjs";
import { buildInjectionSource, HOOK_VERSION } from "./injection-source.mjs";
import { createKeeperOutageTracker } from "./keeper-lifecycle.mjs";

const port = Number(process.argv[2]);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid renderer debug port");
const localRoot = join(process.env.LOCALAPPDATA, "CodexModelPicker");
const statePath = join(localRoot, "renderer-hook-keeper.json");
const logPath = join(localRoot, "renderer-hook-keeper.log");
const catalogPath = join(process.env.USERPROFILE, ".codex", "deepseek-picker-models.json");
const catalog = JSON.parse(await readFile(catalogPath, "utf8"));
const models = catalog.models ?? [];
const catalogModels = models.map((model) => model.slug).filter(Boolean);
const additionalModels = models.filter((model) => !model.hidden).map((model) => model.slug).filter(Boolean);
if (!catalogModels.length || !additionalModels.length) throw new Error("Renderer hook keeper requires a nonempty model catalog");
const source = buildInjectionSource({ catalogModels, additionalModels });
const clients = new Map();
const outage = createKeeperOutageTracker();
let lastFailureLogAt = 0;
let hasPublished = false;

async function log(message) {
  await appendFile(logPath, `[${new Date().toISOString()}] ${message}\n`, "utf8").catch(() => {});
}
async function publish(status) {
  await writeFile(statePath, JSON.stringify({ pid: process.pid, port: status === "stopped" ? null : port, hookVersion: HOOK_VERSION, status, checkedAt: new Date().toISOString() }), "utf8");
  hasPublished = true;
}

async function attach(target) {
  const client = createCdpClient(target.webSocketDebuggerUrl);
  await client.opened;
  try {
    await client.send("Page.enable");
    await client.send("Runtime.enable");
    await client.send("Page.addScriptToEvaluateOnNewDocument", { source });
    const result = await client.send("Runtime.evaluate", {
      expression: source, awaitPromise: true, returnByValue: true,
    });
    if (result?.exceptionDetails) throw new Error(result.exceptionDetails.text || "Renderer hook evaluation failed");
    clients.set(target.id, { client, url: target.url });
    await log(`Attached hook ${HOOK_VERSION} to ${target.url}.`);
  } catch (error) {
    client.close();
    throw error;
  }
}

while (true) {
  if (hasPublished) {
    try {
      const owner = JSON.parse(await readFile(statePath, "utf8"));
      if (owner.pid !== process.pid) break;
    } catch {}
  }
  try {
    const targets = selectCodexAppPages(await fetchDevToolsTargets(port, { timeoutMs: 1200 }));
    if (!targets.length) {
      if (outage.unreachable()) break;
    } else {
      const ids = new Set(targets.map((target) => target.id));
      for (const [id, entry] of clients) {
        if (!ids.has(id)) { entry.client.close(); clients.delete(id); }
      }
      for (const target of targets) {
        const entry = clients.get(target.id);
        if (entry) {
          try { await entry.client.send("Runtime.evaluate", { expression: "true", returnByValue: true }); }
          catch { entry.client.close(); clients.delete(target.id); }
        }
        if (!clients.has(target.id)) await attach(target);
      }
      await publish("attached");
      outage.healthy();
      lastFailureLogAt = 0;
    }
  } catch (error) {
    if (!lastFailureLogAt || Date.now() - lastFailureLogAt >= 15_000) {
      await log(`Keeper scan failed: ${String(error?.message ?? error)}`);
      lastFailureLogAt = Date.now();
    }
    if (outage.unreachable()) break;
  }
  await new Promise((resolve) => setTimeout(resolve, 1500));
}
for (const entry of clients.values()) entry.client.close();
try {
  const owner = JSON.parse(await readFile(statePath, "utf8"));
  if (owner.pid === process.pid) await publish("stopped");
} catch {}
