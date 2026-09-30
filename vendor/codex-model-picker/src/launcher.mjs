import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  appendFile,
  mkdir,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import {
  loadRuntimeConfig,
  logPath,
  readJson,
  readModelCatalog,
  runtimeRoot,
  selectExpectedModels,
  statePath,
} from "./config.mjs";
import {
  findCodexApp,
  readRunningCodexProcesses,
} from "./app-discovery.mjs";
import { fetchDevToolsTargets } from "./devtools.mjs";
import { verifyAppServerProxy } from "./proxy-doctor.mjs";
import { HOOK_VERSION } from "./injection-source.mjs";

const scriptRoot = fileURLToPath(new URL(".", import.meta.url));
const injectorPath = join(scriptRoot, "injector.mjs");
const mainInjectorPath = join(scriptRoot, "main-injector.mjs");
const keeperPath = join(scriptRoot, "renderer-hook-keeper.mjs");
const keeperStatePath = join(runtimeRoot, "renderer-hook-keeper.json");
const passedPort = Number(
  process.argv.find((arg) => arg.startsWith("--port="))?.split("=")[1] ?? 0,
);
const passedMainPort = Number(
  process.argv.find((arg) => arg.startsWith("--main-port="))?.split("=")[1] ?? 0,
);
const noWaitOnError = process.argv.includes("--no-wait");
const doctorMode = process.argv.includes("--doctor");
const proxyMode = !process.argv.includes("--legacy-main");
const windowsRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT ?? "C:\\Windows";
const windowsPowerShell = join(
  windowsRoot,
  "System32",
  "WindowsPowerShell",
  "v1.0",
  "powershell.exe",
);

await mkdir(runtimeRoot, { recursive: true });

async function log(message) {
  await appendFile(
    logPath,
    `[${new Date().toISOString()}] ${message}\n`,
    "utf8",
  );
}

async function keepRendererHook(port) {
  const previous = await readJson(keeperStatePath, {});
  let previousAlive = false;
  try { if (Number.isInteger(previous?.pid)) { process.kill(previous.pid, 0); previousAlive = true; } } catch {}
  if (previous?.port === port && previous?.hookVersion === HOOK_VERSION &&
      previousAlive && previous?.status === "attached" &&
      Date.now() - Date.parse(previous.checkedAt ?? 0) < 10_000) return;
  const child = spawn(process.execPath, [keeperPath, String(port)], {
    detached: true, windowsHide: true, stdio: "ignore",
  });
  child.unref();
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const state = await readJson(keeperStatePath, {});
    if (state?.pid === child.pid && state?.status === "attached" && state?.hookVersion === HOOK_VERSION) {
      await log(`Renderer hook keeper attached on port ${port}, pid ${child.pid}.`);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("模型菜单的持续加载服务未就绪；启动验收未通过。请查看 renderer-hook-keeper.log。");
}

async function writeState(
  patch,
  { resetOverride = false, removeKeys = [] } = {},
) {
  const current = (await readJson(statePath, {})) ?? {};
  const next = {
    ...current,
    ...patch,
  };

  if (resetOverride) {
    delete next.override;
  }
  for (const key of removeKeys) {
    delete next[key];
  }

  await writeFile(statePath, JSON.stringify(next, null, 2), "utf8");
}

async function isDebugPortLive(port) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return false;
  }

  try {
    const targets = await fetchDevToolsTargets(port);
    return targets.some(
      (target) => target.type === "page" && target.url?.startsWith("app://"),
    );
  } catch {
    return false;
  }
}

