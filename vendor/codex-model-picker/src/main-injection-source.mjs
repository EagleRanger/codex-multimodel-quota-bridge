export const PROVIDER_ROUTER_VERSION = 10;

function validateId(value, pattern, label) {
  if (typeof value !== "string" || !pattern.test(value)) {
    throw new Error(`${label} is invalid: ${String(value)}`);
  }
}

export function buildMainInjectionSource({
  providerByModel = {},
  defaultProvider = "openai",
} = {}) {
  if (
    providerByModel == null ||
    typeof providerByModel !== "object" ||
    Array.isArray(providerByModel)
  ) {
    throw new Error("providerByModel must be an object.");
  }
  validateId(defaultProvider, /^[a-z0-9][a-z0-9_-]*$/i, "defaultProvider");
  for (const [model, provider] of Object.entries(providerByModel)) {
    validateId(model, /^[a-z0-9][a-z0-9._:/-]*$/i, "model id");
    validateId(provider, /^[a-z0-9][a-z0-9_-]*$/i, "provider id");
  }

  return `(() => {
    const routerVersion = ${PROVIDER_ROUTER_VERSION};
    const providerByModel = ${JSON.stringify(providerByModel)};
    const defaultProvider = ${JSON.stringify(defaultProvider)};
    const channel = "codex_desktop:message-from-view";
    const viewChannel = "codex_desktop:message-for-view";
    const routeSignature = JSON.stringify({ providerByModel, defaultProvider });

    const diagnostics = globalThis.__CODEX_PROVIDER_ROUTER__ ?? {
      routerVersion,
      status: "waiting",
      routedThreadStarts: 0,
      routedThreadResumes: 0,
      routedThreadForks: 0,
      inferredForkModels: 0,
      switchSignals: 0,
      lastRoutedModel: null,
      lastRoutedProvider: null,
      parseFailures: 0,
      selectedModelByThreadId: {},
      providerByThreadId: {},
    };
    diagnostics.routerVersion = routerVersion;
    diagnostics.routeSignature = routeSignature;
    for (const key of [
      "routedThreadStarts",
      "routedThreadResumes",
      "routedThreadForks",
      "inferredForkModels",
      "switchSignals",
      "parseFailures",
      "quotaRequests",
      "quotaResponses",
    ]) {
      if (!Number.isFinite(diagnostics[key])) diagnostics[key] = 0;
    }
    if (
      diagnostics.selectedModelByThreadId == null ||
      typeof diagnostics.selectedModelByThreadId !== "object" ||
      Array.isArray(diagnostics.selectedModelByThreadId)
    ) {
      diagnostics.selectedModelByThreadId = {};
    }
    if (
      diagnostics.providerByThreadId == null ||
      typeof diagnostics.providerByThreadId !== "object" ||
      Array.isArray(diagnostics.providerByThreadId)
    ) {
      diagnostics.providerByThreadId = {};
    }
    globalThis.__CODEX_PROVIDER_ROUTER__ = diagnostics;

    const providerForModel = (model) =>
      Object.prototype.hasOwnProperty.call(providerByModel, model)
        ? providerByModel[model]
        : defaultProvider;

    const rememberThreadProvider = (threadId, model, provider) => {
      if (typeof threadId !== "string" || !threadId || typeof provider !== "string" || !provider) return;
      diagnostics.providerByThreadId[threadId] = provider;
      if (typeof model === "string" && model) diagnostics.selectedModelByThreadId[threadId] = model;
    };

    const rememberStartedThread = (result, route) => {
      if (!route || !result || typeof result !== "object") return;
      const threadId = result?.thread?.id ?? result?.result?.thread?.id ?? result?.id ?? "";
      rememberThreadProvider(threadId, route.model, route.provider);
    };

    const rememberThreadResult = (result, fallbackThreadId = "") => {
      if (!result || typeof result !== "object") return;
      const thread = result?.thread ?? result?.result?.thread ?? null;
      if (!thread || typeof thread !== "object") return;
      const threadId = typeof thread.id === "string" && thread.id ? thread.id : fallbackThreadId;
      const model = typeof thread.model === "string" ? thread.model : "";
      const provider =
        (typeof thread.modelProvider === "string" && thread.modelProvider) ||
        (typeof thread.model_provider_id === "string" && thread.model_provider_id) ||
        (model ? providerForModel(model) : "");
      rememberThreadProvider(threadId, model, provider);
    };

    // Only inspect the one top-level app-server request. Recursing through every
    // field in an IPC payload also walks normal turn input, which can be large
    // or cyclic in newer Codex builds and must always pass through untouched.
    const patchRequest = (request, event, control) => {
      if (request == null || typeof request !== "object") return;
      if (request.method === "thread/read" && request.params && typeof request.params === "object") {
        control.observedThreadId = typeof request.params.threadId === "string" ? request.params.threadId : "";
      }
      if (["thread/start", "thread/resume", "thread/fork"].includes(request.method) && request.params && typeof request.params === "object") {
        if (request.method === "thread/fork" && typeof request.params.model !== "string") {
          const selected = diagnostics.selectedModelByThreadId[request.params.threadId];
          if (typeof selected === "string" && selected) {
            request.params.model = selected;
            diagnostics.inferredForkModels += 1;
          }
        }
        const model = typeof request.params.model === "string" ? request.params.model : "";
        if (model) {
          request.params.modelProvider = providerForModel(model);
        } else if (request.method === "thread/start" && request.params.modelProvider == null) {
          request.params.modelProvider = defaultProvider;
        }
        if (request.method === "thread/start") diagnostics.routedThreadStarts += 1;
        if (request.method === "thread/resume") diagnostics.routedThreadResumes += 1;
        if (request.method === "thread/fork") diagnostics.routedThreadForks += 1;
        if (request.method === "thread/resume" || request.method === "thread/fork") {
          control.observedThreadId = typeof request.params.threadId === "string" ? request.params.threadId : "";
        }
        diagnostics.lastRoutedModel = model || null;
        diagnostics.lastRoutedProvider = request.params.modelProvider;
        if (request.method === "thread/start" && model) {
          control.startedThreadRoute = { model, provider: request.params.modelProvider };
        } else if ((request.method === "thread/resume" || request.method === "thread/fork") && model) {
          rememberThreadProvider(request.params.threadId, model, request.params.modelProvider);
        }
      }
      if (request.method === "thread/settings/update" && request.params && typeof request.params === "object") {
        const bypass = request.params.__codexProviderSwitchBypass === true;
        if (bypass) delete request.params.__codexProviderSwitchBypass;
        const model = typeof request.params.model === "string" ? request.params.model : "";
        const threadId = typeof request.params.threadId === "string" ? request.params.threadId : "";
        const provider = providerForModel(model);
        const sourceProvider = diagnostics.providerByThreadId[threadId] ?? null;
        const needsProviderSwitch = Boolean(
          model && threadId && !bypass &&
          (sourceProvider
            ? sourceProvider !== provider
            : provider !== defaultProvider),
        );
        if (model && threadId && (bypass || !needsProviderSwitch)) {
          rememberThreadProvider(threadId, model, provider);
        }
        if (needsProviderSwitch) {
          control.holdSettingsUpdate = true;
          diagnostics.selectedModelByThreadId[threadId] = model;
          diagnostics.lastSettingsModel = model;
          diagnostics.lastSettingsProvider = provider;
          diagnostics.lastSettingsThreadId = threadId;
          try {
            event?.sender?.send?.(viewChannel, {
              type: "codex-provider-switch-request",
              sourceThreadId: threadId,
              model,
              provider,
              settings: { ...request.params },
              routerVersion,
              requestedAt: new Date().toISOString(),
            });
            diagnostics.switchSignals += 1;
          } catch (error) {
            diagnostics.lastSwitchSignalError = String(error?.message ?? error);
          }
        }
      }
      if (request.method === "thread/list" && request.params && typeof request.params === "object") {
        request.params.modelProviders = [];
      }
    };

    const patchArgument = (value, event, control) => {
      if (typeof value !== "string") {
        const request = value?.request && typeof value.request === "object" ? value.request : value;
        patchRequest(request, event, control);
        return value;
      }
      const trimmed = value.trim();
      if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return value;
      try {
        const parsed = JSON.parse(value);
        const request = parsed?.request && typeof parsed.request === "object" ? parsed.request : parsed;
        patchRequest(request, event, control);
        return JSON.stringify(parsed);
      } catch {
        diagnostics.parseFailures += 1;
        return value;
      }
    };

    const envelopeFromArgument = (value) => {
      if (value && typeof value === "object") return value;
      if (typeof value !== "string") return null;
      try { return JSON.parse(value); } catch { return null; }
    };

    const readQuotaSnapshot = async () => {
      if (typeof globalThis.fetch !== "function") throw new Error("Main-process fetch is unavailable.");
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 22_000);
      try {
        const response = await globalThis.fetch("http://127.0.0.1:18781/api/quotas", {
          signal: controller.signal,
          headers: { Accept: "application/json" },
        });
        if (!response.ok) throw new Error("Quota service returned HTTP " + response.status);
        return await response.json();
      } finally {
        clearTimeout(timer);
      }
    };

    let ipcMain;
    try {
      const runtimeRequire = typeof require === "function"
        ? require
        : process.getBuiltinModule("module").createRequire(process.cwd() + "/codex-provider-router.cjs");
      ipcMain = runtimeRequire("electron").ipcMain;
    } catch (error) {
      diagnostics.status = "electron_unavailable";
      diagnostics.error = String(error?.message ?? error);
      return diagnostics;
    }
    const handlers = ipcMain?._invokeHandlers;
    if (!handlers || typeof handlers.get !== "function" || typeof handlers.set !== "function") {
      diagnostics.status = "handler_map_unavailable";
      diagnostics.ipcMainKeys = ipcMain ? Object.getOwnPropertyNames(ipcMain) : [];
      return diagnostics;
    }
    const current = handlers.get(channel);
    if (typeof current !== "function") {
      diagnostics.status = "handler_waiting";
      return diagnostics;
    }
    if (
      current.__codexProviderRouterVersion === routerVersion &&
      current.__codexProviderRouteSignature === routeSignature
    ) {
      diagnostics.status = "patched";
      return diagnostics;
    }

    const original = current.__codexProviderRouterOriginal ?? current;
    const wrapped = function(event, ...args) {
      const quotaEnvelope = args
        .map(envelopeFromArgument)
        .find((value) => (value?.request ?? value)?.method === "codex/quota/read");
      if (quotaEnvelope) {
        const request = quotaEnvelope.request ?? quotaEnvelope;
        diagnostics.quotaRequests += 1;
        return readQuotaSnapshot().then(
          (result) => {
            diagnostics.quotaResponses += 1;
            diagnostics.lastQuotaError = null;
            event?.sender?.send?.(viewChannel, {
              type: "mcp-response",
              message: { id: request.id, result },
            });
            return {};
          },
          (error) => {
            diagnostics.lastQuotaError = String(error?.message ?? error);
            event?.sender?.send?.(viewChannel, {
              type: "mcp-response",
              message: {
                id: request.id,
                error: { message: String(error?.message ?? error) },
              },
            });
            return {};
          },
        );
      }
      const control = { holdSettingsUpdate: false, startedThreadRoute: null, observedThreadId: "" };
      const patchedArgs = args.map((arg) => patchArgument(arg, event, control));
      if (control.holdSettingsUpdate) {
        diagnostics.heldSettingsUpdates = (diagnostics.heldSettingsUpdates ?? 0) + 1;
        // The actual provider handoff runs through the renderer. Returning a
        // synthetic pending state keeps recent Codex composers disabled after
        // the target task has already opened, so acknowledge this intercepted
        // settings mutation as a normal completed no-op.
        return Promise.resolve({});
      }
      const result = original.call(this, event, ...patchedArgs);
      if (!control.startedThreadRoute && !control.observedThreadId) return result;
      const observeResult = (value) => {
        if (control.observedThreadId) rememberThreadResult(value, control.observedThreadId);
        if (control.startedThreadRoute) rememberStartedThread(value, control.startedThreadRoute);
        return value;
      };
      if (result && typeof result.then === "function") {
        return result.then(observeResult);
      }
      return observeResult(result);
    };
    Object.defineProperties(wrapped, {
      __codexProviderRouterVersion: { value: routerVersion },
      __codexProviderRouteSignature: { value: routeSignature },
      __codexProviderRouterOriginal: { value: original },
    });
    handlers.set(channel, wrapped);
    diagnostics.status = "patched";
    diagnostics.patchedAt = new Date().toISOString();
    return diagnostics;
  })()`;
}
