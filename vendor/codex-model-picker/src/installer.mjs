import { execFileSync } from "node:child_process";
import {
  access,
  mkdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import {
  readJson,
  runtimeRoot,
  statePath,
} from "./config.mjs";

const projectRoot = resolve(
  fileURLToPath(new URL("..", import.meta.url)),
);
const command = process.argv[2] || "install";
const requestedShortcutName =
  process.argv
    .find((arg) => arg.startsWith("--name="))
    ?.slice("--name=".length) ||
  "Codex Model Picker";

function validateShortcutName(value) {
  const name = value.trim();
  if (
    !name ||
    name === "." ||
    name === ".." ||
    name.length > 120 ||
    /[<>:"/\\|?*\x00-\x1f]/.test(name) ||
    /[. ]$/.test(name) ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)
  ) {
    throw new Error(
      "Invalid shortcut name. Use a single Windows file name without path separators.",
    );
  }
  return name;
}

const shortcutName = validateShortcutName(requestedShortcutName);

async function findNodePath() {
  const bundledNode = join(projectRoot, "node.exe");
  try {
    await access(bundledNode);
    return bundledNode;
  } catch {
    return process.execPath;
  }
}

async function runShortcutScript(source) {
  await mkdir(runtimeRoot, { recursive: true });
  const scriptPath = join(runtimeRoot, "shortcut-installer.js");
  await writeFile(scriptPath, source, "utf8");
  try {
    execFileSync(
      "cscript.exe",
      ["//nologo", scriptPath],
      { stdio: "inherit", windowsHide: false },
    );
  } finally {
    await rm(scriptPath, { force: true });
  }
}

function jsString(value) {
  return JSON.stringify(String(value));
}

if (command === "install") {
  const nodePath = await findNodePath();
  const launcherPath = join(projectRoot, "src", "launcher.mjs");
  const state = await readJson(statePath, {});
  const iconPath = state?.appPath || nodePath;

  await runShortcutScript(`
var shell = new ActiveXObject("WScript.Shell");
var desktop = shell.SpecialFolders("Desktop");
var shortcut = shell.CreateShortcut(
  desktop + "\\\\" + ${jsString(shortcutName)} + ".lnk"
);
shortcut.TargetPath = ${jsString(nodePath)};
shortcut.Arguments = ${jsString(`"${launcherPath}"`)};
shortcut.WorkingDirectory = ${jsString(projectRoot)};
shortcut.IconLocation = ${jsString(`${iconPath},0`)};
shortcut.Description = "Launch Codex Desktop with the local model catalog visible.";
shortcut.WindowStyle = 1;
shortcut.Save();
`);

  console.log(`Installed desktop shortcut: ${shortcutName}`);
} else if (command === "uninstall") {
  await runShortcutScript(`
var shell = new ActiveXObject("WScript.Shell");
var fso = new ActiveXObject("Scripting.FileSystemObject");
var path =
  shell.SpecialFolders("Desktop") +
  "\\\\" +
  ${jsString(shortcutName)} +
  ".lnk";
if (fso.FileExists(path)) fso.DeleteFile(path, true);
`);

  console.log(`Removed desktop shortcut: ${shortcutName}`);
  console.log(`Runtime files were kept at: ${runtimeRoot}`);
} else {
  throw new Error(`Unknown installer command: ${command}`);
}
