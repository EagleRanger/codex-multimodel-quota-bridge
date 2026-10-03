import { execFileSync } from "node:child_process";
import { access } from "node:fs/promises";
import { extname, join, resolve } from "node:path";

const packageRoot =
  "HKEY_CURRENT_USER\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository\\Packages";
const windowsRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT ?? "C:\\Windows";
const windowsPowerShell = join(
  windowsRoot,
  "System32",
  "WindowsPowerShell",
  "v1.0",
  "powershell.exe",
);
const registryExecutable = join(windowsRoot, "System32", "reg.exe");

export function getVersionFromAppPath(appPath) {
  return (
    appPath?.match(/[\\/]OpenAI\.Codex_([^_]+)_/)?.[1] ??
    "unknown"
  );
}

export function getAppUserModelIdFromPath(appPath) {
  const publisherId = appPath?.match(
    /[\\/]OpenAI\.Codex_[^\\/]+__([^\\/]+)[\\/]/i,
  )?.[1];
  return publisherId ? `OpenAI.Codex_${publisherId}!App` : null;
}

export function expandAppPathCandidates(path) {
  if (!path) {
    return [];
  }

  if (extname(path).toLowerCase() === ".exe") {
    return [path];
  }

  return [
    join(path, "app", "ChatGPT.exe"),
    join(path, "ChatGPT.exe"),
  ];
}

async function isAccessibleFile(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function normalizePath(path) {
  return resolve(path).toLowerCase();
}

export function isLikelyCodexAppPath(appPath) {
  if (typeof appPath !== "string" || !appPath.trim()) {
    return false;
  }

  return normalizePath(appPath)
    .split(/[\\/]+/)
    .some(
      (segment) =>
        segment === "codex" || segment.startsWith("openai.codex_"),
    );
}

export function readRunningCodexProcesses(additionalAppPaths = []) {
  const acceptedPaths = new Set(
    additionalAppPaths
      .filter((path) => typeof path === "string" && path.trim())
      .flatMap(expandAppPathCandidates)
      .map(normalizePath),
  );

  try {
    const output = execFileSync(
      windowsPowerShell,
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        [
          "Get-CimInstance Win32_Process",
          "-Filter \"Name='ChatGPT.exe'\"",
          "-ErrorAction SilentlyContinue",
          "| Select-Object ProcessId,ExecutablePath,CommandLine",
          "| ConvertTo-Json -Compress",
        ].join(" "),
      ],
      { encoding: "utf8", windowsHide: true },
    ).trim();
    if (!output) {
      return [];
    }

    const parsed = JSON.parse(output);
    return (Array.isArray(parsed) ? parsed : [parsed])
      .map((process) => {
        const commandLine = process?.CommandLine || "";
        const commandPath = commandLine.match(/^\s*"([^"]+ChatGPT\.exe)"/i)?.[1] ?? "";
        return {
          ...process,
          detectedPath: typeof process?.ExecutablePath === "string" && process.ExecutablePath
            ? process.ExecutablePath
            : commandPath,
        };
      })
      .filter(
        (process) =>
          Number.isInteger(process?.ProcessId) &&
          typeof process?.detectedPath === "string" && process.detectedPath &&
          (
            isLikelyCodexAppPath(process.detectedPath) ||
            acceptedPaths.has(normalizePath(process.detectedPath))
          ) &&
          !/(?:^|\s)--type=/i.test(process.CommandLine || ""),
      )
      .map((process) => ({
        processId: process.ProcessId,
        appPath: process.detectedPath,
      }));
  } catch {
    return [];
  }
}

function readRunningAppPaths() {
  return readRunningCodexProcesses().map((process) => process.appPath);
}

function readAppxPackagePaths() {
  try {
    const output = execFileSync(
      windowsPowerShell,
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Get-AppxPackage -Name 'OpenAI.Codex' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty InstallLocation | ConvertTo-Json -Compress",
      ],
      { encoding: "utf8", windowsHide: true },
    ).trim();
    if (!output) return [];
    const parsed = JSON.parse(output);
    return (Array.isArray(parsed) ? parsed : [parsed])
      .filter((path) => typeof path === "string" && path.trim())
      .flatMap(expandAppPathCandidates);
  } catch {
    return [];
  }
}

function readRegisteredAppPaths() {
  let searchOutput;
  try {
    searchOutput = execFileSync(
      registryExecutable,
      ["query", packageRoot, "/f", "OpenAI.Codex", "/k", "/s"],
      { encoding: "utf8", windowsHide: true },
    );
  } catch {
    return [];
  }

  const packageKeys = searchOutput
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith(`${packageRoot}\\OpenAI.Codex_`))
    .sort((left, right) =>
      right.localeCompare(left, undefined, { numeric: true }),
    );
  const paths = [];

  for (const packageKey of packageKeys) {
    try {
      const packageOutput = execFileSync(
        registryExecutable,
        ["query", packageKey, "/v", "PackageRootFolder"],
        { encoding: "utf8", windowsHide: true },
      );
      const match = packageOutput.match(
        /PackageRootFolder\s+REG_SZ\s+([^\r\n]+)/,
      );
      if (match) {
        paths.push(join(match[1].trim(), "app", "ChatGPT.exe"));
      }
    } catch {
      // A stale package registration should not block other candidates.
    }
  }

  return paths;
}

function standardAppPaths() {
  return [
    process.env.LOCALAPPDATA &&
      join(process.env.LOCALAPPDATA, "Programs", "Codex", "ChatGPT.exe"),
    process.env.LOCALAPPDATA &&
      join(process.env.LOCALAPPDATA, "OpenAI", "Codex", "ChatGPT.exe"),
    process.env.ProgramFiles &&
      join(process.env.ProgramFiles, "OpenAI", "Codex", "ChatGPT.exe"),
  ].filter(Boolean);
}

export async function findCodexApp({
  configuredPath = null,
  savedPath = null,
} = {}) {
  const seen = new Set();
  const groups = [
    ["configured", () => expandAppPathCandidates(configuredPath)],
    ["running-process", readRunningAppPaths],
    ["appx-package", readAppxPackagePaths],
    ["app-registration", readRegisteredAppPaths],
    // A saved path can point at the previous WindowsApps package after an
    // in-place update. Prefer the currently registered package on cold start.
    ["saved-state", () => expandAppPathCandidates(savedPath)],
    ["standard-path", standardAppPaths],
  ];

  for (const [source, readPaths] of groups) {
    for (const appPath of readPaths()) {
      const key = appPath.toLowerCase();
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);

      if (await isAccessibleFile(appPath)) {
        return {
          appPath,
          source,
          appVersion: getVersionFromAppPath(appPath),
          appUserModelId: getAppUserModelIdFromPath(appPath),
        };
      }
    }
  }

  const configuredHint = configuredPath
    ? ` 已配置的路径不可用：${configuredPath}。`
    : "";
  throw new Error(
    `没有找到已安装的 OpenAI Codex 桌面 App。${configuredHint}可在 %LOCALAPPDATA%\\CodexModelPicker\\config.json 中设置 codexAppPath，或设置 CODEX_DESKTOP_PATH。`,
  );
}