async function isInspectorPortLive(port) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`, {
      signal: AbortSignal.timeout(1_500),
    });
    if (!response.ok) return false;
    const targets = await response.json();
    return Array.isArray(targets) && targets.some((target) => target.webSocketDebuggerUrl);
  } catch {
    return false;
  }
}

async function readLiveSavedPorts() {
  const state = await readJson(statePath, {});
  return {
    rendererPort: (await isDebugPortLive(state?.port)) ? state.port : 0,
    mainPort: (await isInspectorPortLive(state?.mainInspectorPort))
      ? state.mainInspectorPort
      : 0,
  };
}

function getCodexProcessIds(additionalAppPaths = []) {
  return new Set(
    readRunningCodexProcesses(additionalAppPaths).map((process) =>
      String(process.processId),
    ),
  );
}

function isCodexRunning(additionalAppPaths = []) {
  return getCodexProcessIds(additionalAppPaths).size > 0;
}

async function waitForCodexExit(additionalAppPaths = [], timeoutMs = 60_000) {
  if (!isCodexRunning(additionalAppPaths)) return true;
  console.log(
    "[等待] 检测到普通方式启动的 Codex。请从系统托盘完全退出；退出后本窗口会自动继续启动多模型版。",
  );
  const deadline = Date.now() + timeoutMs;
  let nextProgressAt = 0;
  while (Date.now() < deadline) {
    if (!isCodexRunning(additionalAppPaths)) return true;
    if (Date.now() >= nextProgressAt) {
      const secondsLeft = Math.max(1, Math.ceil((deadline - Date.now()) / 1000));
      console.log("[等待] Codex 仍在运行，请从系统托盘完全退出；最多再等待 " + secondsLeft + " 秒…");
      nextProgressAt = Date.now() + 5_000;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return !isCodexRunning(additionalAppPaths);
}

async function discoverRunningDebugPort(additionalAppPaths = []) {
  const processIds = getCodexProcessIds(additionalAppPaths);
  if (!processIds.size) {
    return 0;
  }

  let netstat;
  try {
    netstat = execFileSync(
      "netstat.exe",
      ["-ano", "-p", "tcp"],
      { encoding: "utf8", windowsHide: true },
    );
  } catch {
    return 0;
  }

  const candidatePorts = new Set();
  for (const line of netstat.split(/\r?\n/)) {
    const match = line.match(
      /^\s*TCP\s+(?:127\.0\.0\.1|\[::1\]):(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/i,
    );
    if (match && processIds.has(match[2])) {
      candidatePorts.add(Number(match[1]));
    }
  }

  for (const port of candidatePorts) {
    if (await isDebugPortLive(port)) {
      return port;
    }
  }

  return 0;
}

async function getFreeLoopbackPort() {
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => resolve(address.port));
    });
  });
}

function activatePackagedCodex(appUserModelId, launchArguments) {
  const activationScript = String.raw`
$source = @'
using System;
using System.Runtime.InteropServices;

[Flags]
public enum ActivateOptions { None = 0, DesignMode = 1, NoErrorUI = 2, NoSplashScreen = 4 }

