const TRANSIENT_PROVIDER_ROUTER_STATUSES = new Set([
  "waiting",
  "electron_unavailable",
  "handler_map_unavailable",
  "handler_waiting",
]);

export function isRetryableProviderRouterStatus(status) {
  return TRANSIENT_PROVIDER_ROUTER_STATUSES.has(status);
}
