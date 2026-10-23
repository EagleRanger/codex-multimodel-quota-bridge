import { createCapacityRecovery } from "./capacity-recovery.mjs";
import { rebindHeartbeatAutomations } from "./automation-rebind.mjs";
import { assertPairIdentity, createSwitchReceipts } from "./switch-receipt.mjs";
import { createModelContextGate } from "./model-context-gate.mjs";
import { ownsProviderSwitch, createSwitchDispatchClaims } from "./switch-dispatch.mjs";
import { initializeTargetHistory } from "./initialization-turn.mjs";
import { describeResetTiming, describeResetOutlook } from "./reset-signal-timing.mjs";
import { describeResetCheck, createResetRefreshController, nextResetCheckDelay } from "./reset-presentation.mjs";
import { createSwitchFlow, archiveAndVerify } from "./switch-flow.mjs";
import { parseNativeOpenAIQuota } from "./openai-quota.mjs";
export const HOOK_VERSION = 127;

export function isValidQuotaProviderData(id, data) {
  const number = (value) => value !== null && value !== "" && value !== undefined && Number.isFinite(Number(value));
  if (!data || typeof data !== "object") return false;
  if (id === "openai") return number(data.remainingPercent);
  if (id === "glm") {
    return data.fiveHour && data.weekly &&
      number(data.fiveHour.remainingPercent) && number(data.weekly.remainingPercent);
  }
  return id === "deepseek" && number(data.total);
}

export function mergeQuotaSnapshots(previous, next) {
  const source = next && typeof next === "object" ? next : {};
  const merged = { ...source, schemaVersion: 3, staleProviders: [], unavailableProviders: [] };
  for (const id of ["openai", "glm", "deepseek"]) {
    if (source[id]?.ok === true && isValidQuotaProviderData(id, source[id].data)) {
      const prior = previous?.[id];
      const incomingAt = Date.parse(source[id].observedAt || source[id].data?.observedAt || "");
      const priorAt = Date.parse(prior?.observedAt || prior?.data?.observedAt || "");
      const keepNative = id === "openai" && prior?.ok && prior.source === "Codex 原生实时额度" &&
        source[id].source !== prior.source && Date.now()-priorAt < 120000;
      merged[id] = keepNative || (prior?.ok && incomingAt < priorAt) ? { ...prior } : { ...source[id], stale: source[id].stale === true };
      if (merged[id].stale) merged.staleProviders.push(id);
    } else if (previous?.[id]?.ok === true && isValidQuotaProviderData(id, previous[id].data)) {
      merged[id] = { ...previous[id], stale: true };
      merged.staleProviders.push(id);
    } else {
      merged[id] = { ok: false };
      merged.unavailableProviders.push(id);
    }
  }
  merged.delayed = merged.staleProviders.length > 0 || merged.unavailableProviders.length > 0;
  return merged;
}

export function selectAutomaticOpenAIModel(catalogModels = []) {
  const preferred = ["gpt-6.1-sol", "gpt-6-sol", "gpt-6-luna", "gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna", "gpt-5.5"];
  return preferred.find(model => catalogModels.includes(model)) ??
    catalogModels.find(model => !/^(deepseek-|glm-)/i.test(model) && !/astra/i.test(model)) ?? null;
}

export function shouldHideRetiredModelLabel(label, catalogModels = []) {
  if (typeof label !== "string" || !Array.isArray(catalogModels)) return false;
  const slug = label.trim().toLowerCase().replace(/\s+/g, "-");
  return slug.startsWith("glm-") && !catalogModels.includes(slug);
}

export function isModelPickerConfig(config) {
  const value = config?.value;
  if (
    typeof config?.name !== "string" ||
    typeof value?.use_hidden_models !== "boolean" ||
    !Array.isArray(value?.available_models) ||
    typeof value?.default_model !== "string"
  ) {
    return false;
  }

  const isModelId = (item) =>
    typeof item === "string" &&
    /^[a-z0-9][a-z0-9._:/-]*$/i.test(item);

  return (
    isModelId(value.default_model) &&
    value.available_models.every(isModelId) &&
    (
      value.available_models.length === 0 ||
      value.available_models.includes(value.default_model)
    )
  );
}

