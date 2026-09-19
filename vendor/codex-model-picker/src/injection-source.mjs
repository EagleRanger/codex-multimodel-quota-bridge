export const HOOK_VERSION = 38;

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
  return `(() => {
    const hookVersion = ${HOOK_VERSION};
    const isModelPickerConfig = ${matcherSource};
    const shouldHideRetiredModelLabel = ${retiredModelMatcherSource};
    const catalogModels = ${JSON.stringify([...new Set(catalogModels)])};
    const additionalModels = ${JSON.stringify([...new Set(additionalModels)])};
    const existingDiagnostics = globalThis.__CODEX_MODEL_PICKER_OVERRIDE__;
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
    const pendingRequests = new Map();
    const completedTurnEvents = new Map();
    const turnWaiters = new Map();
    const activeSwitches = new Set();
    const suppressedSettings = new Set();
    const providerFamilyStorageKey = "codex-provider-thread-families-v1";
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
      if (typeof thread?.model === "string" && catalogModels.includes(thread.model)) return "openai";
      return null;
    };
    const saveProviderFamilies = () => {
      try { localStorage.setItem(providerFamilyStorageKey, JSON.stringify(providerFamilies)); } catch {}
    };

    const familyForSource = (thread) => {
      const sourceThreadId = thread.id;
      const familyId = providerFamilies.threadToFamily[sourceThreadId] || sourceThreadId;
      const family = providerFamilies.families[familyId] || { providers: {} };
      if (!family.providers || typeof family.providers !== "object") family.providers = {};
      const sourceProvider = providerForThread(thread);
      if (sourceProvider) family.providers[sourceProvider] = sourceThreadId;
      providerFamilies.threadToFamily[sourceThreadId] = familyId;
      providerFamilies.families[familyId] = family;
      saveProviderFamilies();
      return { familyId, family };
    };

    const registerProviderThread = (familyId, family, provider, threadId) => {
      family.providers[provider] = threadId;
      providerFamilies.threadToFamily[threadId] = familyId;
      providerFamilies.families[familyId] = family;
      saveProviderFamilies();
    };

    const forgetProviderThread = (familyId, family, provider, threadId) => {
      if (family.providers[provider] === threadId) delete family.providers[provider];
      if (providerFamilies.threadToFamily[threadId] === familyId) delete providerFamilies.threadToFamily[threadId];
      saveProviderFamilies();
    };

    const pause = (milliseconds) =>
      new Promise((resolve) => setTimeout(resolve, milliseconds));

    const showStatus = (message, failed = false) => {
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
        setTimeout(() => element.remove(), failed ? 6500 : 3500);
      };
      if (document.body) render();
      else window.addEventListener("DOMContentLoaded", render, { once: true });
    };

    const sendRequest = (method, params, timeoutMs = 12_000) =>
      new Promise((resolve, reject) => {
        const bridge = window.electronBridge;
        if (typeof bridge?.sendMessageFromView !== "function") {
          reject(new Error("Codex renderer bridge is unavailable."));
          return;
        }
        const id = "provider-switch-" + Date.now() + "-" + nextRequestId++;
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
        bridge.sendMessageFromView({
          type: "mcp-request",
          hostId: "local",
          request: { id, method, params },
          priority: "interactive",
          source: "thread",
        });
      });

    const quotaWidgetHostId = "codex-quota-widget-host";
    const quotaWidgetLayoutVersion = "sidebar-footer-v1";
    const quotaWidgetStorageKey = "codex-quota-details-open-v1";
    let quotaRefreshTimer = null;
    let quotaPlacementObserver = null;
    let quotaPlacementPending = false;

    const quotaTone = (percent) => {
      if (!Number.isFinite(percent)) return "neutral";
      if (percent < 30) return "danger";
      if (percent < 60) return "warn";
      return "ok";
    };

    const getQuotaFooterMount = () => {
      if (typeof document?.querySelectorAll !== "function") return null;
      const profileButton = [...document.querySelectorAll("button")]
        .find((button) => button.getAttribute("aria-label") === "打开个人资料菜单");
      const navigation = profileButton?.closest?.(".sidebar-navigation");
      if (!profileButton || !navigation) return null;
      let footer = profileButton;
      while (footer?.parentElement) {
        const rect = footer.getBoundingClientRect();
        if (rect.height >= 32 && rect.height <= 100 && rect.bottom >= window.innerHeight - 2) break;
        footer = footer.parentElement;
      }
      const footerHeight = footer?.getBoundingClientRect?.().height;
      return Number.isFinite(footerHeight) && footerHeight > 0 ? { navigation, footerHeight } : null;
    };

    const placeQuotaWidget = () => {
      if (typeof document?.getElementById !== "function") return;
      const host = document.getElementById(quotaWidgetHostId);
      if (!host) return;
      const mount = getQuotaFooterMount();
      if (mount) {
        if (host.parentElement !== mount.navigation) mount.navigation.appendChild(host);
        host.style.cssText = "position:absolute;inset-inline:0;bottom:" + Math.round(mount.footerHeight + 3) + "px;z-index:21;display:block;min-width:0;pointer-events:auto;";
        const hostHeight = Math.ceil(host.getBoundingClientRect().height || 36);
        mount.navigation.style.setProperty(
          "--sidebar-footer-height",
          Math.ceil(mount.footerHeight + hostHeight + 3) + "px",
        );
        const nativeStyles = getComputedStyle(mount.navigation);
        const nativeToken = (name, fallback) => nativeStyles.getPropertyValue(name).trim() || fallback;
        host.style.setProperty("--quota-surface", nativeToken("--color-token-side-bar-background", "#f6f6f6"));
        host.style.setProperty("--quota-hover", nativeToken("--color-token-list-hover-background", "rgba(26, 28, 31, 0.053)"));
        host.style.setProperty("--quota-divider", nativeToken("--color-token-border-default", "rgba(26, 28, 31, 0.078)"));
        host.style.setProperty("--quota-detail-surface", nativeToken("--app-color-background-elevated-secondary-opaque", "#fff"));
        host.style.setProperty("--quota-detail-border", nativeToken("--color-token-border-heavy", "rgba(26, 28, 31, 0.117)"));
        host.dataset.dock = "footer-section";
      } else {
        // Fallback only during the first shell paint; the observer below moves
        // the card into the fixed sidebar footer slot as soon as it appears.
        host.style.position = "fixed";
        host.style.bottom = "14px";
        host.style.left = "16px";
        host.style.width = "224px";
        host.dataset.dock = "fallback";
      }
    };

    const formatQuotaUpdateTime = (value) => {
      try {
        return new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(value));
      } catch { return "刚刚"; }
    };

    const ensureQuotaWidget = () => {
      if (
        typeof document?.getElementById !== "function" ||
        typeof document?.createElement !== "function" ||
        !document.body
      ) return null;
      const existing = document.getElementById(quotaWidgetHostId);
      if (existing?.dataset.layoutVersion === quotaWidgetLayoutVersion) { placeQuotaWidget(); return existing; }
      existing?.remove();
      const host = document.createElement("section");
      if (typeof host?.attachShadow !== "function" || typeof host?.setAttribute !== "function") return null;
      host.id = quotaWidgetHostId;
      host.dataset.layoutVersion = quotaWidgetLayoutVersion;
      host.setAttribute("aria-label", "API 额度概览");
      host.style.cssText = "display:block;min-width:0;pointer-events:auto;";
      const shadow = host.attachShadow({ mode: "open" });
      shadow.innerHTML = '<style>' +
        ':host{all:initial;color-scheme:light dark;--quota-surface:#f6f6f6;--quota-hover:rgba(26,28,31,.053);--quota-divider:rgba(26,28,31,.078);--quota-detail-surface:#fff;--quota-detail-border:rgba(26,28,31,.117);font-family:"Segoe UI Variable","Segoe UI","Microsoft YaHei UI",sans-serif}' +
        '*{box-sizing:border-box}' +
        '.panel{position:relative;margin:0;background:var(--quota-surface)}.summary{appearance:none;width:100%;min-height:36px;display:flex;align-items:center;padding:7px 16px;border:0;border-top:1px solid var(--quota-divider);border-radius:0;background:var(--quota-surface);color:#1a1c1f;cursor:pointer;text-align:left;font:inherit}.summary:hover{background:var(--quota-hover)}.summary:focus-visible{outline:2px solid #6b7cff;outline-offset:-2px}' +
        '.title{font-size:12px;font-weight:430;white-space:nowrap}.summary-values{flex:0 0 auto;display:flex;align-items:center;justify-content:flex-start;gap:12px;margin-inline:auto;color:#1a1c1f;font-size:13px;font-weight:430;font-variant-numeric:tabular-nums}.provider-summary{display:inline-flex;align-items:center;gap:5px;white-space:nowrap;min-width:0}.provider-icon{display:block;width:13px;height:13px;flex:0 0 13px;fill:currentColor;color:#1a1c1f}.provider-icon.zai{width:14px;height:14px;flex-basis:14px}.provider-icon.deepseek{color:#4d6bfe}.provider-value{font:inherit;color:#1a1c1f;letter-spacing:-.15px;font-weight:500}' +
        '.detail{display:none;position:absolute;inset-inline:8px;bottom:43px;overflow:hidden;border:1px solid var(--quota-detail-border);border-radius:24px;background:var(--quota-detail-surface);color:#1f2937;box-shadow:0 12px 30px rgba(15,23,42,.13)}.panel.open .detail{display:block}' +
        '.head{min-height:40px;display:flex;align-items:center;gap:8px;padding:12px 16px 9px;border-bottom:1px solid rgba(17,24,39,.11)}.updated{font-size:10px;color:#6b7280;font-variant-numeric:tabular-nums;flex:1;text-align:right}.icon{appearance:none;width:24px;height:24px;border:0;border-radius:8px;background:transparent;color:#6b7280;cursor:pointer;font-size:16px;line-height:1}.icon:hover{background:rgba(17,24,39,.07);color:#111827}' +
        '.rows{padding:5px 16px 10px}.row{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px;align-items:center;min-height:35px;border-bottom:1px solid rgba(17,24,39,.065)}.row:last-child{border-bottom:0}.label{min-width:0;font-size:12px;color:#4b5563;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.hint{margin-left:4px;color:#9ca3af;font-size:10px}.value{font-size:14px;font-weight:650;letter-spacing:-.01em;font-variant-numeric:tabular-nums;color:#374151}.value.ok{color:#1d6b54}.value.warn{color:#9a6700}.value.danger{color:#b42318}.value.neutral{color:#6b7280}.error{padding:7px 16px 12px;color:#b42318;font-size:10px;line-height:1.35;display:none}.error.visible{display:block}' +
        '@media (prefers-color-scheme:dark){.summary{color:#eef1f5}.summary-values,.provider-value{color:#eef1f5}.provider-icon{color:#eef1f5}.provider-icon.deepseek{color:#77ace2}.detail{color:#edf0f5;box-shadow:0 10px 28px rgba(0,0,0,.34)}.head,.row{border-color:rgba(255,255,255,.09)}.updated,.label{color:#aab2bf}.hint{color:#7f8997}.icon{color:#aab2bf}.icon:hover{background:rgba(255,255,255,.09);color:#fff}.value{color:#e7eaf0}.value.ok{color:#7ed3b5}.value.warn{color:#f3c66d}.value.danger{color:#ff9b91}}' +
        '</style>' +
        '<div class="panel"><div class="detail" id="detail"><div class="head"><span class="title">API 额度</span><span class="updated" id="updated">读取中</span><button class="icon" id="refresh" title="刷新额度" aria-label="刷新额度">↻</button></div><div class="rows"><div class="row"><span class="label">OpenAI<span class="hint">周额度</span></span><strong class="value neutral" id="openai">—</strong></div><div class="row"><span class="label">GLM<span class="hint">5小时 / 周</span></span><strong class="value neutral" id="glm">—</strong></div><div class="row"><span class="label">DeepSeek<span class="hint">余额</span></span><strong class="value neutral" id="deepseek">—</strong></div></div><div class="error" id="error"></div></div><button class="summary" id="toggle" aria-expanded="false"><span class="title">API 额度</span><span class="summary-values" id="summary-values"><span class="provider-summary" title="OpenAI"><svg class="provider-icon openai" viewBox="0 0 24 24" role="img" aria-label="OpenAI"><path d="M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.066.066 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z"/></svg><strong class="provider-value" id="summary-openai">—</strong></span><span class="provider-summary" title="Z.ai GLM"><svg class="provider-icon zai" viewBox="0 0 24 24" role="img" aria-label="Z.ai"><path d="M12.105 2L9.927 4.953H.653L2.83 2h9.276zM23.254 19.048L21.078 22h-9.242l2.174-2.952h9.244zM24 2L9.264 22H0L14.736 2H24z"/></svg><strong class="provider-value" id="summary-glm">—</strong></span><span class="provider-summary" title="DeepSeek"><svg class="provider-icon deepseek" viewBox="0 0 24 24" role="img" aria-label="DeepSeek"><path d="M23.748 4.651c-.254-.124-.364.113-.512.233-.051.04-.094.09-.137.137-.372.397-.806.657-1.373.626-.829-.046-1.537.214-2.163.848-.133-.782-.575-1.248-1.247-1.548-.352-.155-.708-.311-.955-.65-.172-.24-.219-.509-.305-.774-.055-.16-.11-.323-.293-.35-.2-.031-.278.136-.356.276-.313.572-.434 1.202-.422 1.84.027 1.436.633 2.58 1.838 3.393.137.094.172.187.129.323-.082.28-.18.553-.266.833-.055.179-.137.218-.328.14a5.5 5.5 0 0 1-1.737-1.179c-.857-.828-1.631-1.743-2.597-2.46a12 12 0 0 0-.689-.47c-.985-.957.13-1.743.387-1.836.27-.098.094-.433-.778-.428-.872.003-1.67.295-2.687.685a3 3 0 0 1-.465.136 9.6 9.6 0 0 0-2.883-.101c-1.885.21-3.39 1.1-4.497 2.622C.082 8.776-.231 10.854.152 13.02c.403 2.284 1.568 4.175 3.36 5.653 1.857 1.533 3.997 2.284 6.438 2.14 1.482-.085 3.132-.284 4.994-1.86.47.234.962.328 1.78.398.629.058 1.235-.031 1.705-.129.735-.155.684-.836.418-.961-2.155-1.004-1.682-.595-2.112-.926 1.095-1.295 2.768-3.598 3.284-6.733.05-.346.115-.834.108-1.114-.004-.171.035-.238.23-.257a4.2 4.2 0 0 0 1.545-.475c1.397-.763 1.96-2.016 2.093-3.517.02-.23-.004-.467-.247-.588M11.58 18.168c-2.088-1.642-3.101-2.183-3.52-2.16-.39.024-.32.472-.234.763.09.288.207.487.371.74.114.167.192.416-.113.603-.673.416-1.842-.14-1.897-.168-1.361-.801-2.5-1.86-3.301-3.306-.775-1.393-1.225-2.888-1.299-4.482-.02-.385.094-.522.477-.592a4.7 4.7 0 0 1 1.53-.038c2.131.311 3.946 1.264 5.467 2.774.868.86 1.525 1.887 2.202 2.89.72 1.066 1.494 2.082 2.48 2.915.348.291.626.513.892.677-.802.09-2.14.109-3.055-.615zm1.001-6.44a.306.306 0 0 1 .415-.287.3.3 0 0 1 .113.074.3.3 0 0 1 .086.214c0 .17-.136.307-.308.307a.303.303 0 0 1-.306-.307m3.11 1.596c-.2.081-.4.151-.591.16a1.25 1.25 0 0 1-.798-.254c-.274-.23-.47-.358-.551-.758a1.7 1.7 0 0 1 .015-.588c.07-.327-.007-.537-.238-.727-.188-.156-.426-.199-.689-.199a.6.6 0 0 1-.254-.078.253.253 0 0 1-.114-.358 1 1 0 0 1 .192-.21c.356-.202.767-.136 1.146.016.352.144.618.408 1.001.782.392.451.462.576.685.915.176.264.336.536.446.848.066.194-.02.353-.25.45"/></svg><strong class="provider-value" id="summary-deepseek">—</strong></span></span><span class="chevron" id="chevron">⌃</span></button></div>';
      document.body.appendChild(host);
      shadow.getElementById("chevron")?.remove();
      const panel = shadow.querySelector(".panel");
      const toggle = shadow.getElementById("toggle");
      const setDetailOpen = (open) => {
        panel.classList.toggle("open", open);
        toggle.setAttribute("aria-expanded", open ? "true" : "false");
        try { localStorage.setItem(quotaWidgetStorageKey, open ? "1" : "0"); } catch {}
      };
      try { setDetailOpen(localStorage.getItem(quotaWidgetStorageKey) === "1"); } catch {}
      toggle.addEventListener("click", () => setDetailOpen(!panel.classList.contains("open")));
      shadow.getElementById("refresh").addEventListener("click", () => refreshQuotaWidget(true));
      placeQuotaWidget();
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
        updateQuotaWidgetValue(shadow, "openai", Number.isFinite(remaining) ? Math.round(remaining) + "%" : "—", remaining);
        shadow.getElementById("summary-openai").textContent = Number.isFinite(remaining) ? Math.round(remaining) + "%" : "—";
      } else { updateQuotaWidgetValue(shadow, "openai", "暂不可读", NaN); shadow.getElementById("summary-openai").textContent = "—"; problems.push("OpenAI"); }
      if (snapshot?.glm?.ok) {
        const fiveHour = Number(snapshot.glm.data?.fiveHour?.remainingPercent);
        const weekly = Number(snapshot.glm.data?.weekly?.remainingPercent);
        updateQuotaWidgetValue(shadow, "glm", Math.round(fiveHour) + "% / " + Math.round(weekly) + "%", Math.min(fiveHour, weekly));
        shadow.getElementById("summary-glm").textContent = (Number.isFinite(fiveHour) ? Math.round(fiveHour) : "—") + "/" + (Number.isFinite(weekly) ? Math.round(weekly) : "—") + "%";
      } else { updateQuotaWidgetValue(shadow, "glm", "暂不可读", NaN); shadow.getElementById("summary-glm").textContent = "—"; problems.push("GLM"); }
      if (snapshot?.deepseek?.ok) {
        const total = Number(snapshot.deepseek.data?.total);
        updateQuotaWidgetValue(shadow, "deepseek", Number.isFinite(total) ? "¥" + total.toFixed(2) : "—", total > 0 ? 100 : 0);
        shadow.getElementById("summary-deepseek").textContent = Number.isFinite(total) ? "¥" + total.toFixed(2) : "—";
      } else { updateQuotaWidgetValue(shadow, "deepseek", "暂不可读", NaN); shadow.getElementById("summary-deepseek").textContent = "—"; problems.push("DeepSeek"); }
      error.textContent = problems.length ? problems.join("、") + " 暂时无法读取；可点刷新重试。" : "";
      error.classList.toggle("visible", problems.length > 0);
      shadow.getElementById("updated").textContent = formatQuotaUpdateTime(snapshot?.generatedAt ?? Date.now());
      shadow.getElementById("toggle").setAttribute("aria-label", "API 额度：OpenAI、Z.ai GLM、DeepSeek");
    };

    const renderQuotaWidgetError = (reason) => {
      const host = ensureQuotaWidget();
      if (!host) return;
      const shadow = host.shadowRoot;
      shadow.getElementById("error").textContent = "本机额度服务不可用；请从多模型入口重新启动。";
      shadow.getElementById("error").classList.add("visible");
      shadow.getElementById("updated").textContent = "读取失败";
      for (const id of ["openai", "glm", "deepseek"]) updateQuotaWidgetValue(shadow, id, "暂不可读", NaN);
      for (const id of ["summary-openai", "summary-glm", "summary-deepseek"]) shadow.getElementById(id).textContent = "—";
      diagnostics.lastQuotaWidgetError = String(reason?.message ?? reason ?? "unknown");
    };

    const refreshQuotaWidget = async (manual = false) => {
      const host = ensureQuotaWidget();
      if (!host || host.dataset.refreshing === "1") return;
      host.dataset.refreshing = "1";
      const refresh = host.shadowRoot.getElementById("refresh");
      refresh.disabled = true;
      try { renderQuotaWidget(await sendRequest("codex/quota/read", {}, manual ? 30_000 : 22_000)); }
      catch (error) { renderQuotaWidgetError(error); }
      finally { refresh.disabled = false; delete host.dataset.refreshing; }
    };

    const startQuotaWidget = () => {
      if (!ensureQuotaWidget()) return;
      placeQuotaWidget();
      // The sidebar profile footer mounts after the first shell paint.
      // Re-checking keeps this independent category above that fixed footer.
      setTimeout(placeQuotaWidget, 250);
      setTimeout(placeQuotaWidget, 1_500);
      setTimeout(placeQuotaWidget, 4_000);
      if (!quotaPlacementObserver && typeof MutationObserver !== "undefined") {
        quotaPlacementObserver = new MutationObserver(() => {
          if (quotaPlacementPending) return;
          quotaPlacementPending = true;
          setTimeout(() => {
            quotaPlacementPending = false;
            placeQuotaWidget();
          }, 0);
        });
        quotaPlacementObserver.observe(document.body, { childList: true, subtree: true });
      }
      refreshQuotaWidget();
      if (!quotaRefreshTimer) quotaRefreshTimer = setInterval(() => {
        if (!document.hidden) refreshQuotaWidget();
      }, 120_000);
    };
    if (typeof document !== "undefined" && document.body) startQuotaWidget();
    else if (typeof window !== "undefined") window.addEventListener("DOMContentLoaded", startQuotaWidget, { once: true });
    if (typeof window !== "undefined") window.addEventListener("resize", placeQuotaWidget, { passive: true });

    diagnostics.interruptTurn = (threadId, turnId) => {
      if (typeof threadId !== "string" || !threadId || typeof turnId !== "string" || !turnId) {
        return Promise.reject(new Error("A concrete task ID and turn ID are required."));
      }
      return sendRequest("turn/interrupt", { threadId, turnId });
    };

    const turnKey = (threadId, turnId) => threadId + "\u0000" + turnId;
    const waitForTurnCompleted = (threadId, turnId, timeoutMs = 120_000) => {
      const key = turnKey(threadId, turnId);
      if (completedTurnEvents.has(key)) {
        const event = completedTurnEvents.get(key);
        completedTurnEvents.delete(key);
        return Promise.resolve(event);
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          turnWaiters.delete(key);
          reject(new Error("Provider handoff acknowledgement timed out."));
        }, timeoutMs);
        turnWaiters.set(key, {
          resolve(value) { clearTimeout(timer); resolve(value); },
        });
      });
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

    const buildBoundedHandoff = async (sourceThreadId, sourceThread) => {
      let turns = [];
      try {
        const page = await sendRequest("thread/turns/list", {
          threadId: sourceThreadId,
          limit: handoffTurnLimit,
          sortDirection: "desc",
          itemsView: "full",
        });
        turns = Array.isArray(page?.data) ? page.data : [];
      } catch {}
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
        const remaining = handoffMaxChars - used;
        if (remaining <= 256) break;
        const text = message.text.slice(-Math.max(256, remaining - 40));
        kept.push({ role: message.role, text });
        used += text.length + 40;
      }
      kept.reverse();
      const packet = {
        version: 2,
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
          maxChars: handoffMaxChars,
        },
        messages: kept,
      };
      return [
        "你正在接续另一项 Codex 任务。以下是定长交接包，只包含最近的用户与助手文本；项目文件和项目状态仍是当前事实来源。",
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

    const restoreSourceModel = async (threadId, model) => {
      if (!threadId || !model) return;
      const key = threadId + "\u0000" + model;
      suppressedSettings.add(key);
      try {
        await sendRequest("thread/settings/update", { threadId, model, __codexProviderSwitchBypass: true });
      } finally {
        setTimeout(() => suppressedSettings.delete(key), 1_000);
      }
    };

    const runProviderSwitch = async (request) => {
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
      providerSwitch.lastSourceThreadId = sourceThreadId;
      providerSwitch.lastModel = targetModel;
      providerSwitch.lastProvider = targetProvider;
      providerSwitch.lastReuseError = null;
      providerSwitch.lastError = null;
      let sourceThread;
      let targetVerified = false;
      let targetThreadId = null;
      try {
        sourceThread = (await sendRequest("thread/read", {
          threadId: sourceThreadId,
          includeTurns: false,
        }))?.thread;
        if (!sourceThread) throw new Error("Source task could not be read.");
        if (providerForThread(sourceThread) === targetProvider) {
          await sendRequest("thread/settings/update", {
            ...requestedSettings,
            threadId: sourceThreadId,
            model: targetModel,
            __codexProviderSwitchBypass: true,
          });
          providerSwitch.status = "same_provider";
          return;
        }

        providerSwitch.status = "handoff";
        showStatus("正在切换模型并准备精简交接…");
        const developerInstructions = await buildBoundedHandoff(sourceThreadId, sourceThread);
        const { familyId, family } = familyForSource(sourceThread);
        const pairedThreadId = family.providers[targetProvider];
        let startedThread = null;
        let reusedTarget = false;
        if (pairedThreadId && pairedThreadId !== sourceThreadId) {
          try {
            await sendRequest("thread/unarchive", { threadId: pairedThreadId });
            const paired = (await sendRequest("thread/resume", {
              threadId: pairedThreadId,
              model: targetModel,
            }, 20_000))?.thread;
            const pairedProvider = providerForThread(paired);
            if (!paired || (pairedProvider && pairedProvider !== targetProvider)) {
              throw new Error("Stored provider pair is unavailable or has the wrong provider.");
            }
            startedThread = { ...paired, model: targetModel };
            reusedTarget = true;
            providerSwitch.reused += 1;
          } catch (error) {
            providerSwitch.lastReuseError = error instanceof Error ? error.message : String(error);
            forgetProviderThread(familyId, family, targetProvider, pairedThreadId);
          }
        }
        if (!startedThread) {
          const startResult = await sendRequest("thread/start", {
            model: targetModel,
            modelProvider: targetProvider,
            cwd: sourceThread.cwd ?? null,
            projectId: sourceThread.projectId ?? null,
            developerInstructions,
          }, 20_000);
          startedThread = startResult?.thread ?? startResult;
          providerSwitch.created += 1;
        }
        if (!startedThread?.id || startedThread.id === sourceThreadId) {
          throw new Error("Provider handoff did not identify the target task.");
        }
        targetThreadId = startedThread.id;
        registerProviderThread(familyId, family, targetProvider, targetThreadId);
        window.postMessage({
          type: "mcp-notification",
          method: "thread/started",
          params: { thread: startedThread },
        }, "*");
        await pause(200);
        const targetThread = (await sendRequest("thread/read", {
          threadId: targetThreadId,
          includeTurns: false,
        }))?.thread;
        if (
          targetThread?.model !== targetModel ||
          providerForThread(targetThread) !== targetProvider
        ) {
          throw new Error(
            "Target verification failed: " +
            String(targetThread?.modelProvider) + "/" +
            String(targetThread?.model),
          );
        }
        targetVerified = true;
        providerSwitch.lastTargetThreadId = targetThreadId;
        const cleanupErrors = [];
        if (sourceThread.name) {
          try {
            await sendRequest("thread/name/set", {
              threadId: targetThreadId,
              name: sourceThread.name.replace(/ \(\d+\)$/, ""),
            });
          } catch (cleanupError) {
            cleanupErrors.push(cleanupError);
          }
        }
        await openThreadInCurrentWindow(targetThreadId);
        await pause(250);
        const acknowledgement = await sendRequest("turn/start", {
          threadId: targetThreadId,
          effort: "low",
          input: [{
            type: "text",
            text: reusedTarget
              ? developerInstructions + "\\n\\n已切回这个供应商的配对任务。请先核对以上最新增量交接，然后用一句话确认已接续并等待用户下一条指令。"
              : "已建立这个供应商的配对任务，并载入精简交接。请先核对交接内容，然后用一句话确认已接续并等待用户下一条指令。",
          }],
        }, 20_000);
        const turnId = acknowledgement?.turn?.id ?? acknowledgement?.id;
        if (!turnId) throw new Error("Handoff acknowledgement did not return a turn id.");
        const completed = await waitForTurnCompleted(targetThreadId, turnId);
        if (completed?.params?.turn?.status !== "completed") {
          throw new Error(
            "Handoff acknowledgement failed: " +
            String(completed?.params?.turn?.error?.message ?? completed?.params?.turn?.status ?? "unknown"),
          );
        }
        try {
          await sendRequest("thread/archive", { threadId: sourceThreadId });
        } catch (cleanupError) {
          cleanupErrors.push(cleanupError);
        }
        if (!cleanupErrors.length) {
          providerSwitch.status = "completed";
          providerSwitch.completed += 1;
          showStatus(reusedTarget ? "已切回配对任务并载入增量交接。" : "模型已切换，已建立配对任务。" );
        } else {
          providerSwitch.status = "completed_cleanup_pending";
          providerSwitch.completed += 1;
          providerSwitch.lastError = cleanupErrors
            .map((error) => String(error?.message ?? error))
            .join("; ");
          showStatus("模型已切换；旧任务整理尚未完成。", true);
        }
      } catch (error) {
        providerSwitch.status = "failed";
        providerSwitch.failures += 1;
        providerSwitch.lastError = String(error?.message ?? error);
        if (targetThreadId) {
          try { await sendRequest("thread/archive", { threadId: targetThreadId }); } catch {}
          try { await openThreadInCurrentWindow(sourceThreadId); } catch {}
        }
        if (!targetVerified && sourceThread?.model) {
          try {
            await pause(200);
            await restoreSourceModel(sourceThreadId, sourceThread.model);
          } catch (restoreError) {
            providerSwitch.lastRestoreError = String(restoreError?.message ?? restoreError);
          }
        }
        showStatus("模型切换未完成，已保留原任务。请重试。", true);
      } finally {
        activeSwitches.delete(sourceThreadId);
      }
    };

    window.addEventListener("message", (event) => {
      const data = event.data;
      if (data?.type === "mcp-response") {
        const message = data.message;
        const pending = pendingRequests.get(message?.id);
        if (pending) {
          pendingRequests.delete(message.id);
          if (message.error) pending.reject(new Error(message.error.message ?? JSON.stringify(message.error)));
          else pending.resolve(message.result);
        }
      }
      if (data?.type === "mcp-notification" && data.method === "turn/completed") {
        const threadId = data.params?.threadId;
        const turnId = data.params?.turn?.id;
        if (threadId && turnId) {
          const key = turnKey(threadId, turnId);
          const waiter = turnWaiters.get(key);
          if (waiter) {
            turnWaiters.delete(key);
            waiter.resolve(data);
          } else {
            completedTurnEvents.set(key, data);
          }
        }
      }
      if (data?.type === "codex-provider-switch-request") {
        void runProviderSwitch(data);
      }
    });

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
          diagnostics.effectiveDefaultModel = additionalModels.includes(
            candidate.value.default_model,
          )
            ? candidate.value.default_model
            : additionalModels[0] ?? candidate.value.default_model;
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

    const instances = new Proxy({}, {
      set(target, property, value) {
        patch(value);
        target[property] = value;
        return true;
      },
    });
    const base = { instances };
    const proxy = new Proxy(base, {
      set(target, property, value) {
        if (property === "firstInstance") patch(value);
        if (property === "instances" && value && value !== instances) {
          for (const client of Object.values(value)) patch(client);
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
          for (const [key, item] of Object.entries(value)) {
            proxy[key] = item;
          }
        }
      },
    });

    Object.defineProperty(globalThis, "__CODEX_MODEL_PICKER_OVERRIDE__", {
      configurable: true,
      value: diagnostics,
    });
  })();`;
}
