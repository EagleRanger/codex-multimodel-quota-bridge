export const PROVIDER_ROUTER_VERSION = 20;

function validateId(value, pattern, label) {
  if (typeof value !== "string" || !pattern.test(value)) {
    throw new Error(`${label} is invalid: ${String(value)}`);
  }
}

export function buildMainInjectionSource({
  providerByModel = {},
  defaultProvider = "openai",
  projectLoopRoots = [],
  rendererHookSource = "",
  rendererHookVersion = 0,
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
  if (!Array.isArray(projectLoopRoots)) {
    throw new Error("projectLoopRoots must be an array.");
  }
  for (const rule of projectLoopRoots) {
    if (
      rule == null || typeof rule !== "object" || Array.isArray(rule) ||
      typeof rule.cwd !== "string" || !rule.cwd.trim() ||
      (rule.titleIncludes != null && typeof rule.titleIncludes !== "string") ||
      typeof rule.projectRoot !== "string" || !rule.projectRoot.trim()
    ) {
      throw new Error("projectLoopRoots contains an invalid rule.");
    }
  }
  if (typeof rendererHookSource !== "string" || rendererHookSource.length > 2_000_000) {
    throw new Error("rendererHookSource must be a bounded string.");
  }
  if (!Number.isInteger(rendererHookVersion) || rendererHookVersion < 0) {
    throw new Error("rendererHookVersion must be a non-negative integer.");
  }

  return `(() => {
    const routerVersion = ${PROVIDER_ROUTER_VERSION};
    const providerByModel = ${JSON.stringify(providerByModel)};
    const defaultProvider = ${JSON.stringify(defaultProvider)};
    const projectLoopRoots = ${JSON.stringify(projectLoopRoots)};
    const rendererHookSource = ${JSON.stringify(rendererHookSource)};
    const rendererHookVersion = ${JSON.stringify(rendererHookVersion)};
    const channel = "codex_desktop:message-from-view";
    const viewChannel = "codex_desktop:message-for-view";
    const routeSignature = JSON.stringify({ providerByModel, defaultProvider, projectLoopRoots });

    const diagnostics = globalThis.__CODEX_PROVIDER_ROUTER__ ?? {
      routerVersion,
      status: "waiting",
      routedThreadStarts: 0,
      routedThreadResumes: 0,
      routedThreadForks: 0,
      inferredForkModels: 0,
      switchSignals: 0,
      passedThroughSettingsUpdates: 0,
      lastRoutedModel: null,
      lastRoutedProvider: null,
      parseFailures: 0,
      selectedModelByThreadId: {},
      providerByThreadId: {},
      familyProviderByThreadId: {},
    };
    diagnostics.routerVersion = routerVersion;
    diagnostics.routeSignature = routeSignature;
    for (const key of [
      "routedThreadStarts",
      "routedThreadResumes",
      "routedThreadForks",
      "inferredForkModels",
      "switchSignals",
      "passedThroughSettingsUpdates",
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
    if (
      diagnostics.familyProviderByThreadId == null ||
      typeof diagnostics.familyProviderByThreadId !== "object" ||
      Array.isArray(diagnostics.familyProviderByThreadId)
    ) {
      diagnostics.familyProviderByThreadId = {};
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
        diagnostics.familyProviderByThreadId[threadId] ||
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
      if (request.method === "turn/start" && request.params) delete request.params.__codexCapacityRecovery;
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
        const settingsKeys = Object.keys(request.params).filter(
          (key) => key !== "threadId" && key !== "__codexProviderSwitchBypass",
        );
        const isModelSelectionOnly = settingsKeys.every((key) => [
          "model",
          "reasoningEffort",
          "modelReasoningEffort",
          "effort",
          "thinking",
        ].includes(key));
        const provider = providerForModel(model);
        const sourceProvider =
          diagnostics.familyProviderByThreadId[threadId] ??
          diagnostics.providerByThreadId[threadId] ??
          null;
        const needsProviderSwitch = Boolean(
          model && threadId && !bypass &&
          (sourceProvider
            ? sourceProvider !== provider
            : provider !== defaultProvider),
        );
        if (model && threadId && (bypass || !needsProviderSwitch)) {
          rememberThreadProvider(threadId, model, provider);
        }
        // Recent desktop builds send a full settings snapshot when only the
        // model picker changes.  If that snapshot contains access fields, the
        // old pure-model check let an external model reach the OpenAI backend
        // and left the task in an unsupported-model error state.  Always
        // signal a provider switch; preserve the accompanying access update
        // by forwarding it after removing the external model field.
        if (needsProviderSwitch) {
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
          if (isModelSelectionOnly) {
            control.holdSettingsUpdate = true;
          } else {
            delete request.params.model;
            delete request.params.modelProvider;
            diagnostics.sanitizedExternalModelUpdates = (diagnostics.sanitizedExternalModelUpdates ?? 0) + 1;
          }
        } else if (model && threadId && !isModelSelectionOnly) {
          diagnostics.passedThroughSettingsUpdates += 1;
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

    const syncFamilyProviders = (params = {}) => {
      if (params.version !== 1) throw new Error("Provider-family sync version is invalid.");
      const source = params.providerByThreadId;
      if (source == null || typeof source !== "object" || Array.isArray(source)) {
        throw new Error("Provider-family sync payload is invalid.");
      }
      const allowedProviders = new Set([defaultProvider, ...Object.values(providerByModel)]);
      const entries = Object.entries(source);
      if (entries.length > 5_000) throw new Error("Provider-family sync payload is too large.");
      const normalized = {};
      for (const [threadId, provider] of entries) {
        if (
          typeof threadId !== "string" || !threadId || threadId.length > 128 ||
          typeof provider !== "string" || !allowedProviders.has(provider)
        ) {
          throw new Error("Provider-family sync contains an invalid mapping.");
        }
        normalized[threadId] = provider;
      }
      diagnostics.familyProviderByThreadId = normalized;
      for (const [threadId, provider] of Object.entries(normalized)) {
        diagnostics.providerByThreadId[threadId] = provider;
      }
      diagnostics.providerFamilySyncs = (diagnostics.providerFamilySyncs ?? 0) + 1;
      diagnostics.lastProviderFamilySyncAt = new Date().toISOString();
      diagnostics.lastProviderFamilySyncCount = entries.length;
      return { version: 1, accepted: entries.length };
    };

    const readProjectLoopHotState = async (params = {}) => {
      const cwd = typeof params.cwd === "string" ? params.cwd.trim() : "";
      if (!cwd) return { status: "unavailable", reason: "源任务没有可读取的工作目录。" };
      const threadTitle = typeof params.threadTitle === "string" ? params.threadTitle : "";
      const maxChars = Math.min(Math.max(Number(params.maxChars) || 8_000, 1_024), 8_000);
      try {
        const runtimeRequire = typeof require === "function"
          ? require
          : process.getBuiltinModule("module").createRequire(process.cwd() + "/codex-provider-router.cjs");
        const path = runtimeRequire("node:path");
        const fs = runtimeRequire("node:fs/promises");
        if (!path.isAbsolute(cwd)) {
          return { status: "unavailable", reason: "源任务工作目录不是绝对路径。" };
        }
        const matchingRoot = projectLoopRoots.find((rule) =>
          rule.cwd.toLowerCase() === cwd.toLowerCase() &&
          (!rule.titleIncludes || threadTitle.toLowerCase().includes(rule.titleIncludes.toLowerCase())),
        );
        const selectedRoot = matchingRoot?.projectRoot ?? cwd;
        if (!path.isAbsolute(selectedRoot)) {
          return { status: "unavailable", reason: "项目 Loop 根目录不是绝对路径。" };
        }
        const root = path.resolve(selectedRoot);
        const candidates = [
          { file: "STATE.md", source: ".project-reasoning/STATE.md" },
          { file: "PROJECT_LOOP.md", source: ".project-reasoning/PROJECT_LOOP.md" },
        ];
        for (const candidate of candidates) {
          const filePath = path.join(root, ".project-reasoning", candidate.file);
          try {
            const text = await fs.readFile(filePath, "utf8");
            return {
              status: "loaded",
              source: candidate.source,
              root: root === path.resolve(cwd) ? undefined : root,
              truncated: text.length > maxChars,
              content: text.slice(0, maxChars),
            };
          } catch (error) {
            if (error?.code !== "ENOENT" && error?.code !== "ENOTDIR") {
              return { status: "unavailable", reason: "读取项目 Loop 失败：" + String(error?.message ?? error) };
            }
          }
        }
        return { status: "missing", reason: "工作目录中没有 .project-reasoning/STATE.md 或 PROJECT_LOOP.md。" };
      } catch (error) {
        return { status: "unavailable", reason: "项目 Loop 读取端点不可用：" + String(error?.message ?? error) };
      }
    };

    const installRendererHookPersistence = (electronRuntime) => {
      if (!rendererHookSource || !electronRuntime?.webContents?.getAllWebContents) return;
      const persistenceKey = "__CODEX_PROVIDER_RENDERER_REINJECTOR__";
      const previous = globalThis[persistenceKey];
      if (
        previous?.rendererHookVersion === rendererHookVersion &&
        previous?.source === rendererHookSource
      ) {
        diagnostics.rendererHookPersistence = "active";
        return;
      }
      try { previous?.dispose?.(); } catch {}

      const attached = new Map();
      const isCodexDocument = (contents) => {
        try { return String(contents?.getURL?.() ?? "").startsWith("app://"); }
        catch { return false; }
      };
      const inject = (contents, reason) => {
        if (!contents || contents.isDestroyed?.() || !isCodexDocument(contents)) return;
        diagnostics.rendererHookInjectionAttempts =
          (diagnostics.rendererHookInjectionAttempts ?? 0) + 1;
        Promise.resolve(contents.executeJavaScript(rendererHookSource, true)).then(
          () => {
            diagnostics.rendererHookInjections =
              (diagnostics.rendererHookInjections ?? 0) + 1;
            diagnostics.lastRendererHookReason = reason;
            diagnostics.lastRendererHookError = null;
          },
          (error) => {
            diagnostics.lastRendererHookError = String(error?.message ?? error);
          },
        );
      };
      const attach = (contents) => {
        if (!contents || attached.has(contents)) return;
        const onLoad = () => inject(contents, "did-finish-load");
        contents.on?.("did-finish-load", onLoad);
        attached.set(contents, onLoad);
        inject(contents, "install");
      };
      const onCreated = (_event, contents) => attach(contents);
      electronRuntime.app?.on?.("web-contents-created", onCreated);
      for (const contents of electronRuntime.webContents.getAllWebContents()) attach(contents);

      globalThis[persistenceKey] = {
        rendererHookVersion,
        source: rendererHookSource,
        dispose() {
          try { electronRuntime.app?.removeListener?.("web-contents-created", onCreated); } catch {}
          for (const [contents, onLoad] of attached) {
            try { contents.removeListener?.("did-finish-load", onLoad); } catch {}
          }
          attached.clear();
        },
      };
      diagnostics.rendererHookPersistence = "active";
      diagnostics.rendererHookVersion = rendererHookVersion;
      diagnostics.rendererHookAttachedContents = attached.size;
    };

    let ipcMain;
    let electronRuntime;
    try {
      const runtimeRequire = typeof require === "function"
        ? require
        : process.getBuiltinModule("module").createRequire(process.cwd() + "/codex-provider-router.cjs");
      electronRuntime = runtimeRequire("electron");
      ipcMain = electronRuntime.ipcMain;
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
    installRendererHookPersistence(electronRuntime);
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
      // Capture only the originating window's actual turn request. Missing capture
      // (background scheduler, reload, oversized input) must never enable replay.
      for (const arg of args) {
        const envelope = envelopeFromArgument(arg);
        const request = envelope?.request ?? envelope;
        const userIntent = ["turn/start", "turn/steer", "thread/queue/add"].includes(request?.method) ||
          (request?.method === "thread/settings/update" && !request.params?.__codexProviderSwitchBypass);
        if (userIntent && request.params?.threadId) {
          const params = { ...request.params };
          const recovery = params.__codexCapacityRecovery === true;
          delete params.__codexCapacityRecovery;
          delete request.params.__codexCapacityRecovery;
          event?.sender?.send?.(viewChannel, {
            type: "codex-capacity-turn-request",
            requestId: request.id,
            model: params.model || diagnostics.selectedModelByThreadId[params.threadId] || null,
            params: JSON.stringify(params).length <= 65_536 && request.method === "turn/start"
              ? params : { threadId: params.threadId },
            recovery: recovery || request.method !== "turn/start",
          });
        }
      }
      const providerFamilyEnvelope = args
        .map(envelopeFromArgument)
        .find((value) => (value?.request ?? value)?.method === "codex/provider-families/sync");
      if (providerFamilyEnvelope) {
        const request = providerFamilyEnvelope.request ?? providerFamilyEnvelope;
        try {
          const result = syncFamilyProviders(request.params);
          event?.sender?.send?.(viewChannel, {
            type: "mcp-response",
            message: { id: request.id, result },
          });
        } catch (error) {
          diagnostics.lastProviderFamilySyncError = String(error?.message ?? error);
          event?.sender?.send?.(viewChannel, {
            type: "mcp-response",
            message: { id: request.id, error: { message: diagnostics.lastProviderFamilySyncError } },
          });
        }
        return Promise.resolve({});
      }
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
      const projectLoopEnvelope = args
        .map(envelopeFromArgument)
        .find((value) => (value?.request ?? value)?.method === "codex/project-loop/read");
      if (projectLoopEnvelope) {
        const request = projectLoopEnvelope.request ?? projectLoopEnvelope;
        diagnostics.projectLoopRequests = (diagnostics.projectLoopRequests ?? 0) + 1;
        return readProjectLoopHotState(request.params).then(
          (result) => {
            diagnostics.projectLoopResponses = (diagnostics.projectLoopResponses ?? 0) + 1;
            diagnostics.lastProjectLoopStatus = result.status;
            event?.sender?.send?.(viewChannel, {
              type: "mcp-response",
              message: { id: request.id, result },
            });
            return {};
          },
          (error) => {
            diagnostics.lastProjectLoopError = String(error?.message ?? error);
            event?.sender?.send?.(viewChannel, {
              type: "mcp-response",
              message: { id: request.id, error: { message: diagnostics.lastProjectLoopError } },
            });
            return {};
          },
        );
      }
      const control = { holdSettingsUpdate: false, startedThreadRoute: null, observedThreadId: "" };
      const patchedArgs = args.map((arg) => patchArgument(arg, event, control));
      if (control.holdSettingsUpdate) {
        diagnostics.heldSettingsUpdates = (diagnostics.heldSettingsUpdates ?? 0) + 1;
        for (const arg of args) {
          const envelope = envelopeFromArgument(arg);
          const request = envelope?.request ?? envelope;
          if (envelope?.type === "mcp-request" && request?.method === "thread/settings/update" && request.id != null) {
            event?.sender?.send?.(viewChannel, { type: "mcp-response", message: { id: request.id, result: {} } });
          }
        }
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