export function buildInjectionSource({
  catalogModels = [],
  additionalModels = [],
} = {}) {
  if (
    !Array.isArray(catalogModels) ||
    !Array.isArray(additionalModels) ||
    [...catalogModels, ...additionalModels].some(
      (model) =>
        typeof model !== "string" ||
        !/^[a-z0-9][a-z0-9._:/-]*$/i.test(model),
    )
  ) {
    throw new Error("additionalModels contains an invalid model slug.");
  }

  const matcherSource = isModelPickerConfig.toString();
  const retiredModelMatcherSource = shouldHideRetiredModelLabel.toString();
  const automationRebindSource = rebindHeartbeatAutomations.toString();
  return `(() => {
    const hookVersion = ${HOOK_VERSION};
    const isModelPickerConfig = ${matcherSource};
    const shouldHideRetiredModelLabel = ${retiredModelMatcherSource};
    const rebindHeartbeatAutomations = ${automationRebindSource};
    const describeResetTiming = ${describeResetTiming.toString()};
    const parseNativeOpenAIQuota = ${parseNativeOpenAIQuota.toString()};
    const describeResetOutlook = ${describeResetOutlook.toString()};
    const describeResetCheck = ${describeResetCheck.toString()};
    const createResetRefreshController = ${createResetRefreshController.toString()};
    const nextResetCheckDelay = ${nextResetCheckDelay.toString()};
    const catalogModels = ${JSON.stringify([...new Set(catalogModels)])};
    const additionalModels = ${JSON.stringify([...new Set(additionalModels)])};
    const existingDiagnostics = globalThis.__CODEX_MODEL_PICKER_OVERRIDE__;
    globalThis.__CODEX_QUOTA_WIDGET_OWNER_VERSION__ = Math.max(
      Number(globalThis.__CODEX_QUOTA_WIDGET_OWNER_VERSION__ ?? 0),
      hookVersion,
    );
    const quotaHostRemoveGuardKey = Symbol.for("codex-quota-host-remove-guard");
    if (typeof Element !== "undefined" && Element.prototype && Element.prototype[quotaHostRemoveGuardKey] !== hookVersion) {
      try {
        const originalRemove = Element.prototype.remove;
        Object.defineProperty(Element.prototype, "remove", {
          value: function quotaHostRemoveGuard() {
            if (String(this?.id ?? "").startsWith("codex-quota-widget-host")) {
              const quotaOwnerVersion = Number(globalThis.__CODEX_QUOTA_WIDGET_OWNER_VERSION__ ?? 0);
              const candidateVersion = Number(this.dataset?.hookVersion ?? 0);
              if (candidateVersion > quotaOwnerVersion) {
                const dataset = this.dataset;
                if (dataset) delete dataset.retiredByQuotaHook;
                return this;
              }
            }
            return originalRemove.call(this);
          },
          writable: true,
          configurable: true,
        });
        Element.prototype[quotaHostRemoveGuardKey] = hookVersion;
      } catch {}
    }
    const quotaSnapshotSchemaVersion = 3;
    const previousQuotaSnapshot = globalThis.__CODEX_QUOTA_LAST_SUCCESS__?.schemaVersion === quotaSnapshotSchemaVersion
      ? globalThis.__CODEX_QUOTA_LAST_SUCCESS__
      : null;
    if (existingDiagnostics?.hookVersion === hookVersion) return existingDiagnostics;
    const diagnostics = {
      hookVersion,
      status: "waiting",
      configNames: [],
      configName: null,
      shapeKeys: [],
      matchedEvaluations: 0,
      scanCompleted: false,
      scannedConfigCount: 0,
      originalAvailableModels: [],
      originalDefaultModel: null,
      effectiveDefaultModel: null,
      catalogModels,
      additionalModels,
      actualAddedModels: [],
      overrideApplied: false,
      providerSwitch: {
        status: "ready",
        attempts: 0,
        completed: 0,
        failures: 0,
        reused: 0,
        created: 0,
        lastSourceThreadId: null,
        lastTargetThreadId: null,
        lastModel: null,
        lastProvider: null,
        lastReuseError: null,
        lastError: null,
        lastProjectLoopStatus: null,
        lastProjectLoopSource: null,
        lastAcceptance: null,
        lastAutomationRebind: null,
      },
    };

    const pruneRetiredModelOptions = (root = document) => {
      const options = root?.querySelectorAll?.('[role="menuitemradio"]') ?? [];
      for (const option of options) {
        const label = (option.innerText || option.textContent || "")
          .trim()
          .split(/\\r?\\n/, 1)[0];
        if (!shouldHideRetiredModelLabel(label, catalogModels)) continue;
        option.hidden = true;
        option.style.display = "none";
        option.setAttribute("data-codex-model-picker-retired", "true");
      }
    };
    const retiredModelObserver = typeof MutationObserver === "undefined"
      ? null
      : new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (node?.nodeType === Node.ELEMENT_NODE) pruneRetiredModelOptions(node);
        }
      }
      });
    const startRetiredModelFilter = () => {
      pruneRetiredModelOptions();
      retiredModelObserver?.observe(document.documentElement, {
        childList: true,
        subtree: true,
      });
    };
    if (typeof document !== "undefined" && document.documentElement) startRetiredModelFilter();
    else if (
      typeof document !== "undefined" &&
      typeof document.addEventListener === "function"
    ) {
      document.addEventListener("DOMContentLoaded", startRetiredModelFilter, { once: true });
    }

    const providerSwitch = diagnostics.providerSwitch;
    const handoffTurnLimit = 6;
    const handoffMaxChars = 12_000;
    const handoffPacketTextBudget = 14_000;
    const projectLoopMaxChars = 8_000;
    const pendingRequests = new Map();
    const pendingNativeRequests = new Map();
    const activeSwitches = new Set();
    const suppressedSettings = new Set();
    const providerFamilyStorageKey = "codex-provider-thread-families-v1";
    let syncProviderFamilies = () => {};
    let nextRequestId = 1;

    const loadProviderFamilies = () => {
      try {
        const parsed = JSON.parse(localStorage.getItem(providerFamilyStorageKey) || "null");
        if (
          parsed?.version === 1 &&
          parsed.threadToFamily && typeof parsed.threadToFamily === "object" &&
          parsed.families && typeof parsed.families === "object"
        ) return parsed;
      } catch {}
      return { version: 1, threadToFamily: {}, families: {} };
    };

    const providerFamilies = loadProviderFamilies();
    const providerForThread = (thread) => {
      if (typeof thread?.modelProvider === "string" && thread.modelProvider) return thread.modelProvider;
      if (typeof thread?.model === "string" && /^deepseek-/i.test(thread.model)) return "deepseek";
      if (typeof thread?.model === "string" && /^glm-/i.test(thread.model)) return "zai";
      if (typeof thread?.model === "string" && catalogModels.includes(thread.model)) return "openai";
      return null;
    };
    const registeredProviderForThreadId = (threadId) => {
      if (typeof threadId !== "string" || !threadId) return null;
      const familyId = providerFamilies.threadToFamily[threadId];
      const providers = providerFamilies.families[familyId]?.providers;
      if (!providers || typeof providers !== "object") return null;
      const entry = Object.entries(providers).find(([, registeredThreadId]) =>
        registeredThreadId === threadId,
      );
      return entry?.[0] ?? null;
    };
    const authoritativeProviderForThread = (thread) =>
      registeredProviderForThreadId(thread?.id) ?? providerForThread(thread);
    const fallbackModelForProvider = (provider) => {
      if (provider === "deepseek") {
        return additionalModels.find((model) => /^deepseek-/i.test(model)) ?? "deepseek-flash";
      }
      if (provider === "zai") {
        return additionalModels.includes("glm-5.3-flash")
          ? "glm-5.3-flash"
          : additionalModels.find((model) => /^glm-/i.test(model)) ?? "glm-5.3-flash";
      }
      const fallback = (${selectAutomaticOpenAIModel.toString()})(catalogModels);
      if (!fallback) throw new Error("No automatic OpenAI fallback is available; select a model manually.");
      return fallback;
    };
    const saveProviderFamilies = () => {
      localStorage.setItem(providerFamilyStorageKey, JSON.stringify(providerFamilies));
      syncProviderFamilies();
    };
    const receipts = (${createSwitchReceipts.toString()})({ registry: providerFamilies, save: () => localStorage.setItem(providerFamilyStorageKey, JSON.stringify(providerFamilies)) });
    const checkPairIdentity = ${assertPairIdentity.toString()};

    const familyForSource = (thread) => {
      const sourceThreadId = thread.id;
      const familyId = providerFamilies.threadToFamily[sourceThreadId] || sourceThreadId;
      const family = providerFamilies.families[familyId] || { providers: {} };
      if (!family.providers || typeof family.providers !== "object") family.providers = {};
      const sourceProvider = authoritativeProviderForThread(thread);
      if (sourceProvider && family.providers[sourceProvider] && family.providers[sourceProvider] !== sourceThreadId) throw new Error("Source conflicts with an existing provider slot.");
      if (sourceProvider) family.providers[sourceProvider] = sourceThreadId;
      providerFamilies.threadToFamily[sourceThreadId] = familyId;
      providerFamilies.families[familyId] = family;
      saveProviderFamilies();
      return { familyId, family };
    };

    const registerProviderThread = (familyId, family, provider, threadId) => {
      if ((family.providers[provider] && family.providers[provider] !== threadId) || (providerFamilies.threadToFamily[threadId] && providerFamilies.threadToFamily[threadId] !== familyId)) throw new Error("Target slot belongs to another task family.");
      family.providers[provider] = threadId;
      providerFamilies.threadToFamily[threadId] = familyId;
      providerFamilies.families[familyId] = family;
      saveProviderFamilies();
    };

    const pause = (milliseconds) =>
      new Promise((resolve) => setTimeout(resolve, milliseconds));

    const showStatus = (message, failed = false, persistent = false) => {
      const render = () => {
        const previous = document.getElementById("codex-provider-switch-status");
        previous?.remove();
        const element = document.createElement("div");
        element.id = "codex-provider-switch-status";
        element.textContent = message;
        Object.assign(element.style, {
          position: "fixed",
          top: "18px",
          left: "50%",
          transform: "translateX(-50%)",
          zIndex: "2147483647",
          padding: "9px 14px",
          borderRadius: "9px",
          color: "white",
          background: failed ? "rgba(153, 27, 27, .96)" : "rgba(20, 20, 20, .94)",
          boxShadow: "0 6px 24px rgba(0,0,0,.24)",
          fontSize: "13px",
          lineHeight: "20px",
          pointerEvents: "none",
        });
        document.body?.appendChild(element);
        if (!persistent) setTimeout(() => element.remove(), failed ? 6500 : 3500);
      };
      if (document.body) render();
      else window.addEventListener("DOMContentLoaded", render, { once: true });
    };

    const sendRequest = (method, params, timeoutMs = 12_000, effect = null) =>
      new Promise((resolve, reject) => {
        const bridge = window.electronBridge;
        if (typeof bridge?.sendMessageFromView !== "function") {
          reject(new Error("Codex renderer bridge is unavailable."));
          return;
        }
        const id = "provider-switch-" + Date.now() + "-" + nextRequestId++;
        if (effect) receipts.dispatch(effect.receipt, id, effect.kind);
        const timer = setTimeout(() => {
          pendingRequests.delete(id);
          reject(new Error(method + " timed out."));
        }, timeoutMs);
        pendingRequests.set(id, {
          resolve(value) {
            clearTimeout(timer);
            resolve(value);
          },
          reject(error) {
            clearTimeout(timer);
            reject(error);
          },
        });
        Promise.resolve().then(() => bridge.sendMessageFromView({
          type: "mcp-request",
          hostId: "local",
          request: { id, method, params },
          priority: "interactive",
          source: "thread",
        })).catch(error => {
          const pending = pendingRequests.get(id);
          if (pending) { pendingRequests.delete(id); pending.reject(error); }
        });
      });

    const sendNativeRequest = (action, params, timeoutMs = 12_000) =>
      new Promise((resolve, reject) => {
        const bridge = window.electronBridge;
        if (typeof bridge?.sendMessageFromView !== "function") {
          reject(new Error("Codex native action bridge is unavailable."));
          return;
        }
        const requestId = "provider-native-" + Date.now() + "-" + nextRequestId++;
        const timer = setTimeout(() => {
          pendingNativeRequests.delete(requestId);
          reject(new Error(action + " timed out."));
        }, timeoutMs);
        pendingNativeRequests.set(requestId, {
          resolve(value) { clearTimeout(timer); resolve(value); },
          reject(error) { clearTimeout(timer); reject(error); },
        });
        Promise.resolve(bridge.sendMessageFromView({
          type: "fetch",
          requestId,
          method: "POST",
          url: "vscode://codex/" + action,
          headers: { "content-type": "application/json" },
          body: JSON.stringify(params),
        })).catch(error => {
          const pending = pendingNativeRequests.get(requestId);
          if (pending) {
            pendingNativeRequests.delete(requestId);
            pending.reject(error);
          }
        });
      });

    const listAutomations = () => sendNativeRequest("list-automations", {});
    const updateAutomation = (params) => sendNativeRequest("automation-update", params);

    const providerIdentitySnapshot = () => {
      const providerByThreadId = {};
      for (const family of Object.values(providerFamilies.families ?? {})) {
        for (const [provider, threadId] of Object.entries(family?.providers ?? {})) {
          if (typeof threadId === "string" && threadId) providerByThreadId[threadId] = provider;
        }
      }
      return providerByThreadId;
    };
    syncProviderFamilies = () => {
      void sendRequest("codex/provider-families/sync", {
        version: 1,
        providerByThreadId: providerIdentitySnapshot(),
      }, 5_000).then(
        (result) => {
          providerSwitch.lastIdentitySyncCount = result?.accepted ?? 0;
          providerSwitch.lastIdentitySyncError = null;
        },
        (error) => {
          providerSwitch.lastIdentitySyncError = String(error?.message ?? error);
        },
      );
    };

    const quotaWidgetHostId = "codex-quota-widget-host-v" + hookVersion;
    const legacyQuotaWidgetHostId = "codex-quota-widget-host";
    const quotaWidgetLayoutVersion = "sidebar-footer-v14";
    const quotaWidgetStorageKey = "codex-quota-details-open-v1";
    const quotaProviderIds = ["openai", "glm", "deepseek"];
    const quotaRetryDelayMs = 15_000;
    const isValidQuotaProviderData = ${isValidQuotaProviderData.toString()};
    const sanitizeQuotaSnapshot = (value) => {
      if (!value || typeof value !== "object") return null;
      const clean = { ...value };
      for (const id of quotaProviderIds) {
        clean[id] = value[id]?.ok === true && isValidQuotaProviderData(id, value[id].data)
          ? value[id]
          : { ok: false };
      }
      return quotaProviderIds.some((id) => clean[id]?.ok === true) ? clean : null;
    };
    let quotaRefreshTimer = null;
    let quotaRetryTimer = null;
    let openAIQuotaTimer = null;
    let openAIQuotaReading = false;
    let quotaLastGoodSnapshot = sanitizeQuotaSnapshot(previousQuotaSnapshot);
    let quotaPlacementObserver = null;
    let quotaPlacementPending = false;
    let quotaWidgetEverMounted = false;
    let quotaWidgetRendered = false;
    let quotaWidgetHost = null;

    // Earlier hot injections intentionally remain alive to keep provider
    // switching state readable. Those older closures do not know about this
    // ownership protocol, however, so their quota hosts must be removed here;
    // once disconnected, their own sync functions will not recreate them.
    const quotaHostGuardKey = Symbol.for("codex-quota-host-append-guard");
    const isOwnedQuotaHost = (candidate) =>
      candidate === quotaWidgetHost &&
      candidate?.dataset?.hookVersion === String(hookVersion);
    const installQuotaHostAppendGuard = (container) => {
      if (!container || typeof container.appendChild !== "function") return;
      if (container[quotaHostGuardKey] === hookVersion) return;
      try {
        const appendImpl = typeof Element !== "undefined" && Element.prototype?.appendChild
          ? Element.prototype.appendChild : container.appendChild;
        Object.defineProperty(container, "appendChild", {
          value: function quotaHostGuard(child, ...rest) {
            if (
              String(child?.id ?? "").startsWith("codex-quota-widget-host") &&
              (
                child !== quotaWidgetHost ||
                child?.dataset?.retiredByQuotaHook === String(hookVersion)
              )
            ) return child;
            return appendImpl.call(this, child, ...rest);
          },
          writable: true,
          configurable: true,
        });
        container[quotaHostGuardKey] = hookVersion;
      } catch {}
    };
    const purgeForeignQuotaHosts = () => {
      if (typeof document?.querySelectorAll !== "function") return;
      const quotaOwnerVersion = Number(globalThis.__CODEX_QUOTA_WIDGET_OWNER_VERSION__ ?? 0);
      if (quotaOwnerVersion > hookVersion) return;
      installQuotaHostAppendGuard(document.body);
      for (const navigation of document.querySelectorAll(".sidebar-navigation")) {
        installQuotaHostAppendGuard(navigation);
      }
      for (const hostId of [quotaWidgetHostId, legacyQuotaWidgetHostId]) {
        for (const candidate of [...document.querySelectorAll('[id^="codex-quota-widget-host"]')]) {
        if (Number(candidate?.dataset?.hookVersion ?? 0) > hookVersion) continue;
        if (isOwnedQuotaHost(candidate)) continue;
        try {
          candidate.dataset.retiredByQuotaHook = String(hookVersion);
          candidate.parentElement?.style?.removeProperty("padding-bottom");
          candidate.parentElement?.removeChild(candidate);
        } catch {}
        }
      }
      if (quotaWidgetHost && !isOwnedQuotaHost(quotaWidgetHost)) {
        quotaWidgetHost = null;
        quotaWidgetRendered = false;
      }
    };
    purgeForeignQuotaHosts();
    globalThis.__CODEX_QUOTA_LAST_SUCCESS__ = quotaLastGoodSnapshot;

    const quotaTone = (percent) => {
      if (!Number.isFinite(percent)) return "neutral";
      if (percent < 30) return "danger";
      if (percent < 60) return "warn";
      return "ok";
    };

    const getQuotaFooterMount = () => {
      if (typeof document?.querySelectorAll !== "function") return null;
      const normalizeLabel = (value) => String(value ?? "").trim().toLowerCase();
      const profileLabels = new Set([
        "打开个人资料菜单",
        "打开设置",
        "open profile menu",
        "open settings",
      ]);
      const isUsableElement = (element) => {
        if (!element?.isConnected || typeof element.getBoundingClientRect !== "function") return false;
        if (element.getAttribute("aria-hidden") === "true" || element.hasAttribute("inert")) return false;
        const style = getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        return style.display !== "none" && style.visibility !== "hidden" &&
          rect.width >= 180 && rect.height >= Math.min(560, window.innerHeight * 0.5) &&
          rect.top < window.innerHeight - 80 && rect.bottom > 80;
      };
      const profileButton = [...document.querySelectorAll("button")]
        .find((button) => profileLabels.has(normalizeLabel(button.getAttribute("aria-label"))) &&
          button?.isConnected);
      const rail = profileButton?.closest?.('nav[class*="sidebar-rail"]');
      const railSidebar = rail?.closest?.("#app-shell-sidebar");
      const railRect = rail?.getBoundingClientRect?.();
      const railStyle = rail ? getComputedStyle(rail) : null;
      const railVisible = rail && railRect && railStyle &&
        railStyle.display !== "none" && railStyle.visibility !== "hidden" &&
        railRect.width >= 24 && railRect.width <= 100 &&
        railRect.height >= Math.min(560, window.innerHeight * 0.5) &&
        railRect.top < window.innerHeight - 80 && railRect.bottom > 80;
      if (railVisible && isUsableElement(railSidebar) && railSidebar.contains(profileButton)) {
        // The new shell keeps the profile trigger in a narrow icon rail and
        // moves the conversation/project column beside it. Preserve the old
        // footer semantics by attaching to that wide column, not to the whole
        // sidebar and not inside the 52px icon rail.
        // Recent shells wrap the real relative-position navigation inside a
        // static full-sidebar wrapper. Positioning against that wrapper lets
        // the quota bar escape into the icon rail, so prefer the positioned
        // content column whenever both layers are present.
        const wideNavigation = [...document.querySelectorAll(".sidebar-navigation")]
          .filter((element) => railSidebar.contains(element) && !rail.contains(element))
          .filter((element) => {
            const rect = element.getBoundingClientRect();
            return isUsableElement(element) && rect.left >= railRect.right - 2;
          })
          .map((element) => ({
            element,
            rect: element.getBoundingClientRect(),
            position: getComputedStyle(element).position,
          }))
          .sort((a, b) =>
            Number(b.position !== "static") - Number(a.position !== "static") ||
            (a.rect.left - b.rect.left) ||
            (b.rect.bottom - a.rect.bottom)
          )[0]?.element ?? null;
        if (wideNavigation) {
          return { navigation: wideNavigation, footerHeight: 0, mode: "rail" };
        }
      }
      let navigation = profileButton?.closest?.(".sidebar-navigation");
      if (!isUsableElement(navigation)) {
        navigation = [...document.querySelectorAll(".sidebar-navigation")]
          .filter((element) => isUsableElement(element))
          .sort((a, b) => {
            const aRect = a.getBoundingClientRect();
            const bRect = b.getBoundingClientRect();
            // Prefer the left-hand shell navigation, then the one nearest the
            // window bottom. Small anchored popups were already filtered out.
            return (aRect.left - bRect.left) || (bRect.bottom - aRect.bottom);
          })[0] ?? null;
      }
      if (!navigation) return null;
      const navigationRect = navigation.getBoundingClientRect();
      let footer = profileButton && navigation.contains(profileButton) ? profileButton : null;
      if (!footer) {
        const footerCandidate = [...navigation.children]
          .filter((element) => element.id !== quotaWidgetHostId)
          .map((element) => ({ element, rect: element.getBoundingClientRect() }))
          .find(({ rect }) => rect.height >= 32 && rect.height <= 100 &&
            rect.bottom >= navigationRect.bottom - 12 && rect.bottom <= navigationRect.bottom + 4);
        footer = footerCandidate?.element ?? null;
      }
      if (!footer) return null;
      while (footer?.parentElement && footer.parentElement !== navigation) {
        const candidate = footer.parentElement;
        const rect = candidate?.getBoundingClientRect?.();
        if (!candidate || !navigation.contains(candidate) || !rect) break;
        if (rect.height >= 32 && rect.height <= 100 &&
          rect.bottom >= navigationRect.bottom - 12 && rect.bottom <= navigationRect.bottom + 4) {
          footer = candidate;
          break;
        }
        footer = candidate;
      }
      const footerHeight = footer?.getBoundingClientRect?.().height;
          return Number.isFinite(footerHeight) && footerHeight > 0 ? { navigation, footerHeight, mode: "section" } : null;
    };

    const placeQuotaWidget = () => {
      if (Number(globalThis.__CODEX_QUOTA_WIDGET_OWNER_VERSION__ ?? 0) !== hookVersion) return;
      purgeForeignQuotaHosts();
      const host = quotaWidgetHost;
      if (!host) return;
      const mount = getQuotaFooterMount();
      if (!mount) {
        // Auxiliary Codex surfaces (avatar overlay, detached window) and the
        // first shell paint have no sidebar footer. Keeping the card detached
        // avoids a floating quota bar over those windows; the placement
        // observer re-attaches it as soon as the footer mount exists.
        if (host.isConnected) {
          host.parentElement.style.removeProperty("padding-bottom");
          host.remove();
        }
        return;
      }
      if (host.parentElement !== mount.navigation) mount.navigation.appendChild(host);
      if (mount.mode === "rail") {
        host.style.cssText = "position:absolute;inset-inline:0;bottom:0;z-index:21;display:block;min-width:0;pointer-events:auto;";
      } else {
        host.style.cssText = "position:absolute;inset-inline:0;bottom:" + Math.round(mount.footerHeight + 3) + "px;z-index:21;display:block;min-width:0;pointer-events:auto;";
      }
      const hostHeight = Math.ceil(host.getBoundingClientRect().height || 36);
      mount.navigation.style.setProperty(
        "--sidebar-footer-height",
        Math.ceil(mount.footerHeight + hostHeight + (mount.mode === "rail" ? 0 : 3)) + "px",
      );
      for (const navigation of document.querySelectorAll(".sidebar-navigation")) {
        if (navigation !== mount.navigation) navigation.style.removeProperty("--sidebar-footer-height");
      }
      mount.navigation.style.removeProperty("padding-bottom");
      const nativeStyles = getComputedStyle(mount.navigation);
      const nativeToken = (name, fallback) => nativeStyles.getPropertyValue(name).trim() || fallback;
      host.style.setProperty("--quota-surface", nativeToken("--color-token-side-bar-background", "#f6f6f6"));
      host.style.setProperty("--quota-hover", nativeToken("--color-token-list-hover-background", "rgba(26, 28, 31, 0.053)"));
      host.style.setProperty("--quota-divider", nativeToken("--color-token-border-default", "rgba(26, 28, 31, 0.078)"));
      host.style.setProperty("--quota-detail-surface", nativeToken("--app-color-background-elevated-secondary-opaque", "#fff"));
      host.style.setProperty("--quota-detail-border", nativeToken("--color-token-border-heavy", "rgba(26, 28, 31, 0.117)"));
      host.dataset.dock = mount.mode === "rail" ? "footer-rail" : "footer-section";
    };

    // The card belongs to the sidebar footer only. On Codex surfaces without
    // that footer (avatar overlay, detached window) it stays detached, so it can
    // never paint as a floating bar, and no quota round trip runs there either.
    const syncQuotaWidget = () => {
      if (Number(globalThis.__CODEX_QUOTA_WIDGET_OWNER_VERSION__ ?? 0) !== hookVersion) {
        if (quotaWidgetHost?.isConnected) {
          quotaWidgetHost.parentElement.style.removeProperty("padding-bottom");
          quotaWidgetHost.remove();
          quotaWidgetHost = null;
          quotaWidgetRendered = false;
        }
        return null;
      }
      const host = ensureQuotaWidget();
      if (!host || !host.isConnected) return null;
      if (!quotaWidgetRendered) {
        // First attach after the shell paint, or after Codex dropped our node
        // while we still held no data: restore the last known numbers.
        if (quotaLastGoodSnapshot) renderQuotaWidget(cloneQuotaSnapshot(quotaLastGoodSnapshot));
        else void refreshQuotaWidget(false);
      } else {
        placeQuotaWidget();
      }
      return host;
    };

    const formatQuotaUpdateTime = (value) => {
      try {
        return new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(value));
      } catch { return "刚刚"; }
    };

    const formatQuotaResetTime = (value) => {
      if (value === null || value === undefined || value === "") return "—";
      const date = new Date(Number(value));
      if (!Number.isFinite(date.getTime())) return "—";
      try {
        return new Intl.DateTimeFormat("zh-CN", {
          month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
        }).format(date);
      } catch { return "—"; }
    };

    const formatQuotaCountdown = (value, now = Date.now()) => {
      const target = Number(value);
      const base = Number(now);
      if (!Number.isFinite(target) || !Number.isFinite(base) || target <= base) return "—";
      let remainingSeconds = Math.max(0, Math.floor((target - base) / 1000));
      const days = Math.floor(remainingSeconds / 86_400);
      remainingSeconds %= 86_400;
      const hours = Math.floor(remainingSeconds / 3_600);
      remainingSeconds %= 3_600;
      const minutes = Math.floor(remainingSeconds / 60);
      if (days > 0) return days + "d" + hours + "h";
      if (hours > 0) return hours + "h" + minutes + "m";
      return minutes > 0 ? minutes + "m" : "<1m";
    };

    const cloneQuotaSnapshot = (snapshot) => JSON.parse(JSON.stringify(snapshot ?? {}));

    const mergeQuotaSnapshots = ${mergeQuotaSnapshots.toString()};

    const clearQuotaRetryTimer = () => {
      if (!quotaRetryTimer) return;
      clearTimeout(quotaRetryTimer);
      quotaRetryTimer = null;
    };

    const scheduleQuotaRetry = () => {
      clearQuotaRetryTimer();
      quotaRetryTimer = setTimeout(() => {
        quotaRetryTimer = null;
        void refreshQuotaWidget(false);
      }, quotaRetryDelayMs);
    };

    const ensureQuotaWidget = () => {
      if (
        typeof document?.getElementById !== "function" ||
        typeof document?.createElement !== "function" ||
        !document.body
      ) return null;
      purgeForeignQuotaHosts();
      if (quotaWidgetHost?.dataset.layoutVersion === quotaWidgetLayoutVersion) {
        quotaWidgetEverMounted = true;
        placeQuotaWidget();
        return quotaWidgetHost;
      }
      quotaWidgetHost?.remove();
      quotaWidgetHost = null;
      const host = document.createElement("section");
      if (typeof host?.attachShadow !== "function" || typeof host?.setAttribute !== "function") return null;
      host.id = quotaWidgetHostId;
      host.dataset.layoutVersion = quotaWidgetLayoutVersion;
      host.dataset.hookVersion = String(hookVersion);
      host.setAttribute("aria-label", "API 额度概览");
      host.style.cssText = "display:block;min-width:0;pointer-events:auto;";
      const shadow = host.attachShadow({ mode: "open" });
      shadow.innerHTML = '<style>' +
        ':host{all:initial;color-scheme:light dark;--quota-surface:#f6f6f6;--quota-hover:rgba(26,28,31,.053);--quota-divider:rgba(26,28,31,.078);--quota-detail-surface:#fff;--quota-detail-border:rgba(26,28,31,.117);font-family:"Segoe UI Variable","Segoe UI","Microsoft YaHei UI",sans-serif}' +
        '*{box-sizing:border-box}' +
        '.panel{position:relative;margin:0;background:var(--quota-surface)}.summary{appearance:none;width:100%;min-height:36px;display:flex;align-items:center;padding:7px 16px;border:0;border-top:1px solid var(--quota-divider);border-radius:0;background:var(--quota-surface);color:#1a1c1f;cursor:pointer;text-align:left;font:inherit}.summary:hover{background:var(--quota-hover)}.summary:focus-visible{outline:2px solid #6b7cff;outline-offset:-2px}' +
        '.title{font-size:12px;font-weight:430;white-space:nowrap}.summary-values{flex:0 0 auto;display:flex;align-items:center;justify-content:flex-start;gap:12px;margin-inline:auto;color:#1a1c1f;font-size:13px;font-weight:430;font-variant-numeric:tabular-nums}.provider-summary{display:inline-flex;align-items:center;gap:5px;white-space:nowrap;min-width:0}.provider-icon{display:block;width:13px;height:13px;flex:0 0 13px;fill:currentColor;color:#1a1c1f}.provider-icon.zai{width:14px;height:14px;flex-basis:14px}.provider-icon.deepseek{color:#4d6bfe}.provider-value{font:inherit;color:#1a1c1f;letter-spacing:-.15px;font-weight:500}' +
        '.detail{display:none;position:absolute;inset-inline:8px;bottom:43px;overflow:hidden;border:1px solid var(--quota-detail-border);border-radius:24px;background:var(--quota-detail-surface);color:#1f2937;box-shadow:0 12px 30px rgba(15,23,42,.13)}.panel.open #detail,.panel.reset-open #reset-detail{display:block}' +
        '.head{min-height:40px;display:flex;align-items:center;gap:8px;padding:12px 16px 9px;border-bottom:1px solid rgba(17,24,39,.11)}.updated{font-size:10px;color:#6b7280;font-variant-numeric:tabular-nums;flex:1;text-align:right}.icon{appearance:none;width:24px;height:24px;border:0;border-radius:8px;background:transparent;color:#6b7280;cursor:pointer;font-size:16px;line-height:1}.icon:hover{background:rgba(17,24,39,.07);color:#111827}' +
        '.rows{padding:5px 16px 10px}.row{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px;align-items:center;min-height:35px;border-bottom:1px solid rgba(17,24,39,.065)}.row:last-child{border-bottom:0}.label{min-width:0;font-size:12px;color:#4b5563;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.hint{margin-left:4px;color:#9ca3af;font-size:10px}.value{font-size:14px;font-weight:650;letter-spacing:-.01em;font-variant-numeric:tabular-nums;color:#374151}.value.ok{color:#1d6b54}.value.warn{color:#9a6700}.value.danger{color:#b42318}.value.neutral{color:#6b7280}.error{padding:7px 16px 12px;color:#b42318;font-size:10px;line-height:1.35;display:none}.error.visible{display:block}' +
        '@media (prefers-color-scheme:dark){.summary{color:#eef1f5}.summary-values,.provider-value{color:#eef1f5}.provider-icon{color:#eef1f5}.provider-icon.deepseek{color:#77ace2}.detail{color:#edf0f5;box-shadow:0 10px 28px rgba(0,0,0,.34)}.head,.row{border-color:rgba(255,255,255,.09)}.updated,.label{color:#aab2bf}.hint{color:#7f8997}.icon{color:#aab2bf}.icon:hover{background:rgba(255,255,255,.09);color:#fff}.value{color:#e7eaf0}.value.ok{color:#7ed3b5}.value.warn{color:#f3c66d}.value.danger{color:#ff9b91}}' +
        '</style>' +
        '<div class="panel"><div class="detail" id="detail"><div class="head"><span class="title">API 额度</span><span class="updated" id="updated">读取中</span><button class="icon" id="refresh" title="刷新额度" aria-label="刷新额度">↻</button></div><div class="rows"><div class="row"><span class="label">OpenAI<span class="hint">周额度</span></span><strong class="value neutral" id="openai">—</strong></div><div class="row"><span class="label">GLM<span class="hint">5小时 / 周</span></span><strong class="value neutral" id="glm">—</strong></div><div class="row"><span class="label">DeepSeek<span class="hint">余额</span></span><strong class="value neutral" id="deepseek">—</strong></div></div><div class="error" id="error"></div></div><button class="summary" id="toggle" aria-expanded="false"><span class="title">API 额度</span><span class="summary-values" id="summary-values"><span class="provider-summary" title="OpenAI"><svg class="provider-icon openai" viewBox="0 0 24 24" role="img" aria-label="OpenAI"><path d="M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.066.066 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z"/></svg><strong class="provider-value" id="summary-openai">—</strong></span><span class="provider-summary" title="Z.ai GLM"><svg class="provider-icon zai" viewBox="0 0 24 24" role="img" aria-label="Z.ai"><path d="M12.105 2L9.927 4.953H.653L2.83 2h9.276zM23.254 19.048L21.078 22h-9.242l2.174-2.952h9.244zM24 2L9.264 22H0L14.736 2H24z"/></svg><strong class="provider-value" id="summary-glm">—</strong></span><span class="provider-summary" title="DeepSeek"><svg class="provider-icon deepseek" viewBox="0 0 24 24" role="img" aria-label="DeepSeek"><path d="M23.748 4.651c-.254-.124-.364.113-.512.233-.051.04-.094.09-.137.137-.372.397-.806.657-1.373.626-.829-.046-1.537.214-2.163.848-.133-.782-.575-1.248-1.247-1.548-.352-.155-.708-.311-.955-.65-.172-.24-.219-.509-.305-.774-.055-.16-.11-.323-.293-.35-.2-.031-.278.136-.356.276-.313.572-.434 1.202-.422 1.84.027 1.436.633 2.58 1.838 3.393.137.094.172.187.129.323-.082.28-.18.553-.266.833-.055.179-.137.218-.328.14a5.5 5.5 0 0 1-1.737-1.179c-.857-.828-1.631-1.743-2.597-2.46a12 12 0 0 0-.689-.47c-.985-.957.13-1.743.387-1.836.27-.098.094-.433-.778-.428-.872.003-1.67.295-2.687.685a3 3 0 0 1-.465.136 9.6 9.6 0 0 0-2.883-.101c-1.885.21-3.39 1.1-4.497 2.622C.082 8.776-.231 10.854.152 13.02c.403 2.284 1.568 4.175 3.36 5.653 1.857 1.533 3.997 2.284 6.438 2.14 1.482-.085 3.132-.284 4.994-1.86.47.234.962.328 1.78.398.629.058 1.235-.031 1.705-.129.735-.155.684-.836.418-.961-2.155-1.004-1.682-.595-2.112-.926 1.095-1.295 2.768-3.598 3.284-6.733.05-.346.115-.834.108-1.114-.004-.171.035-.238.23-.257a4.2 4.2 0 0 0 1.545-.475c1.397-.763 1.96-2.016 2.093-3.517.02-.23-.004-.467-.247-.588M11.58 18.168c-2.088-1.642-3.101-2.183-3.52-2.16-.39.024-.32.472-.234.763.09.288.207.487.371.74.114.167.192.416-.113.603-.673.416-1.842-.14-1.897-.168-1.361-.801-2.5-1.86-3.301-3.306-.775-1.393-1.225-2.888-1.299-4.482-.02-.385.094-.522.477-.592a4.7 4.7 0 0 1 1.53-.038c2.131.311 3.946 1.264 5.467 2.774.868.86 1.525 1.887 2.202 2.89.72 1.066 1.494 2.082 2.48 2.915.348.291.626.513.892.677-.802.09-2.14.109-3.055-.615zm1.001-6.44a.306.306 0 0 1 .415-.287.3.3 0 0 1 .113.074.3.3 0 0 1 .086.214c0 .17-.136.307-.308.307a.303.303 0 0 1-.306-.307m3.11 1.596c-.2.081-.4.151-.591.16a1.25 1.25 0 0 1-.798-.254c-.274-.23-.47-.358-.551-.758a1.7 1.7 0 0 1 .015-.588c.07-.327-.007-.537-.238-.727-.188-.156-.426-.199-.689-.199a.6.6 0 0 1-.254-.078.253.253 0 0 1-.114-.358 1 1 0 0 1 .192-.21c.356-.202.767-.136 1.146.016.352.144.618.408 1.001.782.392.451.462.576.685.915.176.264.336.536.446.848.066.194-.02.353-.25.45"/></svg><strong class="provider-value" id="summary-deepseek">—</strong></span></span><span class="chevron" id="chevron">⌃</span></button></div>';
      // The card is attached only by placeQuotaWidget, which requires a real
      // sidebar footer mount; document.body is never used as a fallback.
      quotaWidgetHost = host;
      shadow.getElementById("chevron")?.remove();
      const tiboStyle = document.createElement("style");
      tiboStyle.textContent =
        '.panel .detail{bottom:calc(100% + 8px)}' +
        '.tibo-signal{min-height:24px;display:flex;align-items:center;gap:6px;padding:4px 16px;background:var(--quota-surface);border-top:1px solid var(--quota-divider);font-size:13px;font-weight:430;color:#1a1c1f;font-variant-numeric:tabular-nums;line-height:1.2;overflow:hidden;white-space:nowrap}' +
        '#tibo-text{min-width:0;overflow:hidden;text-overflow:ellipsis}' +
        '.tibo-signal.active{color:#1d6b54;font-weight:430}' +
        '.tibo-signal.hint{color:#9a6700}' +
        '.tibo-signal.down{color:#6b7280;font-style:normal}' +
        '.tibo-dot{width:6px;height:6px;flex:0 0 6px;border-radius:50%;background:#9ca3af}' +
        '.tibo-signal.active .tibo-dot{background:#1d6b54}' +
        '.tibo-signal.hint .tibo-dot{background:#9a6700}' +
        '.tibo-signal.down .tibo-dot{background:#d1d5db}' +
        '.tibo-link{color:#6b7cff;font-size:13px;font-weight:430;text-decoration:none;flex:0 0 auto;margin-left:auto;cursor:pointer}' +
        '.tibo-refresh{appearance:none;width:22px;height:22px;flex:0 0 22px;display:flex;align-items:center;justify-content:center;border:0;border-radius:7px;background:transparent;color:#6b7280;cursor:pointer;font-size:14px;line-height:1}' +
        '.tibo-refresh:hover{background:rgba(26,28,31,.053);color:#111827}' +
        '.tibo-refresh:disabled{opacity:.55;cursor:default}' +
        '.tibo-link:hover{text-decoration:underline}' +
        '@media (prefers-color-scheme:dark){' +
        '.tibo-signal{color:#eef1f5;border-color:rgba(255,255,255,.09)}' +
        '.tibo-signal.active{color:#7ed3b5}' +
        '.tibo-signal.hint{color:#f3c66d}' +
        '.tibo-signal.down{color:#7f8997}' +
        '.tibo-dot{background:#7f8997}' +
        '.tibo-signal.active .tibo-dot{background:#7ed3b5}' +
        '.tibo-signal.hint .tibo-dot{background:#f3c66d}' +
        '.tibo-signal.down .tibo-dot{background:#555b63}' +
        '.tibo-refresh{color:#aab2bf}' +
        '.tibo-refresh:hover{background:rgba(255,255,255,.09);color:#fff}}';
      shadow.appendChild(tiboStyle);
      const usabilityStyle = document.createElement("style");
      usabilityStyle.textContent =
        ':host{container-type:inline-size}.detail{bottom:calc(100% + 8px);max-height:calc(100vh - 160px);overflow-y:auto}.value{font-weight:500}.row-note{color:#6b7280}.icon:disabled{opacity:.55;cursor:default}.icon:focus-visible,.tibo-refresh:focus-visible,.tibo-link:focus-visible,.source-credit:focus-visible{outline:2px solid #6b7cff;outline-offset:2px}.provider-summary[data-state="stale"]{text-decoration:underline dotted;text-underline-offset:4px}.source-credit{display:block;padding:0 16px 10px;font-size:10px;color:#6b7280;text-decoration:none}.source-credit:hover{text-decoration:underline}.source-credit[hidden]{display:none}' +
        '@container(max-width:260px){.summary{flex-direction:column;align-items:flex-start;gap:6px;padding:8px 12px}.summary-values{align-self:center;gap:8px}.tibo-signal{padding-inline:12px}.rows{padding-inline:12px}}' +
        '@media(prefers-color-scheme:dark){.row-note,.source-credit{color:#aab2bf}}';
      shadow.appendChild(usabilityStyle);
      const resetStyle = document.createElement("style");
      resetStyle.textContent =
        '.tibo-signal{cursor:pointer}.tibo-trigger{appearance:none;display:flex;align-items:center;gap:6px;flex:1;min-width:0;padding:2px 0;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}.tibo-trigger:focus-visible{outline:2px solid #6b7cff;outline-offset:2px;border-radius:3px}' +
        '.reset-detail .head{padding:12px 16px}.reset-detail .head .icon{margin-left:auto}.reset-content{padding:0 16px 14px;font-size:12px;line-height:1.5}.reset-status{margin:10px 0;color:#9a6700;font-size:12px}.reset-fields{margin:0}.reset-fields dt{color:#6b7280;font-size:11px;margin-top:10px}.reset-fields dd{margin:2px 0 0;overflow-wrap:anywhere;font-weight:430}.reset-fields .reset-estimate{font-size:16px;font-weight:500;line-height:1.4}.reset-note{color:#6b7280;margin:8px 0 12px;font-size:11px}.reset-original{margin:10px 0;padding-top:10px;border-top:1px solid var(--quota-divider);overflow-wrap:anywhere;white-space:pre-wrap;font-size:11px}.reset-actions{display:flex;align-items:center;justify-content:space-between;gap:8px;color:#6b7280;font-size:10px}.reset-actions a{color:#6b7cff;font-size:12px;text-decoration:none}.reset-actions a:hover{text-decoration:underline}.reset-detail .source-credit{font-size:10px;padding-bottom:12px}' +
        '@media(prefers-color-scheme:dark){.reset-fields dt,.reset-note,.reset-actions{color:#aab2bf}.reset-status{color:#f3c66d}}';
      shadow.appendChild(resetStyle);
      const resetDetail = document.createElement("section");
      resetDetail.id = "reset-detail";
      resetDetail.className = "detail reset-detail";
      resetDetail.setAttribute("role", "region");
      resetDetail.setAttribute("aria-label", "重置预告详情");
      resetDetail.innerHTML = '<div class="head"><span class="title">额度重置</span><button type="button" class="icon" id="reset-close" aria-label="关闭重置详情">×</button></div><div class="reset-content"><p class="reset-status" id="reset-status"></p><p id="reset-refresh-result" aria-live="polite"></p><dl class="reset-fields"><dt>消息时间 · 北京时间</dt><dd id="reset-published">—</dd><dt>原文预告时间</dt><dd id="reset-announced">—</dd><dt>预告重置时间 · 北京时间</dt><dd id="reset-deadline">—</dd><dt>到账观测 / 历史参考 · 北京时间</dt><dd class="reset-estimate" id="reset-estimate">尚未说明</dd></dl><p class="reset-note" id="reset-note"></p><p id="reset-advice"></p><details><summary>观测依据与社区反馈</summary><div id="reset-evidence"></div></details><blockquote class="reset-original" id="reset-original"></blockquote><div class="reset-actions"><a id="reset-original-link" target="_blank" rel="noopener noreferrer">查看 X 原帖</a><span id="reset-checked"></span></div></div>';
      shadow.querySelector(".panel").appendChild(resetDetail);
      const tiboBar = document.createElement("div");
      tiboBar.id = "tibo-signal";
      tiboBar.className = "tibo-signal idle";
      tiboBar.innerHTML = '<button type="button" class="tibo-trigger" id="tibo-toggle" aria-controls="reset-detail" aria-expanded="false" aria-label="查看重置预告和预计时间"><span class="tibo-dot"></span><span id="tibo-text">Tibo 信号检查中…</span></button>';
      const tiboRefresh = document.createElement("button");
      tiboRefresh.id = "tibo-refresh";
      tiboRefresh.className = "tibo-refresh";
      tiboRefresh.type = "button";
      tiboRefresh.title = "刷新 Tibo 重置信号";
      tiboRefresh.setAttribute("aria-label", "刷新 Tibo 重置信号");
      tiboRefresh.textContent = "↻";
      tiboBar.appendChild(tiboRefresh);
      const summaryButton = shadow.querySelector(".summary");
      summaryButton?.parentElement?.insertBefore(tiboBar, summaryButton);
      const appendQuotaResetNote = (valueId, noteId) => {
        const value = shadow.getElementById(valueId);
        const row = value?.closest?.(".row");
        if (!row) return;
        const note = document.createElement("span");
        note.id = noteId;
        note.className = "row-note";
        note.textContent = "—";
        note.style.cssText = "grid-column:1/-1;min-width:0;margin-top:-2px;margin-bottom:1px;font-size:10px;line-height:1.3;font-variant-numeric:tabular-nums;white-space:normal;overflow-wrap:anywhere;word-break:break-word;";
        row.appendChild(note);
      };
      appendQuotaResetNote("openai", "openai-reset");
      appendQuotaResetNote("glm", "glm-reset");
      const panel = shadow.querySelector(".panel");
      const toggle = shadow.getElementById("toggle");
      toggle.setAttribute("aria-controls", "detail");
      shadow.getElementById("detail").setAttribute("role", "region");
      shadow.getElementById("detail").setAttribute("aria-label", "API 额度明细");
      const setDetailOpen = (open) => {
        if (open) { panel.classList.remove("reset-open"); shadow.getElementById("tibo-toggle").setAttribute("aria-expanded", "false"); }
        panel.classList.toggle("open", open);
        toggle.setAttribute("aria-expanded", open ? "true" : "false");
        try { localStorage.setItem(quotaWidgetStorageKey, open ? "1" : "0"); } catch {}
      };
      const setResetOpen = (open) => {
        if (open) { setDetailOpen(false); renderTiboDetails(tiboLastPayload); }
        panel.classList.toggle("reset-open", open);
        shadow.getElementById("tibo-toggle").setAttribute("aria-expanded", open ? "true" : "false");
      };
      try { setDetailOpen(localStorage.getItem(quotaWidgetStorageKey) === "1"); } catch {}
      toggle.addEventListener("click", () => { setDetailOpen(!panel.classList.contains("open")); if (panel.classList.contains("open")) void refreshOpenAIQuota(); });
      shadow.getElementById("tibo-toggle").addEventListener("click", () => setResetOpen(!panel.classList.contains("reset-open")));
      tiboBar.addEventListener("click", event => { if (!event.target.closest("button,a")) setResetOpen(!panel.classList.contains("reset-open")); });
      shadow.getElementById("reset-close").addEventListener("click", () => { setResetOpen(false); shadow.getElementById("tibo-toggle").focus({ preventScroll: true }); });
      window.addEventListener("keyup", (event) => {
        if (!host.isConnected || (!panel.classList.contains("open") && !panel.classList.contains("reset-open")) || event.key !== "Escape") return;
        const focusWasInside = !!shadow.activeElement;
        const wasReset = panel.classList.contains("reset-open");
        setDetailOpen(false);
        setResetOpen(false);
        event.preventDefault();
        event.stopPropagation();
        if (focusWasInside) (wasReset ? shadow.getElementById("tibo-toggle") : toggle).focus({ preventScroll: true });
      }, { capture: true });
      document.addEventListener("pointerdown", (event) => {
        if (!panel.classList.contains("open") && !panel.classList.contains("reset-open")) return;
        const eventPath = typeof event?.composedPath === "function" ? event.composedPath() : [];
        if (eventPath.includes(host)) return;
        setDetailOpen(false);
        setResetOpen(false);
      }, { capture: true });
      shadow.getElementById("refresh").addEventListener("click", () => refreshQuotaWidget(true));
      shadow.getElementById("tibo-refresh").addEventListener("click", () => refreshTiboSignal(true));
      placeQuotaWidget();
      quotaWidgetEverMounted = true;
      return host;
    };

    const updateQuotaWidgetValue = (shadow, id, text, percent) => {
      const element = shadow.getElementById(id);
      element.textContent = text;
      element.className = "value " + quotaTone(percent);
    };

    const renderQuotaWidget = (snapshot) => {
      const host = ensureQuotaWidget();
      if (!host) return;
      const shadow = host.shadowRoot;
      const error = shadow.getElementById("error");
      const problems = [];
      if (snapshot?.openai?.ok) {
        const remaining = Number(snapshot.openai.data?.remainingPercent);
        shadow.getElementById("openai-reset").textContent = "周重置 " + formatQuotaCountdown(snapshot.openai.data?.resetsAt) + " · " + formatQuotaResetTime(snapshot.openai.data?.resetsAt);
        updateQuotaWidgetValue(shadow, "openai", Number.isFinite(remaining) ? Math.round(remaining) + "%" : "—", remaining);
        shadow.getElementById("summary-openai").textContent = Number.isFinite(remaining) ? Math.round(remaining) + "%" : "—";
      } else {
        updateQuotaWidgetValue(shadow, "openai", "暂不可读", NaN);
        shadow.getElementById("openai-reset").textContent = "—";
        shadow.getElementById("summary-openai").textContent = "—";
        problems.push("OpenAI");
      }
      if (snapshot?.glm?.ok) {
        const fiveHour = Number(snapshot.glm.data?.fiveHour?.remainingPercent);
        const weekly = Number(snapshot.glm.data?.weekly?.remainingPercent);
        shadow.getElementById("glm-reset").textContent = "5小时重置 " + formatQuotaCountdown(snapshot.glm.data?.fiveHour?.resetsAt) + " · 周重置 " + formatQuotaResetTime(snapshot.glm.data?.weekly?.resetsAt);
        updateQuotaWidgetValue(shadow, "glm", Math.round(fiveHour) + "% / " + Math.round(weekly) + "%", Math.min(fiveHour, weekly));
        shadow.getElementById("summary-glm").textContent = (Number.isFinite(fiveHour) ? Math.round(fiveHour) : "—") + "/" + (Number.isFinite(weekly) ? Math.round(weekly) : "—") + "%";
      } else {
        updateQuotaWidgetValue(shadow, "glm", "暂不可读", NaN);
        shadow.getElementById("glm-reset").textContent = "—";
        shadow.getElementById("summary-glm").textContent = "—";
        problems.push("GLM");
      }
      if (snapshot?.deepseek?.ok) {
        const total = Number(snapshot.deepseek.data?.total);
        updateQuotaWidgetValue(shadow, "deepseek", Number.isFinite(total) ? "¥" + total.toFixed(2) : "—", total > 0 ? 100 : 0);
        shadow.getElementById("summary-deepseek").textContent = Number.isFinite(total) ? "¥" + total.toFixed(2) : "—";
      } else { updateQuotaWidgetValue(shadow, "deepseek", "暂不可读", NaN); shadow.getElementById("summary-deepseek").textContent = "—"; problems.push("DeepSeek"); }
      const names = { openai: "OpenAI", glm: "GLM", deepseek: "DeepSeek" };
      const staleNames = [];
      for (const id of quotaProviderIds) {
        const value = shadow.getElementById("summary-" + id);
        const group = value.closest(".provider-summary");
        const stale = snapshot?.[id]?.stale === true || (snapshot?.delayed && !snapshot?.staleProviders);
        group.dataset.state = snapshot?.[id]?.ok ? (stale ? "stale" : "fresh") : "unavailable";
        group.title = names[id] + (id === "glm" ? "（5小时 / 周）" : "") + "：" + value.textContent +
          (stale ? " · 上次成功值" : "") +
          (snapshot?.[id]?.observedAt ? " · " + formatQuotaUpdateTime(snapshot[id].observedAt) : "");
        if (stale && snapshot?.[id]?.ok) staleNames.push(names[id]);
      }
      error.textContent = [staleNames.length ? staleNames.join("、") + " 未更新，显示上次成功值。" : "",
        problems.length ? problems.join("、") + " 暂不可读。" : ""].filter(Boolean).join(" ");
      error.classList.toggle("visible", !!error.textContent);
      shadow.getElementById("updated").textContent = (snapshot?.delayed ? "数据延迟 · " : "") + formatQuotaUpdateTime(snapshot?.generatedAt ?? Date.now());
      shadow.getElementById("toggle").setAttribute("aria-label", "API 额度：OpenAI、Z.ai GLM、DeepSeek");
      quotaWidgetRendered = true;
      placeQuotaWidget();
    };

    const renderQuotaWidgetError = (reason) => {
      const host = ensureQuotaWidget();
      if (!host) return;
      const shadow = host.shadowRoot;
      if (quotaLastGoodSnapshot) {
        renderQuotaWidget({ ...cloneQuotaSnapshot(quotaLastGoodSnapshot), delayed: true });
        shadow.getElementById("error").textContent = "额度读取失败；已保留上次数据，15秒后自动重试。";
      } else {
        shadow.getElementById("error").textContent = "本机额度服务暂不可用；15秒后自动重试。";
        shadow.getElementById("updated").textContent = "读取失败";
        for (const id of quotaProviderIds) updateQuotaWidgetValue(shadow, id, "暂不可读", NaN);
        for (const id of ["openai-reset", "glm-reset"]) shadow.getElementById(id).textContent = "—";
        for (const id of ["summary-openai", "summary-glm", "summary-deepseek"]) shadow.getElementById(id).textContent = "—";
      }
      shadow.getElementById("error").classList.add("visible");
      diagnostics.lastQuotaWidgetError = String(reason?.message ?? reason ?? "unknown");
      quotaWidgetRendered = true;
    };

    const refreshOpenAIQuota = async () => {
      if (openAIQuotaReading || !quotaWidgetHost?.isConnected || Number(globalThis.__CODEX_QUOTA_WIDGET_OWNER_VERSION__) !== hookVersion) return;
      openAIQuotaReading = true;
      try {
        const openai = parseNativeOpenAIQuota(await sendRequest("account/rateLimits/read", {}, 10_000));
        if (Number(globalThis.__CODEX_QUOTA_WIDGET_OWNER_VERSION__) !== hookVersion) return;
        quotaLastGoodSnapshot = mergeQuotaSnapshots(quotaLastGoodSnapshot, { ...quotaLastGoodSnapshot, generatedAt:new Date().toISOString(), openai });
        globalThis.__CODEX_QUOTA_LAST_SUCCESS__ = quotaLastGoodSnapshot;
        diagnostics.lastNativeOpenAIQuotaError = null;
        renderQuotaWidget(quotaLastGoodSnapshot);
      } catch (error) {
        diagnostics.lastNativeOpenAIQuotaError = String(error?.message || error);
        if (quotaLastGoodSnapshot?.openai?.ok && Number(globalThis.__CODEX_QUOTA_WIDGET_OWNER_VERSION__) === hookVersion) {
          quotaLastGoodSnapshot = mergeQuotaSnapshots(quotaLastGoodSnapshot, { ...quotaLastGoodSnapshot, openai:{...quotaLastGoodSnapshot.openai, stale:true} });
          globalThis.__CODEX_QUOTA_LAST_SUCCESS__ = quotaLastGoodSnapshot;
          renderQuotaWidget(quotaLastGoodSnapshot);
        }
      } finally { openAIQuotaReading = false; }
    };

    const refreshQuotaWidget = async (manual = false) => {
      const host = ensureQuotaWidget();
      // Surfaces without the sidebar footer keep the card detached, so skip the
      // main-process round trip there instead of refreshing an invisible card.
      if (!host || !host.isConnected || host.dataset.refreshing === "1") return;
      void refreshOpenAIQuota();
      host.dataset.refreshing = "1";
      clearQuotaRetryTimer();
      const refresh = host.shadowRoot.getElementById("refresh");
      refresh.disabled = true;
      refresh.setAttribute("aria-busy", "true");
      host.shadowRoot.getElementById("updated").textContent = "正在刷新…";
      try {
        const snapshot = await sendRequest("codex/quota/read", {}, manual ? 30_000 : 22_000);
        const merged = mergeQuotaSnapshots(quotaLastGoodSnapshot, snapshot);
        quotaLastGoodSnapshot = merged;
        globalThis.__CODEX_QUOTA_LAST_SUCCESS__ = merged;
        renderQuotaWidget(merged);
      }
      catch (error) {
        renderQuotaWidgetError(error);
        scheduleQuotaRetry();
      }
      finally { refresh.disabled = false; refresh.removeAttribute("aria-busy"); delete host.dataset.refreshing; }
    };

    const formatTiboSignalTime = (value) => {
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) return "";
      const pad = (part) => String(part).padStart(2, "0");
      return pad(date.getMonth() + 1) + "-" + pad(date.getDate()) + " " +
        pad(date.getHours()) + ":" + pad(date.getMinutes());
    };

    let tiboLastPayload = globalThis.__CODEX_RESET_LAST_PAYLOAD__ || null;
    let tiboFeedbackTimer = null;
    let tiboRefreshTimer = null;
    const renderTiboDetails = (payload) => {
      const shadow = quotaWidgetHost?.shadowRoot;
      if (!shadow?.getElementById("reset-detail")) return;
      const view = describeResetCheck(payload,Date.now(),describeResetTiming(payload?.signals?.[0])), signal = view.signal;
      const timing = describeResetTiming(signal);
      const outlook = describeResetOutlook(signal, timing, payload?.timingObservations);
      const field = (id,value,visible) => {
        const element = shadow.getElementById(id);
        element.textContent = value;
        element.hidden = !visible;
        element.previousElementSibling.hidden = !visible;
      };
      field("reset-published",timing.publishedLabel,!!signal);
      field("reset-announced",timing.originalTiming,view.showTiming);
      field("reset-deadline",timing.estimateLabel,view.showTiming);
      field("reset-estimate",outlook.label,view.showForecast);
      shadow.getElementById("reset-note").textContent = view.showTiming ?
        (view.expired ? "预告时间已过，尚未确认完成。" : "")+timing.note+" "+outlook.note :
        signal ? "这是公告记录；个人到账情况以实际额度为准。" : "未检出不代表没有发生；仅检查 X 主页可读取的近期发言。";
      const advice = shadow.getElementById("reset-advice");
      advice.textContent = outlook.advice;
      advice.hidden = !view.showTiming;
      const evidence = shadow.getElementById("reset-evidence");
      evidence.replaceChildren();
      for (const row of outlook.evidence) {
        const p = document.createElement("p"); p.textContent = row.text;
        if (["https://x.com/","https://community.openai.com/"].some(prefix=>String(row.url || "").startsWith(prefix))) {
          const a=document.createElement("a");a.href=row.url;a.target="_blank";a.rel="noopener noreferrer";a.textContent=" 原文";p.appendChild(a);
        }
        evidence.appendChild(p);
      }
      if(signal?.association?.reason) {
        const p=document.createElement("p");p.textContent=signal.association.reason;evidence.appendChild(p);
      }
      for(const row of (signal?.context || []).slice(0,3)) {
        if(!/^https:\\/\\/x\\.com\\/thsottiaux\\/status\\/[0-9]+$/.test(String(row.url || ""))) continue;
        const p=document.createElement("p"),a=document.createElement("a");
        p.textContent=formatTiboSignalTime(row.publishedAt)+" · "+String(row.body || "").slice(0,300);
        a.href=row.url;a.target="_blank";a.rel="noopener noreferrer";a.textContent=" 原帖";p.appendChild(a);evidence.appendChild(p);
      }
      const coverage=document.createElement("p");
      coverage.textContent=payload?.sourceHealth?.ok ? "直接核对 Tibo 的 X 主页及原帖；不保证覆盖全部回复。" :
        "本次 X 读取未完成，不能据此判断没有新重置。";
      evidence.appendChild(coverage);
      if(payload?.persistenceHealth?.ok === false) {
        const p=document.createElement("p");p.textContent="本地记录保存失败，重启后可能需要重新读取。";evidence.appendChild(p);
      }
      shadow.getElementById("reset-status").textContent=view.summary;
      shadow.getElementById("reset-refresh-result").textContent=view.feedback;
      shadow.getElementById("reset-original").textContent=signal?.body || "";
      shadow.getElementById("reset-original").hidden=!signal;
      shadow.getElementById("reset-checked").textContent=payload?.sourceHealth?.checkedAt ? "核对 "+formatTiboSignalTime(payload.sourceHealth.checkedAt) : "";
      const link=shadow.getElementById("reset-original-link"),url=String(signal?.url || "");
      link.hidden=!/^https:\\/\\/x\\.com\\/thsottiaux\\/status\\/[0-9]+$/.test(url);
      if(!link.hidden)link.href=url;else link.removeAttribute("href");
    };

    const renderTiboSignal = (payload) => {
      if(Number(globalThis.__CODEX_QUOTA_WIDGET_OWNER_VERSION__)!==hookVersion) return;
      tiboLastPayload=payload;
      globalThis.__CODEX_RESET_LAST_PAYLOAD__=payload;
      const shadow=quotaWidgetHost?.shadowRoot,bar=shadow?.getElementById("tibo-signal"),text=shadow?.getElementById("tibo-text");
      if(!bar || !text)return;
      const timing=describeResetTiming(payload?.signals?.[0]);
      const view=describeResetCheck(payload,Date.now(),timing);
      bar.className="tibo-signal "+view.state;
      text.textContent=view.summary;
      bar.title=view.feedback+(payload?.sourceHealth?.checkedAt ? " · 检查 "+formatTiboSignalTime(payload.sourceHealth.checkedAt) : "")+
        (Number.isFinite(timing.dueAt) ? " · "+timing.note : "");
      renderTiboDetails(payload);
    };

    const readTiboSignalPayload = manual => sendRequest("codex/tibo/read", manual ? { force: "1" } : {}, 20_000);
    const tiboRefreshController=createResetRefreshController({
      read:readTiboSignalPayload,apply:renderTiboSignal,cached:()=>tiboLastPayload,
      onState:({busy,manual,payload})=>{
        if(Number(globalThis.__CODEX_QUOTA_WIDGET_OWNER_VERSION__)!==hookVersion)return;
        const host=quotaWidgetHost,shadow=host?.shadowRoot,refresh=shadow?.getElementById("tibo-refresh");
        if(!refresh)return;
        clearTimeout(tiboFeedbackTimer);
        clearTimeout(tiboRefreshTimer);
        refresh.disabled=busy;
        refresh.title=busy ? "正在核对 X 原帖…" : "刷新 Tibo 重置信号";
        if(busy){host.dataset.tiboRefreshing="1";refresh.setAttribute("aria-busy","true");}
        else {delete host.dataset.tiboRefreshing;refresh.removeAttribute("aria-busy");}
        if(!busy)tiboRefreshTimer=setTimeout(()=>{
          if(!document.hidden)void refreshTiboSignal();
        },nextResetCheckDelay(payload));
        const detail=shadow.getElementById("reset-refresh-result");
        if(detail)detail.textContent=busy ? "正在核对 X 原帖…" : describeResetCheck(payload).feedback;
        if(manual) {
          shadow.getElementById("tibo-text").textContent=busy ? "正在核对 X 原帖…" : describeResetCheck(payload).feedback;
          if(!busy)tiboFeedbackTimer=setTimeout(()=>renderTiboSignal(tiboLastPayload),5000);
        }
      },
    });
    const refreshTiboSignal = (manual=false) => {
      if(!quotaWidgetHost?.isConnected || Number(globalThis.__CODEX_QUOTA_WIDGET_OWNER_VERSION__)!==hookVersion)return;
      return tiboRefreshController.refresh(manual);
    };

    const startQuotaWidget = () => {
      if (!ensureQuotaWidget()) return;
      syncQuotaWidget();
      // The sidebar profile footer mounts after the first shell paint.
      // Re-checking keeps this independent category above that fixed footer.
      setTimeout(syncQuotaWidget, 250);
      setTimeout(syncQuotaWidget, 1_500);
      setTimeout(syncQuotaWidget, 4_000);
      if (!quotaPlacementObserver && typeof MutationObserver !== "undefined") {
        quotaPlacementObserver = new MutationObserver(() => {
          if (quotaPlacementPending) return;
          quotaPlacementPending = true;
          setTimeout(() => {
            quotaPlacementPending = false;
            // Codex owns the sidebar footer and may remove our injected node
            // during reconciliation; re-attach the same stateful card instead
            // of positioning an element that is no longer in the DOM.
            syncQuotaWidget();
          }, 0);
        });
        quotaPlacementObserver.observe(document.body, { childList: true, subtree: true });
      }
      refreshQuotaWidget();
      refreshTiboSignal();
      if (!openAIQuotaTimer) openAIQuotaTimer = setInterval(() => {
        if (!document.hidden) void refreshOpenAIQuota();
      }, 30_000);
      if (!quotaRefreshTimer) quotaRefreshTimer = setInterval(() => {
        if (!document.hidden) {
          refreshQuotaWidget();
        }
      }, 120_000);
    };
    if (typeof document !== "undefined" && document.body) startQuotaWidget();
    else if (typeof window !== "undefined") window.addEventListener("DOMContentLoaded", startQuotaWidget, { once: true });
    if (typeof window !== "undefined") window.addEventListener("resize", placeQuotaWidget, { passive: true });
    if (typeof document !== "undefined") document.addEventListener?.("visibilitychange", () => {
      if (!document.hidden && Number(globalThis.__CODEX_QUOTA_WIDGET_OWNER_VERSION__) === hookVersion) { void refreshQuotaWidget(); void refreshOpenAIQuota(); refreshTiboSignal(); }
    });

    diagnostics.interruptTurn = (threadId, turnId) => {
      if (typeof threadId !== "string" || !threadId || typeof turnId !== "string" || !turnId) {
        return Promise.reject(new Error("A concrete task ID and turn ID are required."));
      }
      return sendRequest("turn/interrupt", { threadId, turnId });
    };

    const textFromContent = (content) => {
      if (typeof content === "string") return content;
      if (!Array.isArray(content)) return "";
      return content
        .map((part) => part?.text ?? part?.content ?? "")
        .filter(Boolean)
        .join("\\n");
    };

    const extractMessage = (item) => {
      if (item?.type === "userMessage") return { role: "user", text: textFromContent(item.content) };
      if (item?.type === "agentMessage") return { role: "assistant", text: item.text ?? textFromContent(item.content) };
      if (item?.type === "message" && ["user", "assistant"].includes(item.role)) {
        return { role: item.role, text: textFromContent(item.content) };
      }
      return null;
    };

    const readProjectLoopHotState = async (sourceThread) => {
      try {
        const result = await sendRequest("codex/project-loop/read", {
          cwd: typeof sourceThread?.cwd === "string" ? sourceThread.cwd : "",
          threadTitle: sourceThread?.name ?? sourceThread?.title ?? "",
          threadId: sourceThread?.id ?? "",
          maxChars: projectLoopMaxChars,
        });
        if (result && typeof result === "object") {
          return {
            status: typeof result.status === "string" ? result.status : "unavailable",
            source: typeof result.source === "string" ? result.source : null,
            root: typeof result.root === "string" ? result.root : null,
            truncated: result.truncated === true,
            content: typeof result.content === "string" ? result.content : "",
            reason: typeof result.reason === "string" ? result.reason : null,
          };
        }
      } catch (error) {
        return {
          status: "unavailable",
          source: null,
          truncated: false,
          content: "",
          reason: String(error?.message ?? error),
        };
      }
      return {
        status: "unavailable",
        source: null,
        truncated: false,
        content: "",
        reason: "项目 Loop 读取端点未返回可用结果。",
      };
    };

    const buildBoundedHandoff = async (sourceThreadId, sourceThread, sourceProvider) => {
      const projectLoop = await readProjectLoopHotState(sourceThread);
      providerSwitch.lastProjectLoopStatus = projectLoop.status;
      providerSwitch.lastProjectLoopSource = projectLoop.source;
      providerSwitch.lastProjectLoopRoot = projectLoop.root ?? null;
      const transcriptMaxChars = Math.min(
        handoffMaxChars,
        Math.max(2_000, handoffPacketTextBudget - projectLoop.content.length),
      );
      let turns = [];
      try {
        const page = await sendRequest("thread/turns/list", {
          threadId: sourceThreadId,
          ...(sourceProvider ? { modelProvider: sourceProvider } : {}),
          limit: handoffTurnLimit,
          sortDirection: "desc",
          itemsView: "summary",
        });
        turns = Array.isArray(page?.data)
          ? page.data
          : Array.isArray(page?.turns)
            ? page.turns
            : Array.isArray(page?.thread?.turns)
              ? page.thread.turns
              : [];
      } catch (error) { throw new Error("Source handoff history could not be read: " + String(error?.message ?? error)); }
      const messages = [];
      for (const turn of [...turns].reverse()) {
        for (const item of turn?.items ?? []) {
          const message = extractMessage(item);
          if (message?.text?.trim()) {
            messages.push({ role: message.role, text: message.text.trim().slice(-6_000) });
          }
        }
      }
      const kept = [];
      let used = 0;
      for (const message of [...messages].reverse()) {
        const remaining = transcriptMaxChars - used;
        if (remaining <= 256) break;
        const text = message.text.slice(-Math.max(256, remaining - 40));
        kept.push({ role: message.role, text });
        used += text.length + 40;
      }
      kept.reverse();
      providerSwitch.lastHandoffMessageCount = kept.length;
      if (!kept.length && (turns.length || sourceThread?.preview)) throw new Error("Source handoff history contains no readable user/assistant messages; switch stopped.");
      const packet = {
        version: 3,
        kind: "codex-cross-provider-bounded-handoff",
        source: {
          threadId: sourceThreadId,
          title: sourceThread?.name ?? sourceThread?.title ?? null,
          cwd: sourceThread?.cwd ?? null,
        },
        policy: {
          projectFilesRemainAuthoritative: true,
          privateReasoningAndToolOutputsExcluded: true,
          newestContextPreferred: true,
          transcriptMaxChars,
          packetTextBudget: handoffPacketTextBudget,
          projectLoopReadBeforeHandoff: true,
        },
        projectLoop,
        messages: kept,
      };
      return [
        "你正在接续另一项 Codex 任务。切换前已读取该项目唯一的单项目 Loop 热状态，并同最近对话一起放入下方交接包；项目文件和项目状态仍是当前事实来源。",
        projectLoop.status === "loaded"
          ? "先以 projectLoop 的当前约束、已验收成果、冻结范围和下一检查点校准接续；它是项目级事实，不用重读全局管理材料。"
          : "未找到可读的单项目 Loop；不得声称已核对它，只能按下方对话增量和项目文件接续。",
        "先核对最新目标、纠正、已完成与未完成边界，不要重做已完成工作，也不要自行补全缺失历史。",
        "<cross_provider_context>",
        JSON.stringify(packet),
        "</cross_provider_context>",
      ].join("\\n");
    };

    const openThreadInCurrentWindow = async (threadId) => {
      const deadline = Date.now() + 5_000;
      let expandedLists = false;
      while (Date.now() < deadline) {
        const row = [...document.querySelectorAll('[data-app-action-sidebar-thread-id]')]
          .find((element) =>
            element.dataset?.appActionSidebarThreadId === "local:" + threadId,
          );
        if (row) {
          row.click();
          const selectedDeadline = Date.now() + 5_000;
          while (Date.now() < selectedDeadline) {
            const current = [...document.querySelectorAll('[data-app-action-sidebar-thread-id]')]
              .find((element) =>
                element.dataset?.appActionSidebarThreadId === "local:" + threadId,
              );
            if (
              current?.dataset?.appActionSidebarThreadSelected === "true" ||
              current?.dataset?.appActionSidebarThreadActive === "true"
            ) return;
            await pause(100);
          }
          throw new Error("Target task did not become active in the current window.");
        }
        if (!expandedLists) {
          expandedLists = true;
          for (const button of [...document.querySelectorAll("button")]) {
            const label = button.textContent?.trim();
            if (label === "展开显示" || label === "Show more") button.click();
          }
        }
        await pause(100);
      }
      throw new Error("Target task did not appear in the sidebar.");
    };

    const isVisible = (element) => {
      if (!element || !element.isConnected) return false;
      const style = window.getComputedStyle?.(element);
      const rect = element.getBoundingClientRect?.();
      return style?.visibility !== "hidden" && style?.display !== "none" &&
        Boolean(rect && rect.width > 0 && rect.height > 0);
    };

    const waitForTargetComposerReady = async (threadId) => {
      const deadline = Date.now() + 8_000;
      while (Date.now() < deadline) {
        const selected = [...document.querySelectorAll('[data-app-action-sidebar-thread-id]')]
          .find((element) =>
            element.dataset?.appActionSidebarThreadId === "local:" + threadId &&
            (element.dataset?.appActionSidebarThreadSelected === "true" ||
              element.dataset?.appActionSidebarThreadActive === "true"),
          );
        const composer = [...document.querySelectorAll(
          'textarea:not([disabled]):not([readonly]), [contenteditable="true"]:not([aria-disabled="true"])',
        )].find(isVisible);
        // Codex disables the send arrow while a blank composer has no text.
        // Its enabled state therefore cannot tell a ready target apart from a
        // broken one; the editable, visible composer is the stable boundary.
        if (selected && composer) return;
        await pause(100);
      }
      throw new Error("Target task opened but its composer did not become ready; source task was kept.");
    };

    const verifySourceCleanupIdentity = async ({
      sourceThreadId,
      sourceProvider,
      targetThreadId,
      targetProvider,
      switchReceipt,
    }) => {
      const currentThreads = [];
      for (const [threadId, modelProvider] of [[sourceThreadId, sourceProvider], [targetThreadId, targetProvider]]) {
        const current = (await sendRequest("thread/read", { threadId, modelProvider, includeTurns: false }))?.thread;
        if (current?.id !== threadId) throw new Error("A task became unavailable before source archive; both entries retained.");
        currentThreads.push(current);
      }
      const [source, target] = currentThreads;
      if (source.status?.type === 'active') throw new Error('Source became active before archive; both entries retained.');
      const latest = loadProviderFamilies();
      const familyId = latest.threadToFamily[sourceThreadId];
      const family = latest.families[familyId];
      if (family?.switchReceipt?.id !== switchReceipt.id || family.providers?.[sourceProvider] !== sourceThreadId) throw new Error('Switch intent changed before cleanup; both entries retained.');
      checkPairIdentity(source, target, latest, familyId, targetProvider);
      const targetPath = String(target.path ?? target.rolloutPath ?? '').split(String.fromCharCode(92)).join('/');
      if (target.archived === true || targetPath.includes('/archived_sessions/')) throw new Error('Verified target is now archived; source retained.');
      const sourceSelected = Array.from(document.querySelectorAll('[data-app-action-sidebar-thread-id]')).some(row =>
        row.dataset.appActionSidebarThreadId === 'local:' + sourceThreadId && row.dataset.appActionSidebarThreadSelected === 'true');
      if (sourceSelected) throw new Error('User returned to the source before cleanup; source retained.');
      // A user may start working in the already verified target. Only the idle
      // source is being archived; target activity is not an archival veto.
    };

    const archiveSourceThroughProviderContext = async (options) => {
      // Archival is a native per-task operation; never reload full history.
      await verifySourceCleanupIdentity(options);
      const { sourceThreadId, sourceProvider, switchReceipt } = options;
      await (${archiveAndVerify.toString()})({
        request: sendRequest, threadId: sourceThreadId, provider: sourceProvider,
        readCheckpoint: () => switchReceipt.archive ?? null,
        checkpoint: archive => receipts.patch(switchReceipt, { archive }),
      });
    };

    const verifyTargetHistoryReadable = async (threadId, provider, { allowUnmaterialized = false } = {}) => {
      // Metadata from thread/read can arrive before the task's underlying
      // rollout lineage is committed.  The desktop then opens a blank error
      // page later.  A bounded history read distinguishes a real reusable
      // slot from that transient, unusable record before source archiving.
      let lastError = null;
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        try {
          await sendRequest("thread/turns/list", {
            threadId,
            ...(provider ? { modelProvider: provider } : {}),
            limit: 1,
            sortDirection: "desc",
            itemsView: "summary",
          }, 12_000);
          return "readable";
        } catch (error) {
          const message = String(error?.message ?? error);
          if (
            message.includes("is not materialized yet") &&
            message.includes("before first user message")
          ) {
            if (allowUnmaterialized) return "unmaterialized";
            throw error;
          }
          lastError = error;
          if (attempt < 3) await pause(500 * attempt);
        }
      }
      throw lastError ?? new Error("Target task history could not be verified.");
    };

    const materializeTargetHistory = async (threadId, provider, receipt) => {
      const initialStatus = await verifyTargetHistoryReadable(threadId, provider, {
        allowUnmaterialized: true,
      });
      if (initialStatus === "readable") return "readable";

      // thread/start only creates metadata. Opening that empty record produces
      // "missing source rollout" in Codex, so keep the source visible until a
      // bounded initialization turn has committed real history.
      if (receipt) receipts.patch(receipt, { initialization: { status: 'unknown' } });
      let result;
      try { result = await (${initializeTargetHistory.toString()})({
        request: sendRequest, threadId, provider,
        onStarted: turnId => { if (receipt) receipts.patch(receipt, { initialization: { turnId, status: 'pending' } }); },
        subscribe: handler => {
          const listener = event => handler(event.data);
          window.addEventListener('message', listener);
          return () => window.removeEventListener('message', listener);
        },
      }); } catch (error) {
        if (receipt && !error?.initializationUncertain) receipts.patch(receipt, { initialization: { ...receipt.initialization, status: 'failed' } });
        throw error;
      }
      await verifyTargetHistoryReadable(threadId, provider);
      if (receipt) receipts.patch(receipt, { initialization: { ...receipt.initialization, status: 'completed' } });
      return result;
    };

    const ensureModelContext = (${createModelContextGate.toString()})({
      request: (method, params, timeoutMs) => sendRequest(method, params, timeoutMs),
      subscribe: handler => {
        const listener = event => handler(event.data);
        window.addEventListener("message", listener);
        return () => window.removeEventListener("message", listener);
      },
    });
    const runProviderSwitchUnlocked = async (request, control) => {
      const sourceThreadId = request?.sourceThreadId;
      const targetModel = request?.model;
      const targetProvider = request?.provider;
      const requestedSettings = request?.settings && typeof request.settings === "object"
        ? { ...request.settings }
        : {};
      delete requestedSettings.__codexProviderSwitchBypass;
      if (!sourceThreadId || !targetModel || !targetProvider) return;
      const switchKey = sourceThreadId + "\u0000" + targetModel;
      if (suppressedSettings.delete(switchKey) || activeSwitches.has(sourceThreadId)) return;
      activeSwitches.add(sourceThreadId);
      providerSwitch.attempts += 1;
      providerSwitch.status = "checking";
      providerSwitch.lastRequestId = request.requestId ?? null;
      providerSwitch.lastSourceThreadId = sourceThreadId;
      providerSwitch.lastModel = targetModel;
      providerSwitch.lastProvider = targetProvider;
      providerSwitch.lastReuseError = null;
      providerSwitch.lastRollbackError = null;
      providerSwitch.lastError = null;
      providerSwitch.lastAcceptance = null;
      providerSwitch.lastHandoffMessageCount = null;
      providerSwitch.lastAutomationRebind = null;
      providerSwitch.lastModelContext = null;
      let sourceThread;
      let targetVerified = false;
      let targetThreadId = null;
      let automationBindingUncertain = false;
      let contextRepairUncertain = false;
      let switchReceipt = null;
      try {
        const sourceProviderHint = registeredProviderForThreadId(sourceThreadId);
        sourceThread = (await sendRequest("thread/read", {
          threadId: sourceThreadId,
          ...(sourceProviderHint ? { modelProvider: sourceProviderHint } : {}),
          includeTurns: false,
        }))?.thread;
        if (!sourceThread) throw new Error("Source task could not be read.");
        if (sourceThread.id !== sourceThreadId) throw new Error("Native source identity mismatch.");
        if (request.expectedSourceModel && sourceThread.model !== request.expectedSourceModel) throw new Error("Source model changed while recovery was being prepared.");
        const sourceProvider = authoritativeProviderForThread(sourceThread);
        const sourceModel = providerForThread(sourceThread) === sourceProvider && sourceThread.model
          ? sourceThread.model
          : fallbackModelForProvider(sourceProvider);
        if (sourceProvider === targetProvider) {
          await sendRequest("thread/settings/update", {
            ...requestedSettings,
            threadId: sourceThreadId,
            model: targetModel,
            __codexProviderSwitchBypass: true,
          });
          providerSwitch.lastModelContext = sourceThread.status?.type === 'active'
            ? { status: 'deferred', basis: 'same_provider_active_turn' }
            : await ensureModelContext({
            threadId: sourceThreadId, model: targetModel, provider: targetProvider,
            readReceipt: () => familyForSource(sourceThread).family.contextRepair ?? null,
            writeReceipt: contextRepair => { familyForSource(sourceThread).family.contextRepair = contextRepair; saveProviderFamilies(); },
            notify: showStatus,
          });
          providerSwitch.status = "same_provider";
          return { threadId: sourceThreadId };
        }
        if (sourceThread.status?.type === "active") throw new Error("Source task is still active; finish or stop its turn before switching providers.");

        providerSwitch.status = "handoff";
        showStatus("正在切换模型并准备精简交接…");
        const developerInstructions = await buildBoundedHandoff(
          sourceThreadId,
          sourceThread,
          sourceProvider,
        );
        if (request.existingOnly && providerSwitch.lastProjectLoopStatus !== "loaded") throw new Error("Automatic recovery requires a readable project Loop.");
        const { familyId, family } = familyForSource(sourceThread);
        const hashBytes = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(developerInstructions));
        const fingerprint = Array.from(new Uint8Array(hashBytes), b => b.toString(16).padStart(2, "0")).join("");
        switchReceipt = receipts.begin(familyId, { sourceThreadId, provider: targetProvider, model: targetModel, fingerprint });
        providerSwitch.lastReceiptId = switchReceipt.id;
        automationBindingUncertain = ['pending', 'unknown'].includes(switchReceipt.automation?.status);
        const pairedThreadId = family.providers[targetProvider];
        let startedThread = null;
        let reusedTarget = false;
        if (pairedThreadId && pairedThreadId !== sourceThreadId) {
          const beforeResume = (await sendRequest("thread/read", { threadId: pairedThreadId, modelProvider: targetProvider, includeTurns: false }))?.thread;
          checkPairIdentity(sourceThread, beforeResume, providerFamilies, familyId, targetProvider);
          if (providerSwitch.lastProjectLoopRoot) {
            const targetLoop = await readProjectLoopHotState(beforeResume);
            if (targetLoop.root !== providerSwitch.lastProjectLoopRoot) throw new Error("Source and target resolve to different project Loops.");
          }
          if (beforeResume?.status?.type === "active") throw new Error("Target task is still active; wait for it to finish before switching.");
          if (['pending', 'unknown'].includes(switchReceipt.initialization?.status)) {
            const id = switchReceipt.initialization.turnId;
            const page = id ? await sendRequest('thread/turns/list', { threadId: pairedThreadId, modelProvider: targetProvider, limit: 20, sortDirection: 'desc', itemsView: 'summary' }) : null;
            const turns = page?.data ?? page?.turns ?? [];
            if (!id || !turns.some(turn => turn?.id === id && turn.status === 'completed')) {
              const error = new Error('Previous initialization is not confirmed; existing task retained without replay.');
              error.initializationUncertain = true;
              throw error;
            }
            receipts.patch(switchReceipt, { initialization: { turnId: id, status: 'completed' } });
          }
          // Remember the existing slot before unarchiving: a failed/late resume
          // must roll it back, never discard it and create another native task.
          targetThreadId = pairedThreadId;
          try {
            if (beforeResume?.status?.type !== "idle") await sendRequest("thread/unarchive", {
              threadId: pairedThreadId,
              modelProvider: targetProvider,
            });
            const paired = (await sendRequest("thread/resume", {
              threadId: pairedThreadId,
              model: targetModel,
              modelProvider: targetProvider,
              // Private pagination-aware resume. Do not publish this metadata-
              // only result as thread/started: the native UI loads its own pages.
              excludeTurns: true,
            }, 90_000))?.thread;
            const pairedProvider = authoritativeProviderForThread(paired);
            checkPairIdentity(sourceThread, paired, providerFamilies, familyId, targetProvider);
            if (!paired || (pairedProvider && pairedProvider !== targetProvider)) {
              throw new Error("Stored provider pair is unavailable or has the wrong provider.");
            }
            startedThread = { ...paired, model: targetModel };
            if (paired.status?.type === "active") {
              targetThreadId = null; // Never archive work that became active during the switch.
              throw new Error("Target task became active; pairing preserved without archiving it.");
            }
            const pairedSettings = { ...requestedSettings, threadId: pairedThreadId, model: targetModel, __codexProviderSwitchBypass: true };
            if (pairedSettings.reasoningEffort != null) {
              pairedSettings.effort = pairedSettings.reasoningEffort;
              delete pairedSettings.reasoningEffort;
            }
            await sendRequest("thread/settings/update", pairedSettings);
            try {
              providerSwitch.lastModelContext = await ensureModelContext({
                threadId: pairedThreadId, model: targetModel, provider: targetProvider,
                readReceipt: () => switchReceipt.contextRepair ?? null,
                writeReceipt: contextRepair => receipts.patch(switchReceipt, { contextRepair }),
                notify: showStatus,
              });
            } catch (error) {
              contextRepairUncertain = error?.contextRepairUncertain === true;
              throw error;
            }
            // Resume overrides are ignored for already-loaded tasks. Persist
            // the bounded handoff without starting an acknowledgement turn.
            const handoffParams = {
              threadId: pairedThreadId,
              items: [{ type: "message", role: "developer", content: [{ type: "input_text", text: developerInstructions }] }],
            };
            if (!switchReceipt.handoffConfirmed) {
            receipts.patch(switchReceipt, { targetThreadId: pairedThreadId });
            try { await sendRequest("thread/inject_items", handoffParams, 12_000, { receipt: switchReceipt, kind: "handoff" }); }
            catch (injectError) {
              // Desktop and standalone CLI can carry different protocol builds.
              // Retry only an unknown-method rejection, never a timeout/write error.
              const message = String(injectError?.message);
              if (!/unknown variant|method not found/i.test(message) || !message.includes("thread/inject_items")) throw injectError;
              await sendRequest("thread/injectItems", handoffParams, 12_000, { receipt: switchReceipt, kind: "handoff" });
            }
            }
            reusedTarget = true;
            providerSwitch.reused += 1;
          } catch (error) {
            providerSwitch.lastReuseError = error instanceof Error ? error.message : String(error);
            throw new Error("Existing provider task could not be resumed; pairing preserved: " + providerSwitch.lastReuseError);
          }
        }
        if (!startedThread) {
          if (request.existingOnly) throw new Error("Automatic recovery requires an existing provider slot.");
          const startResult = await sendRequest("thread/start", {
            model: targetModel,
            modelProvider: targetProvider,
            cwd: sourceThread.cwd ?? null,
            projectId: sourceThread.projectId ?? null,
            developerInstructions,
          }, 20_000, { receipt: switchReceipt, kind: "create" });
          startedThread = startResult?.thread ?? startResult;
          providerSwitch.created += 1;
        }
        if (receipts.unresolved(switchReceipt)) throw new Error("Native switch mutation remains unconfirmed.");
        if (!startedThread?.id || startedThread.id === sourceThreadId) {
          throw new Error("Provider handoff did not identify the target task.");
        }
        targetThreadId = startedThread.id;
        registerProviderThread(familyId, family, targetProvider, targetThreadId);
        receipts.patch(switchReceipt, { targetThreadId });
        if (!reusedTarget) window.postMessage({
          type: "mcp-notification",
          method: "thread/started",
          params: { thread: startedThread },
        }, "*");
        await pause(200);
        const targetThread = (await sendRequest("thread/read", {
          threadId: targetThreadId,
          modelProvider: targetProvider,
          includeTurns: false,
        }))?.thread;
        const observedTargetProvider = providerForThread(targetThread);
        checkPairIdentity(sourceThread, targetThread, providerFamilies, familyId, targetProvider);
        if (
          targetThread?.model !== targetModel ||
          (observedTargetProvider && observedTargetProvider !== targetProvider)
        ) {
          throw new Error(
            "Target verification failed: " +
            String(targetThread?.modelProvider) + "/" +
            String(targetThread?.model),
          );
        }
        const targetHistoryStatus = await (request.existingOnly ? verifyTargetHistoryReadable : materializeTargetHistory)(
          targetThreadId,
          targetProvider,
          switchReceipt,
        );
        if (!reusedTarget && targetHistoryStatus === 'materialized') {
          // The cheap acknowledgement must not become the user's lasting
          // reasoning selection for the newly allocated task.
          const settledSettings = { ...requestedSettings, threadId: targetThreadId, model: targetModel,
            effort: requestedSettings.effort ?? requestedSettings.reasoningEffort ?? sourceThread.reasoningEffort ?? 'high',
            __codexProviderSwitchBypass: true };
          delete settledSettings.reasoningEffort;
          await sendRequest('thread/settings/update', settledSettings);
        }
        targetVerified = true;
        receipts.patch(switchReceipt, { phase: "target_ready" });
        providerSwitch.lastTargetThreadId = targetThreadId;
        const cleanupErrors = [];
        if (sourceThread.name) {
          try {
            await sendRequest("thread/name/set", {
              threadId: targetThreadId,
              modelProvider: targetProvider,
              name: sourceThread.name.replace(/ \(\d+\)$/, ""),
            });
          } catch (cleanupError) {
            cleanupErrors.push(cleanupError);
          }
        }
        const sourceBeforeOpen = (await sendRequest('thread/read', { threadId: sourceThreadId, modelProvider: sourceProvider, includeTurns: false }))?.thread;
        if (sourceBeforeOpen?.id !== sourceThreadId || sourceBeforeOpen.status?.type === 'active') throw new Error('Source changed while preparing target; entrances retained.');
        if (!control.canPresent()) throw new Error("Manual interaction during preparation; target retained without navigation.");
        assertSwitchWindowSafe(sourceThreadId);
        await openThreadInCurrentWindow(targetThreadId);
        // The initialization turn is terminal before the target is opened, so
        // it cannot race the desktop composer into a permanent pending state.
        await waitForTargetComposerReady(targetThreadId);
        providerSwitch.lastAcceptance = {
          targetProviderAndModel: true,
          targetHistory: targetHistoryStatus,
          targetSelectedInCurrentWindow: true,
          targetComposerEditable: true,
          projectLoopStatus: providerSwitch.lastProjectLoopStatus,
          modelContext: providerSwitch.lastModelContext ?? { status: "compatible", basis: "new_task" },
          sourceArchived: false,
          modelReply: "unverified",
          semanticHandoff: "unverified",
        };
        if (!control.isCurrent()) throw new Error('Switch owner changed after target presentation; entrances retained.');
        // Presentation is now proven. Typing/working in that target must not
        // cancel bookkeeping or cause another navigation/model write.
        receipts.patch(switchReceipt, { phase: "ui_verified", uiVerified: true });
        await verifySourceCleanupIdentity({ sourceThreadId, sourceProvider, targetThreadId, targetProvider, switchReceipt });
        automationBindingUncertain = true;
        const automationRebind = await rebindHeartbeatAutomations({
          sourceThreadId,
          targetThreadId,
          listAutomations,
          updateAutomation,
          readCheckpoint: () => switchReceipt.automation ?? null,
          writeCheckpoint: automation => receipts.patch(switchReceipt, { automation }),
        });
        automationBindingUncertain = false;
        receipts.patch(switchReceipt, { phase: "schedule_verified" });
        providerSwitch.lastAutomationRebind = automationRebind;
        providerSwitch.lastAcceptance.automationRebind = automationRebind;
        try {
          await archiveSourceThroughProviderContext({
            sourceThreadId,
            sourceProvider,
            sourceModel,
            targetThreadId,
            targetProvider,
            targetModel,
            switchReceipt,
          });
          providerSwitch.lastAcceptance.sourceArchived = true;
        } catch (cleanupError) {
          cleanupErrors.push(cleanupError);
        }
        if (!cleanupErrors.length) {
          receipts.patch(switchReceipt, { phase: "committed", continuation: "unverified", pendingTurnId: null });
          providerSwitch.status = "completed";
          providerSwitch.completed += 1;
          showStatus(reusedTarget ? "已切回配对任务并载入增量交接。" : "模型已切换，已建立配对任务。" );
        } else {
          receipts.patch(switchReceipt, { phase: "cleanup_pending" });
          providerSwitch.status = "completed_cleanup_pending";
          providerSwitch.completed += 1;
          providerSwitch.lastError = cleanupErrors
            .map((error) => String(error?.message ?? error))
            .join("; ");
          showStatus("模型已切换；旧任务整理尚未完成。", true);
        }
        if (providerSwitch.status === "completed") return { threadId: targetThreadId };
      } catch (error) {
        if (switchReceipt) {
          try { receipts.patch(switchReceipt, { phase: receipts.unresolved(switchReceipt) ? "unknown" : "failed" }); } catch {}
        }
        providerSwitch.status = "failed";
        providerSwitch.failures += 1;
        providerSwitch.lastError = String(error?.message ?? error);
        // Before final commit the source has never been archived here. A
        // presentation/read failure is not authority to hide a prepared target,
        // navigate over a draft, or overwrite a newer manual model selection.
        if (targetThreadId) {
          providerSwitch.lastRollbackError = "Both slots retained; no archival or model overwrite during recovery.";
          if (targetVerified && !automationBindingUncertain) {
            receipts.patch(switchReceipt, { phase: "presentation_pending" });
            providerSwitch.status = "presentation_pending";
          }
        }
        showStatus(receipts.unresolved(switchReceipt)
          ? "切换回执尚未确认，已保留原任务；请先核对目标，避免重复创建或交接。"
          : "模型切换未完成，已保留原任务。请查看切换诊断。", true);
      } finally {
        activeSwitches.delete(sourceThreadId);
      }
    };

    const switchDispatchClaims = (${createSwitchDispatchClaims.toString()})({
      read: () => JSON.parse(localStorage.getItem("codex-provider-switch-dispatch-v1") || "{}"),
      write: value => localStorage.setItem("codex-provider-switch-dispatch-v1", JSON.stringify(value)),
    });
    const assertSwitchWindowSafe = sourceThreadId => {
      if (!globalThis.location?.href) return; // Headless fixtures have no page ownership.
      const selected = Array.from(document.querySelectorAll('[data-app-action-sidebar-thread-id]')).some(row =>
        row.dataset.appActionSidebarThreadId === 'local:' + sourceThreadId && row.dataset.appActionSidebarThreadSelected === 'true');
      if (!selected) throw new Error('Source window selection changed; delayed navigation cancelled.');
      const draft = Array.from(document.querySelectorAll('textarea,[contenteditable="true"]')).some(element =>
        isVisible(element) && String(element.value ?? element.innerText ?? '').trim().length > 0);
      if (draft) throw new Error('Unsent draft retained; clear or send it before switching.');
    };
    const attemptProviderSwitch = async (request, control) => {
      // Serialize renderer windows too; a page-local Set cannot protect other windows.
      const execute = async () => {
        if (!control.isCurrent()) return;
        if (activeSwitches.size) return { wait: 'switch_in_progress' };
        Object.assign(providerFamilies, loadProviderFamilies());
        const hint = registeredProviderForThreadId(request.sourceThreadId);
        const source = (await sendRequest('thread/read', { threadId: request.sourceThreadId,
          ...(hint ? { modelProvider: hint } : {}), includeTurns: false }))?.thread;
        if (!source || source.id !== request.sourceThreadId) throw new Error('Switch source identity unavailable.');
        if (authoritativeProviderForThread(source) !== request.provider) {
          assertSwitchWindowSafe(request.sourceThreadId);
          if (source.status?.type === 'active') return { wait: 'source_active' };
          const family = providerFamilies.families[providerFamilies.threadToFamily[source.id]];
          const targetId = family?.providers?.[request.provider];
          if (targetId) {
            const target = (await sendRequest('thread/read', { threadId: targetId, modelProvider: request.provider, includeTurns: false }))?.thread;
            if (target?.status?.type === 'active') return { wait: 'target_active' };
          }
        }
        if (!control.isCurrent()) return;
        const claimed = switchDispatchClaims.claim(request);
        if (!claimed.accepted) return;
        if (!control.commit()) return;
        try { return await runProviderSwitchUnlocked(request, control); }
        finally { switchDispatchClaims.finish(claimed.token, providerSwitch.status); }
      };
      if (globalThis.navigator?.locks?.request) {
        // A brief detached receipt write holds the same lock. Do not drop a
        // real user selection merely because it arrived during that write.
        return globalThis.navigator.locks.request("codex-provider-switch-v1", execute);
      }
      return execute();
    };
    globalThis.__CODEX_SWITCH_FLOW__?.dispose?.();
    globalThis.__CODEX_SWITCH_FLOW_CLEANUP__?.();
    let waitingNotice = null;
    const flow = (${createSwitchFlow.toString()})({
      attempt: attemptProviderSwitch,
      report: (status, detail) => {
        providerSwitch.flow = { status, reason: detail.reason ?? null,
          sourceThreadId: detail.request?.sourceThreadId ?? null,
          model: detail.request?.model ?? null, deadline: detail.deadline ?? null };
        if (status === 'waiting') {
          providerSwitch.status = 'waiting_idle';
          providerSwitch.lastRequestId = detail.request?.requestId ?? null;
          providerSwitch.lastSourceThreadId = detail.request?.sourceThreadId ?? null;
          providerSwitch.lastModel = detail.request?.model ?? null;
          providerSwitch.lastProvider = detail.request?.provider ?? null;
          const label = detail.reason === 'target_active' ? '目标任务' : '当前任务';
          if (waitingNotice !== detail.reason) showStatus(label + '正在执行，已等待切换；继续操作会取消等待，最长等待 5 分钟。', false, true);
          waitingNotice = detail.reason;
        } else {
          if (waitingNotice) document.getElementById("codex-provider-switch-status")?.remove();
          waitingNotice = null;
          if (status === 'cancelled' || status === 'expired') providerSwitch.status = status;
          if (status === 'expired') showStatus('等待切换已结束，原任务保持不变；空闲后可重新选择。');
          if (status === 'busy') showStatus('当前切换正在核验，请完成后再选择模型。');
        }
      },
    });
    const cancelDelayedSwitch = event => { if (event.isTrusted !== false) flow.cancel(); };
    window.addEventListener('pointerdown', cancelDelayedSwitch, true);
    window.addEventListener('keydown', cancelDelayedSwitch, true);
    globalThis.__CODEX_SWITCH_FLOW_CLEANUP__ = () => {
      window.removeEventListener('pointerdown', cancelDelayedSwitch, true);
      window.removeEventListener('keydown', cancelDelayedSwitch, true);
    };
    globalThis.__CODEX_SWITCH_FLOW__ = flow;
    const runProviderSwitch = async request => {
      try { return await flow.submit(request); }
      catch (error) {
        providerSwitch.status = 'blocked_before_mutation';
        providerSwitch.lastRequestId = request.requestId ?? null;
        providerSwitch.lastSourceThreadId = request.sourceThreadId;
        providerSwitch.lastModel = request.model;
        providerSwitch.lastProvider = request.provider;
        providerSwitch.lastError = String(error?.message ?? error);
        showStatus('切换已停止，任务与草稿保持原样：' + providerSwitch.lastError, true);
      }
    };
    const updateDetachedReceipt = work => {
      const execute = () => { Object.assign(providerFamilies, loadProviderFamilies()); return work(); };
      const result = globalThis.navigator?.locks?.request
        ? globalThis.navigator.locks.request("codex-provider-switch-v1", execute)
        : Promise.resolve().then(execute);
      void result.catch(error => { providerSwitch.lastError = "Receipt update unavailable: " + String(error?.message ?? error); });
    };

    const capacityRecovery = (${createCapacityRecovery.toString()})({
      request: (method, params) => sendRequest(method, method === "turn/start" ? { ...params, __codexCapacityRecovery: true } : params),
      selected: (threadId) => Array.from(document.querySelectorAll?.('[data-app-action-sidebar-thread-id]') ?? []).some(row =>
        row.dataset.appActionSidebarThreadId === "local:" + threadId && row.dataset.appActionSidebarThreadSelected === "true"),
      candidates: (source) => {
        const provider = authoritativeProviderForThread(source);
        const familyId = providerFamilies.threadToFamily[source.id];
        const slots = providerFamilies.families[familyId]?.providers ?? {};
        return [
          { provider: "zai", model: "glm-5.3-flash", effort: "high" },
          { provider: "deepseek", model: "deepseek-flash", effort: "high" },
          { provider: "openai", model: "gpt-6-luna", effort: "high" },
        ].filter(c => catalogModels.includes(c.model) && (c.provider === provider || slots[c.provider]))
          .map(c => ({ ...c, threadId: c.provider === provider ? source.id : slots[c.provider] }));
      },
      switchTask: (source, target) => runProviderSwitch({ sourceThreadId: source.id, expectedSourceModel: source.model, model: target.model, provider: target.provider, settings: { reasoningEffort: target.effort }, existingOnly: true }),
      notify: showStatus,
      readLedger: () => { try { return JSON.parse(localStorage.getItem("codex-capacity-recovery-v1") || "{}"); } catch { return {}; } },
      writeLedger: value => localStorage.setItem("codex-capacity-recovery-v1", JSON.stringify(value)),
    });
    diagnostics.capacityRecovery = capacityRecovery.diagnostics;
    const previousProviderSwitchListener = globalThis.__CODEX_PROVIDER_SWITCH_LISTENER__;
    if (typeof previousProviderSwitchListener === "function") {
      window.removeEventListener("message", previousProviderSwitchListener);
    }
    const providerSwitchMessageListener = (event) => {
      const data = event.data;
      const proxyCapacity = data?.type === "mcp-notification" &&
        data.method === "codex/capacity-turn-request"
        ? { type: "codex-capacity-turn-request", ...data.params } : null;
      void capacityRecovery.observe(proxyCapacity ?? data);
      if (data?.type === "mcp-response") {
        const message = data.message;
        try {
          if (pendingRequests.has(message?.id)) receipts.settle(message);
          else if (activeSwitches.size) receipts.settle(message);
          else updateDetachedReceipt(() => receipts.settle(message));
        }
        catch (error) {
          providerSwitch.lastError = "Switch receipt could not be saved: " + String(error?.message ?? error);
          const waiter = pendingRequests.get(message?.id);
          if (waiter) { pendingRequests.delete(message.id); waiter.reject(new Error(providerSwitch.lastError)); }
          return;
        }
        const pending = pendingRequests.get(message?.id);
        if (pending) {
          pendingRequests.delete(message.id);
          if (message.error) pending.reject(new Error(message.error.message ?? JSON.stringify(message.error)));
          else pending.resolve(message.result);
        }
      }
      if (data?.type === "mcp-notification" && ["turn/started", "turn/completed"].includes(data.method)) {
        const record = () => {
          if (receipts.observeTurn(data.params, data.method) && providerSwitch.lastAcceptance && data.params?.threadId === providerSwitch.lastTargetThreadId) {
            const familyId = providerFamilies.threadToFamily[data.params.threadId];
            providerSwitch.lastAcceptance.modelReply = providerFamilies.families[familyId].switchReceipt.continuation;
          }
        };
        if (!activeSwitches.size) updateDetachedReceipt(record);
      }
      if (data?.type === "fetch-response") {
        const pending = pendingNativeRequests.get(data.requestId);
        if (pending) {
          pendingNativeRequests.delete(data.requestId);
          if (data.responseType !== "success" || data.status !== 200) {
            pending.reject(new Error(data.error ?? data.bodyJsonString ?? "Native action failed."));
          } else {
            try { pending.resolve(JSON.parse(data.bodyJsonString ?? "null")); }
            catch (error) { pending.reject(error); }
          }
        }
      }
      if (data?.type === "codex-provider-switch-request" ||
          (data?.type === "mcp-notification" && data.method === "codex/provider-switch-request")) {
        const native = data.type === "mcp-notification";
        const request = native ? { type: "codex-provider-switch-request", ...data.params } : data;
        const selectedIds = Array.from(document.querySelectorAll('[data-app-action-sidebar-thread-id]'))
          .filter(row => row.dataset?.appActionSidebarThreadSelected === 'true' || row.dataset?.appActionSidebarThreadActive === 'true')
          .map(row => String(row.dataset.appActionSidebarThreadId).replace(/^local:/, ''));
        if ((${ownsProviderSwitch.toString()})({ href: globalThis.location?.href ?? '', sourceThreadId: request.sourceThreadId, selectedIds, native })) {
          void runProviderSwitch(request).catch(error => { providerSwitch.lastError = String(error?.message ?? error); });
        }
      }
    };
    globalThis.__CODEX_PROVIDER_SWITCH_LISTENER__ = providerSwitchMessageListener;
    window.addEventListener("message", providerSwitchMessageListener);
    syncProviderFamilies();

    const patch = (client) => {
      if (!client || client.__codexModelPickerPatchVersion === hookVersion) {
        return;
      }
      client.__codexModelPickerPatchVersion = hookVersion;
      const previousAdapter = client.overrideAdapter;
      client.overrideAdapter = {
        ...previousAdapter,
        getDynamicConfigOverride(config, user, options) {
          const previousOverride =
            previousAdapter?.getDynamicConfigOverride?.call(
              previousAdapter,
              config,
              user,
              options,
            ) ?? null;
          const candidate = previousOverride ?? config;
          if (!isModelPickerConfig(candidate)) return previousOverride;

          if (!diagnostics.configNames.includes(candidate.name)) {
            diagnostics.configNames.push(candidate.name);
          }
          if (diagnostics.configNames.length > 1) {
            diagnostics.status = "ambiguous";
            diagnostics.configName = null;
            return previousOverride;
          }

          diagnostics.status = "matched";
          diagnostics.configName = candidate.name;
          diagnostics.shapeKeys = Object.keys(candidate.value).sort();
          diagnostics.matchedEvaluations += 1;
          const originalAvailableModels = [
            ...candidate.value.available_models,
          ];
          diagnostics.originalAvailableModels = originalAvailableModels;
          diagnostics.originalDefaultModel = candidate.value.default_model;
          // This config is the automatic composer default, not a task's manual
          // selection. Do not pin an older native default merely because it is
          // still in the catalog, or choose Astra from the catalog's ordering.
          diagnostics.effectiveDefaultModel = (${selectAutomaticOpenAIModel.toString()})(
            [...new Set([...catalogModels, ...additionalModels])],
          ) ?? candidate.value.default_model;
          diagnostics.actualAddedModels = additionalModels.filter(
            (model) => !originalAvailableModels.includes(model),
          );
          diagnostics.overrideApplied =
            diagnostics.actualAddedModels.length > 0 ||
            diagnostics.effectiveDefaultModel !==
              diagnostics.originalDefaultModel;
          if (!diagnostics.overrideApplied) {
            return previousOverride;
          }
          const value = {
            ...candidate.value,
            default_model: diagnostics.effectiveDefaultModel,
            use_hidden_models: false,
            available_models: [],
          };
          return {
            ...candidate,
            value,
            __evaluation: candidate.__evaluation
              ? { ...candidate.__evaluation, value }
              : candidate.__evaluation,
          };
        },
      };
    };

    // A hot update runs after Codex has already assigned __STATSIG__. Preserve
    // that object before installing the interception accessor; otherwise the
    // live page loses the only reference that can be patched and the picker
    // remains stuck in its initial waiting state until a full app restart.
    const existingStatsig = globalThis.__STATSIG__;
    let upstreamStatsig = existingStatsig;
    const instances = new Proxy({}, {
      set(target, property, value) {
        patch(value);
        target[property] = value;
        return true;
      },
    });
    // The SDK reuses an already-defined global during cold startup. Exposing a
    // placeholder without instance() makes its early session initialization
    // fail before the first client can register. Supply the same lookup until
    // the real SDK surface becomes available.
    const base = { instances, instance: sdkKey => sdkKey
      ? instances[sdkKey]
      : base.firstInstance ?? Object.values(instances)[0] };
    const proxy = new Proxy(base, {
      // The live Statsig object exposes some methods, including instance,
      // as non-enumerable or prototype properties.  The hot-update path must
      // preserve that surface; copying only Object.entries would make Codex
      // lose those methods and can freeze the renderer after an injection.
      get(target, property, receiver) {
        if (property === "instance" && typeof upstreamStatsig?.instance === "function") {
          return upstreamStatsig.instance.bind(upstreamStatsig);
        }
        if (Reflect.has(target, property)) {
          return Reflect.get(target, property, receiver);
        }
        if (!upstreamStatsig) return undefined;
        const value = Reflect.get(upstreamStatsig, property, upstreamStatsig);
        return typeof value === "function" ? value.bind(upstreamStatsig) : value;
      },
      set(target, property, value) {
        if (property === "firstInstance") patch(value);
        if (property === "instances" && value && value !== instances) {
          for (const [key, client] of Object.entries(value)) instances[key] = client;
          target.instances = instances;
          return true;
        }
        target[property] = value;
        return true;
      },
    });

    Object.defineProperty(globalThis, "__STATSIG__", {
      configurable: true,
      get() {
        return proxy;
      },
      set(value) {
        if (value && value !== proxy) {
          // Preserve prototype/non-enumerable SDK methods on late assignment,
          // not only methods present before this hook was installed.
          upstreamStatsig = value;
          for (const [key, item] of Object.entries(value)) {
            proxy[key] = item;
          }
          try {
            const client = value.instance?.();
            if (client) {
              patch(client);
              if (!base.firstInstance) base.firstInstance = client;
            }
          } catch {}
        }
      },
    });
    if (existingStatsig && existingStatsig !== proxy) {
      for (const [key, item] of Object.entries(existingStatsig)) {
        proxy[key] = item;
      }
      // Current Codex builds may expose the active client only through the
      // non-enumerable instance() method.  Hot updates must patch that client
      // directly; waiting for a future assignment leaves the already-loaded
      // page on the previous hook until a full restart.
      try {
        const currentInstance = existingStatsig.instance?.();
        if (currentInstance) {
          patch(currentInstance);
          base.firstInstance = currentInstance;
        }
      } catch {}
    }

    Object.defineProperty(globalThis, "__CODEX_MODEL_PICKER_OVERRIDE__", {
      configurable: true,
      value: diagnostics,
    });
  })();`;
}
