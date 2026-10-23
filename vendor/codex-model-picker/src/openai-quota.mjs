// Shared with the injected renderer. Return quota fields only, never account IDs
// or reset-credit identifiers from the native response.
export function parseNativeOpenAIQuota(payload, now = Date.now()) {
  const limit = payload?.rateLimitsByLimitId?.codex ?? payload?.rateLimits;
  if (!limit || (limit.limitId && limit.limitId !== "codex")) throw new Error("Codex account quota is unavailable");
  const weekly = [limit.primary, limit.secondary].find(w => Number(w?.windowDurationMins) === 10080);
  const used = weekly?.usedPercent;
  if (used === null || used === undefined || used === "" || !Number.isFinite(Number(used)) || Number(used) < 0 || Number(used) > 100)
    throw new Error("Native weekly quota window is unavailable");
  const reset = weekly.resetsAt;
  const resetsAt = reset !== null && reset !== undefined && reset !== "" && Number.isFinite(Number(reset)) ? Number(reset)*1000 : null;
  return { ok:true, stale:false, source:"Codex 原生实时额度", observedAt:new Date(now).toISOString(),
    data:{ usedPercent:Number(used), remainingPercent:100-Number(used), resetsAt, observedAt:new Date(now).toISOString(), plan:limit.planType ?? null, limitId:"codex" } };
}
