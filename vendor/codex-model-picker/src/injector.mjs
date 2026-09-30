import {
  appendFile,
  readFile,
  writeFile,
} from "node:fs/promises";
import {
  readModelCatalog,
  selectExpectedModels,
} from "./config.mjs";
import {
  buildInjectionSource,
  HOOK_VERSION,
} from "./injection-source.mjs";
import { createCdpClient } from "./cdp-client.mjs";
import {
  fetchDevToolsTargets,
  selectCodexAppPages,
  selectCodexTaskPage,
} from "./devtools.mjs";

const args = new Map(
  process.argv.slice(2).map((arg) => {
    const [key, ...valueParts] = arg.replace(/^--/, "").split("=");
    return [key, valueParts.join("=")];
  }),
);

const port = Number(args.get("port"));
const logPath = args.get("log");
const statePath = args.get("state");
const catalogPath = args.get("catalog");
const doctorMode = args.has("doctor");
const hotListenerOk = args.has("hot-listener-ok");
const expectedModelSlugs = args.get("expected-models")
  ? JSON.parse(
      Buffer.from(args.get("expected-models"), "base64url").toString("utf8"),
  )
  : [];
const additionalModelSlugs = args.get("include-models")
  ? JSON.parse(
      Buffer.from(args.get("include-models"), "base64url").toString("utf8"),
  )
  : [];
const catalogModelSlugs = args.get("catalog-models")
  ? JSON.parse(
      Buffer.from(args.get("catalog-models"), "base64url").toString("utf8"),
    )
  : [];
const requireAllExpectedVisible = args.get("require-visible") === "true";
if (catalogModelSlugs.length === 0 || additionalModelSlugs.length === 0) {
  throw new Error("Model picker injection requires the current model catalog; refusing an empty-catalog hot update.");
}
const hookVersion = HOOK_VERSION;
const timeoutMs = 30_000;
const uiTimeoutMs = 60_000;

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error(`Invalid debug port: ${args.get("port") ?? "(missing)"}`);
}

async function log(message) {
  const line = `[${new Date().toISOString()}] ${message}\n`;
  if (logPath) {
    await appendFile(logPath, line, "utf8");
  }
}

async function readJson(path, fallback = null) {
  if (!path) {
    return fallback;
  }

  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return fallback;
  }
}

async function writeState(patch) {
  if (!statePath) {
    return;
  }

  const current = (await readJson(statePath, {})) ?? {};
  await writeFile(
    statePath,
    JSON.stringify({ ...current, ...patch }, null, 2),
    "utf8",
  );
}

