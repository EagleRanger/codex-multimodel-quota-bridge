// Self-contained: also embedded in the renderer without a module loader.
export function describeResetTiming(signal, now = Date.now()) {
  const text = String(signal?.body || signal?.title || "").trim();
  const published = Date.parse(signal?.publishedAt ?? "");
  const format = value => new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(new Date(value));
  const result = {
    publishedLabel: Number.isFinite(published) ? format(published) : "尚未读取到公告",
    originalTiming: "尚未读到具体时间", estimateLabel: "暂无可靠估计",
    note: "有明确预告后自动换算为北京时间。", dueAt: null, alternativeAt: null,
    kind: "unknown", expired: false, status: signal ? "等待进一步公告" : "暂无重置公告", text,
  };
  if (["reset_confirmed","reset_contextual","credit_granted"].includes(signal?.category)) {
    const inferred = signal.category === "reset_contextual";
    result.status = inferred ? "出现完成信号" : signal.category === "reset_confirmed" ? "已有完成公告" : "重置机会已发放";
    result.originalTiming = signal.category === "credit_granted" ? "已发放重置机会" : "预告见关联原帖";
    result.estimateLabel = "无需估算";
    result.note = inferred ? "本轮已有完成信号，并非新一轮重置；个人到账以额度为准。" : "公告发布时间不等于每个账号的实际到账时间。";
    for (const p of (signal.context || []).slice(0,3)) {
      const planned = describeResetTiming({body:p.body,publishedAt:p.publishedAt,category:"reset_scheduled"},now);
      if (!Number.isFinite(planned.dueAt)) continue;
      result.originalTiming = planned.originalTiming;
      result.estimateLabel = "原预告上限：" + planned.estimateLabel;
      if (planned.alternativeAt && planned.alternativeAt !== planned.dueAt)
        result.note += " 若 PST 泛指加州当地时间，原预告上限为 " + format(planned.alternativeAt) + " 前。";
      break;
    }
    return result;
  }
  if (!Number.isFinite(published) || !["reset_scheduled", "reset_hint", "pre_credit"].includes(signal?.category)) return result;
  result.status = "已预告，待确认完成";
  const finish = (dueAt, phrase, kind, note, alternativeAt = null) => {
    result.dueAt = dueAt; result.alternativeAt = alternativeAt; result.originalTiming = phrase;
    result.kind = kind;
    result.estimateLabel = format(dueAt) + (kind === "deadline" ? " 前" : " 左右");
    result.note = note;
    if (Number.isFinite(alternativeAt) && alternativeAt !== dueAt) {
      result.note += " 若 PST 泛指加州当地时间，则为 " + format(alternativeAt) + (kind === "deadline" ? " 前。" : " 左右。");
    }
    result.expired = now >= Math.max(dueAt, alternativeAt ?? dueAt);
    if (result.expired) result.status = "预告时间已过，尚待完成确认";
    return result;
  };
  // Relative time is anchored to publication, never to each refresh.
  const relative = text.match(/\b(in|within|over\s+the\s+next|in\s+the\s+next)\s+(?:the\s+next\s+)?(\d+(?:\.\d+)?)\s*(minutes?|mins?|hours?|hrs?)\b/i);
  if (relative) {
    const amount = Number(relative[2]);
    if (amount > 0 && amount <= 168) return finish(published + amount * (/^h/i.test(relative[3]) ? 3_600_000 : 60_000),
      relative[0], /within|next/i.test(relative[1]) ? "deadline" : "estimate", "按公告发布时间与原文时长换算；实际到账以完成通知或账号额度为准。");
  }
  // Explicit ISO date/time already carries an unambiguous offset.
  const iso = text.match(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2})\b/i);
  if (iso && Number.isFinite(Date.parse(iso[0]))) return finish(Date.parse(iso[0]), iso[0], /\bby\s*$/i.test(text.slice(0, iso.index)) ? "deadline" : "estimate", "按原文日期和时区换算；以实际完成通知为准。");
  const eod = text.match(/\b(?:by\s+)?(?:EOD|end\s+of\s+(?:the\s+)?day)\b/i);
  const clock = text.match(/\b(?:at|by|before|no\s+later\s+than|around)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(PST|PDT|PT|UTC|GMT)\b/i);
  const zone = (clock?.[4] ?? text.match(/\b(PST|PDT|PT|UTC|GMT)\b/i)?.[1])?.toUpperCase();
  if (!eod && !clock) return result;
  if (!zone) {
    result.originalTiming = eod?.[0] ?? "原文给出了时间，但未明确时区";
    result.note = "原文未说明时区，暂不换算具体北京时间。";
    return result;
  }
  // Avoid guessing an explicit calendar date not supported by this narrow parser.
  if (/\b(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|next\s+week|day\s+after\s+tomorrow)\b|\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d|\b\d{1,2}[/-]\d{1,2}\b|\b\d{4}-\d{2}-\d{2}\b/i.test(text)) {
    result.originalTiming = text;
    result.note = "原文包含指定日期，请核对下方原文；暂不自动推定日期。";
    return result;
  }
  const parts = value => Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(value)).filter(p => p.type !== "literal").map(p => [p.type, Number(p.value)]));
  const fixedOffsets = { PST: -8, PDT: -7, UTC: 0, GMT: 0 };
  const local = zone === "PT" ? parts(published) : (() => {
    const d = new Date(published + fixedOffsets[zone] * 3_600_000);
    return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
  })();
  let hour = eod ? 24 : Number(clock[1]), minute = eod ? 0 : Number(clock[2] ?? 0);
  if (!eod && (minute > 59 || hour > 23 || (clock[3] && (hour < 1 || hour > 12)))) return result;
  if (!eod && clock[3]) hour = hour % 12 + (/pm/i.test(clock[3]) ? 12 : 0);
  const tomorrow = /\btomorrow\b/i.test(text) ? 1 : 0;
  const wall = Date.UTC(local.year, local.month - 1, local.day + tomorrow, hour, minute);
  const pacificUtc = (targetWall = wall) => {
    let guess = targetWall + 8 * 3_600_000;
    for (let i = 0; i < 3; i++) {
      const p = parts(guess);
      const represented = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
      guess += targetWall - represented;
    }
    return guess;
  };
  const dueAt = zone === "PT" ? pacificUtc() : wall - fixedOffsets[zone] * 3_600_000;
  const pacificDate = parts(published);
  const alternativeAt = zone === "PST" ? pacificUtc(Date.UTC(pacificDate.year, pacificDate.month - 1, pacificDate.day + tomorrow, hour, minute)) : null;
  const phrase = (eod ? eod[0] + " " + zone : clock[0]) + (tomorrow ? " · tomorrow" : "");
  return finish(dueAt, phrase, eod || /^(?:by|before|no\s+later\s+than)\b/i.test(clock?.[0] ?? "") ? "deadline" : "estimate",
    (zone === "PST" ? "按原文 PST（UTC−8）换算。" : "按原文时区换算。") +
    (eod ? "“当天结束前”是预告上限，可能提前。" : "预告时间不保证所有账号同时到账。"), alternativeAt);
}