[ComImport, Guid("2e941141-7f97-4756-ba1d-9decde894a3d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IApplicationActivationManager {
    [PreserveSig]
    int ActivateApplication(
        [MarshalAs(UnmanagedType.LPWStr)] string appUserModelId,
        [MarshalAs(UnmanagedType.LPWStr)] string arguments,
        ActivateOptions options,
        out uint processId);
    void ActivateForFile();
    void ActivateForProtocol();
}

[ComImport, Guid("45BA127D-10A8-46EA-8AB7-56EA9078943C")]
class ApplicationActivationManager { }

public static class PackagedAppActivator {
    public static uint Activate(string appUserModelId, string arguments) {
        var manager = (IApplicationActivationManager)new ApplicationActivationManager();
        uint processId;
        int result = manager.ActivateApplication(appUserModelId, arguments, ActivateOptions.NoErrorUI, out processId);
        Marshal.ThrowExceptionForHR(result);
        return processId;
    }
}
'@
Add-Type -TypeDefinition $source -Language CSharp
$launchedId = [PackagedAppActivator]::Activate($env:CODEX_PICKER_AUMID, $env:CODEX_PICKER_ARGUMENTS)
[Console]::Out.Write($launchedId)
`;
  const encoded = Buffer.from(activationScript, "utf16le").toString("base64");
  const result = spawnSync(
    windowsPowerShell,
    ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
    {
      encoding: "utf8",
      windowsHide: true,
      env: {
        ...process.env,
        CODEX_PICKER_AUMID: appUserModelId,
        CODEX_PICKER_ARGUMENTS: launchArguments.join(" "),
      },
    },
  );
  if (result.status !== 0) {
    const detail = result.stderr?.trim() || result.stdout?.trim() || "unknown error";
    throw new Error(`Windows 应用激活失败：${detail}`);
  }
  const processId = Number(result.stdout.trim());
  if (!Number.isInteger(processId) || processId <= 0) {
    throw new Error("Windows 应用激活成功，但没有返回有效的 Codex 进程 ID。");
  }
  return processId;
}

async function startCodex(port, mainInspectorPort, runtimeConfig) {
  const previousState = await readJson(statePath, {});
  const { appPath, appVersion, appUserModelId, source: appPathSource } =
    await findCodexApp({
      configuredPath: runtimeConfig.codexAppPath,
      savedPath: previousState?.appPath,
    });
  if (
    previousState?.appVersion &&
    previousState.appVersion !== appVersion
  ) {
    await log(
      `Codex version changed from ${previousState.appVersion} to ${appVersion}; compatibility will be re-verified.`,
    );
  }

  const launchArguments = [`--remote-debugging-port=${port}`];
  if (!proxyMode) launchArguments.push(`--inspect=127.0.0.1:${mainInspectorPort}`);
  let launchedProcessId;
  try {
    const child = spawn(appPath, launchArguments, {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();
    launchedProcessId = child.pid;
    await log("Started Codex directly so the remote-debugging arguments are retained.");
  } catch (directLaunchError) {
    if (!appUserModelId) throw directLaunchError;
    launchedProcessId = activatePackagedCodex(appUserModelId, launchArguments);
    await log("Direct Codex launch failed; used Windows package activation as a fallback.");
  }
  await writeState(
    {
      port,
      mainInspectorPort,
      routingMode: proxyMode ? "app-server-proxy" : "main-inspector",
      appPath,
      appPathSource,
      appVersion,
      appUserModelId,
      launchedProcessId,
      startedAt: new Date().toISOString(),
    },
    { resetOverride: true },
  );
  await log(proxyMode
    ? `Started Codex ${appVersion} on loopback renderer port ${port}; app-server proxy verification is pending.`
    : `Started Codex ${appVersion} on loopback renderer port ${port} and main-process inspector port ${mainInspectorPort}.`);
}

async function inject(
  port,
  runtimeConfig,
  catalogModelSlugs,
  includedModelSlugs,
) {
  const injectorArgs = [
    injectorPath,
    `--port=${port}`,
    `--log=${logPath}`,
    `--state=${statePath}`,
    `--catalog=${runtimeConfig.catalogPath}`,
    `--expected-models=${Buffer.from(
      JSON.stringify(runtimeConfig.expectedModels),
    ).toString("base64url")}`,
    `--include-models=${Buffer.from(
      JSON.stringify(includedModelSlugs),
    ).toString("base64url")}`,
    `--catalog-models=${Buffer.from(
      JSON.stringify(catalogModelSlugs),
    ).toString("base64url")}`,
    `--require-visible=${runtimeConfig.requireAllExpectedVisible}`,
  ];
  if (doctorMode) {
    injectorArgs.push("--doctor");
  }

  const result = spawnSync(
    process.execPath,
    injectorArgs,
    {
      encoding: "utf8",
      windowsHide: false,
    },
  );

  if (result.status !== 0) {
    const detail = result.stderr?.trim() || result.stdout?.trim();
    throw new Error(
      `模型选择器注入失败，退出代码：${result.status ?? "unknown"}。${detail}`,
    );
  }
}

function runMainProviderInjector(
  mainInspectorPort,
  providerRouting,
  catalogModelSlugs,
  includedModelSlugs,
) {
  const result = spawnSync(process.execPath, [
    mainInjectorPath,
    `--port=${mainInspectorPort}`,
    `--log=${logPath}`,
    `--state=${statePath}`,
    `--provider-map=${Buffer.from(JSON.stringify(providerRouting.model_providers ?? {})).toString("base64url")}`,
    `--default-provider=${providerRouting.default_provider ?? "openai"}`,
    `--project-loop-roots=${Buffer.from(JSON.stringify(providerRouting.project_loop_roots ?? [])).toString("base64url")}`,
    `--catalog-models=${Buffer.from(JSON.stringify(catalogModelSlugs)).toString("base64url")}`,
    `--include-models=${Buffer.from(JSON.stringify(includedModelSlugs)).toString("base64url")}`,
  ], {
    encoding: "utf8",
    windowsHide: true,
  });
  if (result.status !== 0) {
    const detail = result.stderr?.trim() || result.stdout?.trim();
    throw new Error(`模型供应商自动路由注入失败，退出代码：${result.status ?? "unknown"}。${detail}`);
  }
}

try {
  await log(`Node launcher started${doctorMode ? " in doctor mode" : ""}.`);
  const runtimeConfig = await loadRuntimeConfig();
  const models = await readModelCatalog(runtimeConfig.catalogPath);
  const includedModels = models.filter((model) => !model.hidden);
  if (!includedModels.length) {
    throw new Error("模型目录中没有可显示的非隐藏模型。");
  }
  const catalogModelSlugs = models.map((model) => model.slug);
  const includedModelSlugs = includedModels.map((model) => model.slug);
  const providerRouting = await readJson(
    join(runtimeConfig.codexHome, "desktop-model-providers.json"),
    { default_provider: "openai", model_providers: {} },
  );
  const expectedModelSlugs = runtimeConfig.expectedModels.length
    ? runtimeConfig.expectedModels
    : Object.keys(providerRouting.model_providers ?? {});
  selectExpectedModels(models, expectedModelSlugs);
  const effectiveRuntimeConfig = {
    ...runtimeConfig,
    expectedModels: expectedModelSlugs,
    requireAllExpectedVisible: expectedModelSlugs.length > 0,
  };
  await writeState(
    {
      codexHome: runtimeConfig.codexHome,
      codexConfigPath: runtimeConfig.codexConfigPath,
      catalogPath: runtimeConfig.catalogPath,
      codexAppPathConfigured: runtimeConfig.codexAppPath,
      selectedCatalogModels: includedModelSlugs,
      expectedModels: effectiveRuntimeConfig.expectedModels,
      requireAllExpectedVisible:
        effectiveRuntimeConfig.requireAllExpectedVisible,
    },
    {
      removeKeys: [
        "autoIncludeCatalogModels",
        "includeModels",
        "excludeModels",
      ],
    },
  );

  const currentState = await readJson(statePath, {});
  const knownAppPaths = [
    runtimeConfig.codexAppPath,
    currentState?.appPath,
  ].filter(Boolean);
  const savedPorts = await readLiveSavedPorts();
  let port = passedPort || savedPorts.rendererPort || (await discoverRunningDebugPort(knownAppPaths));
  let mainInspectorPort = passedMainPort || savedPorts.mainPort;
  if (!port) {
    if (isCodexRunning(knownAppPaths)) {
      const exited = await waitForCodexExit(knownAppPaths);
      if (!exited) {
        throw new Error(
          "等待 60 秒后，普通 Codex 仍未完全退出。本次没有强制结束它；请从系统托盘退出后再次打开多模型入口。",
        );
      }
      await log("Existing ordinary Codex exited; continuing the same multi-model launch.");
    }

    port = await getFreeLoopbackPort();
    if (!proxyMode) {
      mainInspectorPort = await getFreeLoopbackPort();
      while (mainInspectorPort === port) mainInspectorPort = await getFreeLoopbackPort();
    } else mainInspectorPort = 0;
    await startCodex(port, mainInspectorPort, runtimeConfig);
  } else {
    if (!proxyMode && !mainInspectorPort) {
      throw new Error(
        "当前 Codex 没有启用模型供应商路由接口。请先完全退出 Codex，再使用统一模型快捷方式启动。",
      );
    }
    const installedApp = await findCodexApp({
      configuredPath: runtimeConfig.codexAppPath,
      savedPath: currentState?.appPath,
    });
    await writeState({
      port,
      mainInspectorPort,
      appPath: installedApp.appPath,
      appPathSource: installedApp.source,
      appVersion: installedApp.appVersion,
      attachedAt: new Date().toISOString(),
    });
    await log(proxyMode
      ? `Attaching to Codex on renderer port ${port}; verifying app-server proxy.`
      : `Attaching to Codex on renderer port ${port} and main-process inspector port ${mainInspectorPort}.`);
  }

  if (proxyMode) {
    const providers = [providerRouting.default_provider ?? "openai", ...Object.values(providerRouting.model_providers ?? {})];
    const proxyStatus = await verifyAppServerProxy(port, [...new Set(providers)]).catch((error) => {
      throw new Error(`当前 Codex 后端尚未加载多模型路由。请完全退出 Codex 后用多模型入口重新打开；原任务不会被自动结束。详情：${error.message}`);
    });
    await writeState({ routingMode: "app-server-proxy", mainInspectorPort: null, proxyStatus });
    await log(`App-server proxy verified: version ${proxyStatus.version}, pid ${proxyStatus.pid}.`);
  } else {
    runMainProviderInjector(
      mainInspectorPort,
      providerRouting,
      catalogModelSlugs,
      includedModelSlugs,
    );
  }
  await inject(
    port,
    effectiveRuntimeConfig,
    catalogModelSlugs,
    includedModelSlugs,
  );
  await keepRendererHook(port);
  await log(
    `Model picker ${doctorMode ? "UI" : "config"} and ${proxyMode ? "app-server proxy" : "main-process router"} verified.`,
  );
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  await log(`ERROR: ${message}`);
  console.error(
    `\nCodex Model Picker 启动失败：\n${message}\n\n日志：${logPath}\n`,
  );
  process.exitCode = 1;

  if (!noWaitOnError) {
    await new Promise((resolve) => setTimeout(resolve, 15_000));
  }
}