async function waitForPageTarget() {
  const deadline = Date.now() + timeoutMs;
  let lastError;

  while (Date.now() < deadline) {
    try {
      const targets = await fetchDevToolsTargets(port, { timeoutMs: 1_000 });
      const page = selectCodexTaskPage(targets);
      if (page) {
        return page;
      }
    } catch (error) {
      lastError = error;
    }

    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  throw new Error(
    `Timed out waiting for Codex DevTools on port ${port}: ${lastError?.message ?? "no page target"}`,
  );
}

const injectionSource = buildInjectionSource({
  catalogModels: catalogModelSlugs,
  additionalModels: additionalModelSlugs,
});

const page = await waitForPageTarget();
await log(`Connecting to ${page.url} on port ${port}.`);

const cdp = createCdpClient(page.webSocketDebuggerUrl);
await cdp.opened;
const runtimeErrors = [];
cdp.on("Runtime.exceptionThrown", (params) => {
  const details = params?.exceptionDetails;
  runtimeErrors.push(
    details?.exception?.description ||
      details?.text ||
      "Unknown runtime exception",
  );
});
cdp.on("Log.entryAdded", (params) => {
  if (params?.entry?.level === "error") {
    runtimeErrors.push(params.entry.text);
  }
});

try {
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Log.enable");
  const previousState = await readJson(statePath, {});
  const previousScriptIdentifier =
    previousState?.override?.scriptIdentifier;
  if (previousScriptIdentifier) {
    try {
      await cdp.send("Page.removeScriptToEvaluateOnNewDocument", {
        identifier: previousScriptIdentifier,
      });
      await log(
        `Removed previous injection script ${previousScriptIdentifier}.`,
      );
    } catch (error) {
      await log(
        `Previous injection script ${previousScriptIdentifier} was already absent: ${error.message}.`,
      );
    }
  }
  const addedScript = await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
    source: injectionSource,
  });
  const scriptIdentifier = addedScript.identifier;
  await writeState({
    override: {
      hookVersion,
      scriptIdentifier,
      status: "installed",
      installedAt: new Date().toISOString(),
    },
  });
  // Reloading the whole desktop after every picker update can leave an active
  // Codex renderer unresponsive. Install the hook for future documents, then
  // apply it to the current document directly without disturbing its task UI.
  await cdp.send("Runtime.evaluate", {
    expression: injectionSource,
    awaitPromise: true,
  });

  const deadline = Date.now() + timeoutMs;
  let verification;

  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    const result = await cdp.send("Runtime.evaluate", {
      expression: `(() => {
        const statsig = globalThis.__STATSIG__;
        const clients = Object.values(statsig?.instances ?? {});
        let client = statsig?.firstInstance ?? clients[0];
        if (!client && typeof statsig?.instance === "function") {
          try { client = statsig.instance(); } catch {}
        }
        const diagnostics = globalThis.__CODEX_MODEL_PICKER_OVERRIDE__;
        if (client && diagnostics && !diagnostics.scanCompleted) {
          const configNames =
            client.getConfigList?.() ??
            client._getConfigListImpl?.() ??
            [];
          for (const configName of configNames) {
            client.getDynamicConfig?.(configName, {
              disableExposureLog: true,
            });
          }
          diagnostics.scannedConfigCount = configNames.length;
          diagnostics.scanCompleted = true;
        }
        const config = diagnostics?.configName
          ? client?.getDynamicConfig?.(diagnostics.configName)?.value ?? null
          : null;
        return {
          readyState: document.readyState,
          patched:
            client?.__codexModelPickerPatchVersion === ${hookVersion},
          status: diagnostics?.status,
          hookVersion: diagnostics?.hookVersion,
          providerSwitchListenerInstalled:
            typeof globalThis.__CODEX_PROVIDER_SWITCH_LISTENER__ === "function",
          configNames: diagnostics?.configNames ?? [],
          configName: diagnostics?.configName ?? null,
          shapeKeys: diagnostics?.shapeKeys ?? [],
          matchedEvaluations: diagnostics?.matchedEvaluations ?? 0,
          scanCompleted: diagnostics?.scanCompleted ?? false,
          scannedConfigCount: diagnostics?.scannedConfigCount ?? 0,
          originalAvailableModels:
            diagnostics?.originalAvailableModels ?? [],
          originalDefaultModel:
            diagnostics?.originalDefaultModel ?? null,
          effectiveDefaultModel:
            diagnostics?.effectiveDefaultModel ?? null,
          catalogModels: diagnostics?.catalogModels ?? [],
          additionalModels: diagnostics?.additionalModels ?? [],
          actualAddedModels: diagnostics?.actualAddedModels ?? [],
          overrideApplied: diagnostics?.overrideApplied ?? false,
          useHiddenModels: config?.use_hidden_models,
          availableModels: config?.available_models,
        };
      })()`,
      returnByValue: true,
    });
    verification = result.result?.value;

    if (
      verification?.readyState === "complete" &&
      verification?.patched === true &&
      verification?.status === "matched" &&
      verification?.configNames?.length === 1 &&
      (
        verification?.overrideApplied === false ||
        (
          verification?.useHiddenModels === false &&
          Array.isArray(verification?.availableModels) &&
          verification.availableModels.length === 0
        )
      )
    ) {
      await log(`Override verified: ${JSON.stringify(verification)}.`);
      break;
    }
    if (
      hotListenerOk &&
      verification?.readyState === "complete" &&
      verification?.hookVersion === hookVersion &&
      verification?.providerSwitchListenerInstalled === true
    ) {
      await log(`Hot listener became ready: ${JSON.stringify(verification)}.`);
      break;
    }
  }

  const fullConfigVerified = Boolean(
    verification?.status === "matched" &&
    verification?.configNames?.length === 1 &&
    (
      verification?.overrideApplied === false ||
      (
        verification?.useHiddenModels === false &&
        Array.isArray(verification?.availableModels) &&
        verification.availableModels.length === 0
      )
    )
  );
  const hotListenerVerified = Boolean(
    hotListenerOk &&
    verification?.readyState === "complete" &&
    verification?.hookVersion === hookVersion &&
    verification?.providerSwitchListenerInstalled === true
  );
  if (
    !fullConfigVerified && !hotListenerVerified
  ) {
    throw new Error(
      `Codex loaded, but the model-picker override was not verified: ${JSON.stringify(verification)}`,
    );
  }

  const compatibility = {
    hookVersion,
    scriptIdentifier,
    status: fullConfigVerified
      ? (doctorMode ? "ui_verified" : "config_verified")
      : "hot_listener_verified",
    appVersion: previousState?.appVersion ?? "unknown",
    statsigHook: "overrideAdapter.getDynamicConfigOverride",
    configName: verification.configName ?? null,
    configShapeKeys: verification.shapeKeys ?? [],
    configFingerprint: (verification.shapeKeys ?? []).join("|"),
    detectedConfigCount: verification.configNames?.length ?? 0,
    scannedConfigCount: verification.scannedConfigCount,
    originalAvailableModels: verification.originalAvailableModels ?? [],
    originalDefaultModel: verification.originalDefaultModel,
    effectiveDefaultModel: verification.effectiveDefaultModel,
    catalogModels: verification.catalogModels,
    selectedCatalogModels: verification.additionalModels ?? [],
    bypassedModels: verification.actualAddedModels ?? [],
    overrideApplied: verification.overrideApplied,
    runtimeErrors,
    verifiedAt: new Date().toISOString(),
  };
  const secondaryInstallations = [];
  for (const appPage of selectCodexAppPages(
    await fetchDevToolsTargets(port),
  ).filter((candidate) => candidate.webSocketDebuggerUrl !== page.webSocketDebuggerUrl)) {
    let secondaryCdp;
    try {
      secondaryCdp = createCdpClient(appPage.webSocketDebuggerUrl);
      await secondaryCdp.opened;
      await secondaryCdp.send("Page.enable");
      await secondaryCdp.send("Runtime.enable");
      const secondaryScript = await secondaryCdp.send(
        "Page.addScriptToEvaluateOnNewDocument",
        { source: injectionSource },
      );
      await secondaryCdp.send("Runtime.evaluate", {
        expression: injectionSource,
        awaitPromise: true,
      });
      secondaryInstallations.push({
        identifier: secondaryScript.identifier,
        targetId: appPage.id,
        url: appPage.url,
      });
      await log(`Installed hot listener on ${appPage.url}.`);
    } catch (error) {
      await log(
        `Optional Codex page ${appPage.url} stayed untouched: ${error.message}.`,
      );
    } finally {
      secondaryCdp?.close();
    }
  }
  compatibility.secondaryScriptIdentifiers = secondaryInstallations;
  compatibility.allAppPagesCovered =
    secondaryInstallations.length + 1 === selectCodexAppPages(
      await fetchDevToolsTargets(port),
    ).length;
  if (doctorMode && fullConfigVerified) {
    if (!catalogPath) {
      throw new Error("Doctor mode requires --catalog.");
    }

    const models = await readModelCatalog(catalogPath);
    const expectedModels = selectExpectedModels(
      models,
      expectedModelSlugs.length
        ? expectedModelSlugs
        : additionalModelSlugs,
    );
    const missingModels = expectedModels
      .map((model) => model.slug)
      .filter((slug) => !verification.catalogModels.includes(slug));
    if (missingModels.length) {
      throw new Error(`Catalog doctor could not find expected models: ${missingModels.join(", ")}.`);
    }

    compatibility.uiDoctor = {
      status: "catalog_verified",
      expectedModels: expectedModels.map((model) => model.slug),
      visibleModels: verification.actualAddedModels,
      requireAllExpectedVisible: false,
      verifiedAt: new Date().toISOString(),
    };
    await log(`UI doctor verified: ${JSON.stringify(compatibility.uiDoctor)}.`);
  } else if (hotListenerVerified) {
    compatibility.hotUpdate = {
      status: "listener_verified_current_page_config_preserved",
      futureDocumentScriptInstalled: true,
      verifiedAt: new Date().toISOString(),
    };
    await log(`Hot listener verified without reloading the current task: ${JSON.stringify(compatibility.hotUpdate)}.`);
  }

  await writeState({ override: compatibility });
} catch (error) {
  const currentState = await readJson(statePath, {});
  const currentIdentifier = currentState?.override?.scriptIdentifier;
  if (currentIdentifier) {
    try {
      await cdp.send("Page.removeScriptToEvaluateOnNewDocument", {
        identifier: currentIdentifier,
      });
      await log(
        `Removed failed injection script ${currentIdentifier} without reloading the current page.`,
      );
    } catch (cleanupError) {
      await log(`Failed to clean up injection: ${cleanupError.message}.`);
    }
  }
  await writeState({
    override: {
      hookVersion,
      status: "failed",
      error: error.message,
      runtimeErrors,
      failedAt: new Date().toISOString(),
    },
  });
  throw error;
} finally {
  cdp.close();
}
