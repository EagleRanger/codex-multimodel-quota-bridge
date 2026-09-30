export async function fetchDevToolsTargets(
  port,
  { timeoutMs = 1_500 } = {},
) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid DevTools port: ${port}`);
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error(`Invalid DevTools timeout: ${timeoutMs}`);
  }

  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(new Error("DevTools request timed out.")),
    timeoutMs,
  );

  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`, {
      signal: controller.signal,
    });
    if (!response.ok) {
      return [];
    }

    const targets = await response.json();
    return Array.isArray(targets) ? targets : [];
  } finally {
    clearTimeout(timeout);
  }
}

export function selectCodexTaskPage(targets) {
  if (!Array.isArray(targets)) return null;
  const pages = targets.filter((target) =>
    target?.type === "page" &&
    typeof target.webSocketDebuggerUrl === "string" &&
    target.url?.startsWith("app://-/index.html"),
  );
  return pages.find((target) => target.url === "app://-/index.html")
    ?? pages.find((target) => !target.url.includes("initialRoute="))
    ?? pages.find((target) => !target.url.includes("avatar-overlay"))
    ?? pages[0]
    ?? null;
}

export function selectCodexAppPages(targets) {
  if (!Array.isArray(targets)) return [];
  return targets.filter((target) =>
    target?.type === "page" &&
    typeof target.webSocketDebuggerUrl === "string" &&
    target.url?.startsWith("app://"),
  );
}