// A planning window, not a calibrated arrival prediction. Self-contained for injection.
export function describeResetOutlook(signal, timing, observations = [], now = Date.now()) {
  const format = value => new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai",
    month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(value));
  const result = { label: "暂无可靠历史估计", note: "", advice: "先整理有价值、可分批验收的待办；未到账前不要押注耗尽额度。", evidence: [], sampleCount: 0, watchAt: null };
  const published = Date.parse(signal?.publishedAt || "");
  const eventId = String(signal?.eventId || "");
  const records = (Array.isArray(observations) ? observations.slice(0, 100) : []).filter(r => {
    const at = Date.parse(r?.observedAt || ""), announced = Date.parse(r?.announcedAt || "");
    return /^tibo:\d+$/.test(r?.eventId || "") && ["own_account", "community_received", "community_pending", "official_completion"].includes(r?.kind) &&
      Number.isFinite(at) && Number.isFinite(announced) && at >= announced && at <= now &&
      r.eventType === "direct_reset" && typeof r.summary === "string" && r.summary.length <= 300;
  });
  const eventIds = new Set([eventId,signal?.rootEventId,...(signal?.context || []).map(p => "tibo:"+String(p.url || "").split("/").pop())]);
  const current = records.filter(r => eventIds.has(r.eventId)).sort((a,b) => Date.parse(b.observedAt)-Date.parse(a.observedAt));
  result.evidence = current.slice(0, 4).map(r => ({ text: format(Date.parse(r.observedAt)) + " · " + r.summary,
    url: /^https:\/\/(?:x\.com|community\.openai\.com)\//.test(r.sourceUrl || "") ? r.sourceUrl : null }));
  if (!signal || !Number.isFinite(published)) return result;
  const own = current.find(r => r.kind === "own_account");
  if (own) {
    result.ownObservedLabel = format(Date.parse(own.observedAt));
    result.label = format(Date.parse(own.observedAt)) + " 已恢复（你的反馈）";
    result.note = "这是你最迟已看到恢复的时间，不是全体账号的精确重置点；不再对本轮预测。";
    result.advice = "本轮旧额度使用窗口已结束；按当前实际余额安排任务，不必再为本轮突击消耗。";
    return result;
  }
  if (signal.category === "reset_contextual") {
    result.label = "出现完成信号，请核对个人额度";
    result.note = "";
    result.advice = "按当前实际剩余额度安排项目；不要再把原预告截止时间当作尚可消耗的窗口。";
    return result;
  }
  if (["reset_confirmed", "credit_granted"].includes(signal.category)) {
    result.label = "已有公告，请核对个人额度";
    result.advice = signal.category === "reset_confirmed" ? "本轮已确认完成；按当前实际剩余额度安排项目任务。" : "已发放可自选时间使用的重置机会；按账号实际显示安排使用。";
    return result;
  }
  if (timing?.expired) {
    result.label = "预告时间已过 · 尚未确认完成";
    result.note = "保留原预告时间，不自动顺延，也不把到点视为已到账。";
    result.advice = "原预告窗口已过；核对最新公告和个人额度，不再按旧时间安排突击消耗。";
    return result;
  }
  const received = current.find(r => r.kind === "community_received");
  if (received) {
    result.label = "已有网友反馈恢复 · 核对你的额度";
    result.note = "网友观测仅证明对应账号；不表示你仍有时间消耗重置前的额度。";
    return result;
  }
  if (!["reset_scheduled", "reset_hint"].includes(signal.category) || timing?.kind !== "deadline" ||
      !Number.isFinite(timing?.dueAt) || !/\b(?:EOD|end\s+of\s+(?:the\s+)?day)\b/i.test(timing.text || "") ||
      /banked|reset\s+(?:card|credit)/i.test(timing.text || "")) return result;
  // One sample per event, only evidence available before this announcement; no look-ahead.
  const groups = new Map();
  for (const r of records) {
    const at = Date.parse(r.observedAt), deadline = Date.parse(r.deadlineAt || "");
    if (eventIds.has(r.eventId) || r.scheduleKind !== "day_end" || r.kind === "community_pending" ||
        at >= published || published-at > 90*86400000 || !Number.isFinite(deadline) || Math.abs(at-deadline) > 24*3600000) continue;
    const previous = groups.get(r.eventId);
    if (!previous || at < Date.parse(previous.observedAt)) groups.set(r.eventId, r);
  }
  const samples = [...groups.values()];
  result.sampleCount = samples.length;
  if (samples.length < 2) { result.note = "可比历史事件不足 2 次；不据单条评论生成时段。"; return result; }
  const offsets = samples.map(r => (Date.parse(r.observedAt)-Date.parse(r.deadlineAt))/3600000);
  const early = Math.floor(Math.min(0, ...offsets)), late = Math.ceil(Math.max(0, ...offsets));
  const deadlines = [timing.dueAt, timing.alternativeAt].filter(Number.isFinite);
  const start = Math.max(published, Math.min(...deadlines)+early*3600000);
  const end = Math.max(...deadlines)+late*3600000;
  result.watchAt = start;
  result.label = format(start) + "—" + format(end) + "（低置信度参考）";
  result.note = samples.length + " 次同类事件，按历史观测相对截止时间的最早/最晚偏移取整；含时区假设及完成公告代理，不是到账概率。" +
    (early < 0 ? " 提前案例已计入。" : "") + (late > 0 ? " 延后确认案例也保留。" : "");
  result.advice = now > end ? "参考时段已过，不自动顺延；先核对账号和新公告。" :
    "最好在 " + format(start) + " 前准备好短批次高价值待办；这不是安全截止线，仍可能更早到账。保留必要额度，不自动启动项目。";
  result.evidence.push(...samples.slice(-4).map(r => ({ text: format(Date.parse(r.observedAt)) + " · " + r.summary,
    url: /^https:\/\/(?:x\.com|community\.openai\.com)\//.test(r.sourceUrl || "") ? r.sourceUrl : null })));
  return result;
}
