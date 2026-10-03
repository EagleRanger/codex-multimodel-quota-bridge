import { fetchDevToolsTargets, selectCodexTaskPage } from "./devtools.mjs";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

export async function readDesktopBootstrapFailure({ processId, startedAt, logsRoot }) {
  if (!processId || !startedAt) return null;
  const date = new Date(startedAt);
  const directories = new Set([
    [date.getFullYear(), date.getMonth() + 1, date.getDate()],
    [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()],
  ].map(parts => join(logsRoot, String(parts[0]), ...parts.slice(1).map(part => String(part).padStart(2, "0")))));
  for (const directory of directories) {
    let names;
    try { names = await readdir(directory); } catch { continue; }
    for (const name of names.filter(name => name.includes(`-${processId}-t0-`) && name.endsWith(".log"))) {
      let content;
      try { content = await readFile(join(directory, name), "utf8"); } catch { continue; }
      const lines = content.split(/\r?\n/).filter(line => line.slice(0, 24) >= startedAt);
      if (!lines.some(line => /Desktop (?:bootstrap failed to start the main app|network requirements prevented startup)/.test(line))) continue;
      const details = lines.filter(line => /fatal_error_broadcasted/.test(line)).at(-1)?.match(/errorMessage="((?:\\.|[^"\\])*)"/)?.[1];
      return `本次 Codex 桌面启动失败${details ? `：${details}` : "，请查看桌面启动日志"}。没有自动结束现有任务或再次拉起程序。`;
    }
  }
  return null;
}

export async function waitForDesktopRenderer(port, {
  timeoutMs = 60_000,
  fetchTargets = (port) => fetchDevToolsTargets(port, { timeoutMs: 1_000 }),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = Date.now,
  readFailure = async () => null,
  onProgress = () => {},
} = {}) {
  const started = now(), deadline = started + timeoutMs;
  let nextProgressAt = started;
  while (now() < deadline) {
    const failure = await readFailure();
    if (failure) throw new Error(failure);
    try {
      const page = selectCodexTaskPage(await fetchTargets(port));
      if (page) return page;
    } catch {}
    if (now() >= nextProgressAt) {
      onProgress(Math.max(1, Math.ceil((deadline - now()) / 1000)));
      nextProgressAt = now() + 5_000;
    }
    await sleep(250);
  }
  const error = new Error("Codex 界面调试连接未就绪，模型菜单尚未加载；这不等于后端模型路由未加载。请查看本次桌面启动日志。");
  error.code = "RENDERER_UNAVAILABLE";
  throw error;
}
