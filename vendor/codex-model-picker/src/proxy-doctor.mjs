import { createCdpClient } from "./cdp-client.mjs";
import { fetchDevToolsTargets, selectCodexTaskPage } from "./devtools.mjs";
import { APP_SERVER_PROXY_VERSION } from "../../../scripts/app-server-proxy-core.mjs";

export async function verifyAppServerProxy(port, expectedProviders = []) {
  const deadline = Date.now() + 20_000;
  let page;
  while (Date.now() < deadline) {
    try {
      page = selectCodexTaskPage(await fetchDevToolsTargets(port, { timeoutMs: 1_000 }));
      if (page) break;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (!page) throw new Error("Codex 页面调试入口未就绪，无法校验多模型路由。");
  const cdp = createCdpClient(page.webSocketDebuggerUrl);
  await cdp.opened;
  try {
    await cdp.send("Runtime.enable");
    const expression = `new Promise((resolve, reject) => {
      const id = "picker-router-doctor-" + Date.now() + "-" + Math.random().toString(36).slice(2);
      const timer = setTimeout(() => { window.removeEventListener("message", onMessage); reject(new Error("路由健康检查超时")); }, 8000);
      function onMessage(event) {
        const data = event.data;
        if (data?.type !== "mcp-response" || data.message?.id !== id) return;
        clearTimeout(timer);
        window.removeEventListener("message", onMessage);
        if (data.message.error) reject(new Error(data.message.error.message || "路由未就绪"));
        else resolve(data.message.result);
      }
      window.addEventListener("message", onMessage);
      Promise.resolve(window.electronBridge?.sendMessageFromView?.({
        type: "mcp-request", hostId: "local",
        request: { id, method: "codex/provider-router/status", params: {} },
        priority: "interactive", source: "thread",
      })).catch((error) => { clearTimeout(timer); window.removeEventListener("message", onMessage); reject(error); });
    })`;
    const result = await cdp.send("Runtime.evaluate", {
      expression, awaitPromise: true, returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    }
    const status = result.result?.value;
    if (status?.status !== "active" || status.version !== APP_SERVER_PROXY_VERSION) {
      throw new Error(`多模型后端代理状态异常：${JSON.stringify(status)}`);
    }
    for (const provider of expectedProviders) {
      if (!status.providerIds?.includes(provider)) {
        throw new Error(`多模型后端代理缺少供应商 ${provider}。`);
      }
    }
    return status;
  } finally {
    cdp.close();
  }
}
