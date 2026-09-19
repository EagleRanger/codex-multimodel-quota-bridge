import { access, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

export const runtimeRoot =
  process.env.CODEX_MODEL_PICKER_HOME ||
  join(process.env.LOCALAPPDATA || homedir(), "CodexModelPicker");
export const runtimeConfigPath = join(runtimeRoot, "config.json");
export const statePath = join(runtimeRoot, "state.json");
export const logPath = join(runtimeRoot, "launcher.log");

export async function readJson(path, fallback = null) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return fallback;
  }
}

export async function readConfigJson(path) {
  let content;
  try {
    content = await readFile(path, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") {
      return {};
    }
    throw new Error(`无法读取工具配置：${path}。${error.message}`);
  }

  let config;
  try {
    config = JSON.parse(content);
  } catch (error) {
    throw new Error(`工具配置不是有效 JSON：${path}。${error.message}`);
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new Error(`工具配置必须是 JSON 对象：${path}`);
  }

  return config;
}

function decodeTomlString(value) {
  const trimmed = value.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return JSON.parse(trimmed);
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1);
  }
  return null;
}

export function parseCatalogPathFromToml(content) {
  for (const line of content.split(/\r?\n/)) {
    const match = line.match(/^\s*model_catalog_json\s*=\s*(.+?)\s*$/);
    if (!match) {
      continue;
    }

    try {
      return decodeTomlString(match[1]);
    } catch {
      return null;
    }
  }

  return null;
}

async function firstExistingPath(paths) {
  for (const path of paths) {
    try {
      await access(path);
      return path;
    } catch {
      // Continue to the next conventional location.
    }
  }
  return null;
}

export function expandLocalPath(value) {
  if (typeof value !== "string" || !value.trim()) {
    return null;
  }

  let expanded = value.trim();
  expanded = expanded.replace(
    /%([^%]+)%/g,
    (match, name) => process.env[name] ?? match,
  );
  expanded = expanded.replace(
    /\$\{([^}]+)\}/g,
    (match, name) => process.env[name] ?? match,
  );
  if (expanded === "~") {
    expanded = homedir();
  } else if (expanded.startsWith("~/") || expanded.startsWith("~\\")) {
    expanded = join(homedir(), expanded.slice(2));
  }

  return expanded;
}

function uniquePaths(paths) {
  return [...new Set(paths.filter(Boolean).map((path) => resolve(path)))];
}

function readModelSlugList(value) {
  if (!Array.isArray(value)) {
    return [];
  }

  return [
    ...new Set(
      value.filter((item) => typeof item === "string" && item.trim())
        .map((item) => item.trim()),
    ),
  ];
}

export async function loadRuntimeConfig() {
  const localConfig = await readConfigJson(runtimeConfigPath);
  const configuredCodexHome = expandLocalPath(
    process.env.CODEX_HOME || localConfig.codexHome,
  );
  const codexHomes = uniquePaths([
    configuredCodexHome,
    join(homedir(), ".codex"),
  ]);
  const explicitConfigPath = expandLocalPath(
    process.env.CODEX_CONFIG_PATH || localConfig.codexConfigPath,
  );
  const configCandidates = uniquePaths([
    explicitConfigPath,
    ...codexHomes.map((home) => join(home, "config.toml")),
  ]);
  const codexConfigPath =
    explicitConfigPath ||
    (configuredCodexHome
      ? join(resolve(configuredCodexHome), "config.toml")
      : await firstExistingPath(configCandidates)) ||
    configCandidates[0];

  let catalogPath = expandLocalPath(
    process.env.CODEX_MODEL_CATALOG || localConfig.catalogPath,
  );

  if (!catalogPath) {
    try {
      const codexConfig = await readFile(codexConfigPath, "utf8");
      catalogPath = expandLocalPath(
        parseCatalogPathFromToml(codexConfig),
      );
    } catch {
      // Conventional catalog paths are checked below.
    }
  }

  if (catalogPath && !isAbsolute(catalogPath)) {
    catalogPath = resolve(dirname(codexConfigPath), catalogPath);
  }

  catalogPath ||=
    await firstExistingPath([
      ...codexHomes.map((home) => join(home, "model-catalog.json")),
      ...codexHomes.map((home) => join(home, "model_catalog.json")),
    ]);

  if (!catalogPath) {
    throw new Error(
      "没有找到 Codex 模型目录。请先在 ~/.codex/config.toml 中设置 model_catalog_json，或在本工具的 config.json 中设置 catalogPath。",
    );
  }

  return {
    catalogPath,
    codexConfigPath,
    codexHome: dirname(codexConfigPath),
    codexAppPath: expandLocalPath(
      process.env.CODEX_DESKTOP_PATH || localConfig.codexAppPath,
    ),
    expectedModels: readModelSlugList(localConfig.expectedModels),
    requireAllExpectedVisible:
      localConfig.requireAllExpectedVisible === true,
  };
}

export async function readModelCatalog(catalogPath) {
  const catalog = JSON.parse(await readFile(catalogPath, "utf8"));
  const rawModels = Array.isArray(catalog) ? catalog : catalog?.models;
  if (!Array.isArray(rawModels) || rawModels.length === 0) {
    throw new Error(`模型目录没有有效 models 数组：${catalogPath}`);
  }

  const models = rawModels.map((model) => ({
    slug: model?.slug,
    displayName: model?.display_name || model?.displayName || model?.slug,
    hidden: model?.hidden === true || model?.visibility === "hide",
  }));
  const invalidModel = models.find(
    (model) =>
      typeof model.slug !== "string" ||
      model.slug.length === 0 ||
      typeof model.displayName !== "string",
  );
  if (invalidModel) {
    throw new Error(`模型目录包含无效模型条目：${catalogPath}`);
  }
  const slugs = models.map((model) => model.slug);
  if (new Set(slugs).size !== slugs.length) {
    throw new Error(`模型目录包含重复 slug：${catalogPath}`);
  }

  return models;
}

export function selectExpectedModels(models, configuredSlugs) {
  if (!configuredSlugs.length) {
    return models.filter((model) => !model.hidden);
  }

  const expected = configuredSlugs.map((slug) => {
    const model = models.find((candidate) => candidate.slug === slug);
    if (!model) {
      throw new Error(`expectedModels 中的模型不在目录内：${slug}`);
    }
    return model;
  });

  return expected;
}
