// Self-contained helpers are shared by the injected UI and behavioral tests.
export function describeResetCheck(payload, now = Date.now(), timing = null) {
  const signal = payload?.signals?.find(Boolean);
  const at = Date.parse(signal?.publishedAt || "");
  const historical = Number.isFinite(at) && now-at > 48*3600000;
  const completed = ["reset_confirmed","reset_contextual","credit_granted"].includes(signal?.category);
  const failed = payload?.sourceHealth?.ok === false;
  const expired = !completed && Number.isFinite(timing?.dueAt) &&
    now >= Math.max(timing.dueAt,Number.isFinite(timing.alternativeAt) ? timing.alternativeAt : timing.dueAt);
  const parts = Number.isFinite(at) ? Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone:"Asia/Shanghai",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23",
  }).formatToParts(at).map(p=>[p.type,p.value])) : null;
  const date = parts ? parts.month+"-"+parts.day+" "+parts.hour+":"+parts.minute : "";
  const labels = {reset_confirmed:"Tibo 已确认重置完成",reset_contextual:"重置完成信号",
    reset_scheduled:"Tibo 已预告重置",reset_hint:"疑似重置提示",
    credit_granted:"重置机会已发",pre_credit:"重置机会将发"};
  const oldLabel = completed ? (signal?.category === "credit_granted" ? "上次重置机会发放" : "上次重置") : "上次重置预告";
  let summary = signal ? (historical ? oldLabel : labels[signal.category] || "重置信号") +
    (date ? " · "+date : "") + (failed ? " · 待更新" : "") :
    failed ? "重置消息暂不可用" : "本次未检出重置信号";
  if(signal && !completed && Number.isFinite(timing?.dueAt))
    summary=(expired ? "预告已过 · " : "重置预告 · ")+timing.estimateLabel+(failed ? " · 待更新" : "");
  const feedback = failed ? (signal ? "刷新失败 · 已保留上次记录" : "刷新失败 · 暂无可用记录") :
    payload?.refresh?.status === "updated" ? (historical ? "已找回上次重置记录" : "已更新重置消息") :
    "已核对 · 未检出新增";
  return {signal,historical,completed,expired,summary,feedback,
    state:failed ? "down" : historical || !signal ? "idle" : completed && signal.category!=="reset_contextual" ? "active" : "hint",
    showTiming:!!signal && !completed && (!historical || expired),
    showForecast:!!signal && !completed && !historical && !expired};
}

export function nextResetCheckDelay(payload,now=Date.now()) {
  if(payload?.sourceHealth?.requestFailed || !Number.isFinite(payload?.fetchedAt)) return 120250;
  return Math.max(1000,120250-(now-payload.fetchedAt));
}

export function createResetRefreshController({read,apply,onState=()=>{},cached=()=>null,clock=Date.now}) {
  let inflight=null, manualRequested=false;
  return {
    refresh(manual=false) {
      manualRequested ||= manual;
      onState({busy:true,manual:manualRequested});
      if(inflight) return inflight;
      inflight=(async()=>{
        let payload;
        try { payload=await read(manual); }
        catch {
          const old=cached();
          payload={...old,refresh:{status:"failed"},sourceHealth:{...old?.sourceHealth,
            ok:false,requestFailed:true,checkedAt:new Date(clock()).toISOString()}};
        }
        try { apply(payload); return payload; }
        finally { onState({busy:false,manual:manualRequested,payload}); }
      })().finally(()=>{inflight=null;manualRequested=false;});
      return inflight;
    },
  };
}
