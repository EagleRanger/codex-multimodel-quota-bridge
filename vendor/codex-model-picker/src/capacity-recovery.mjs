// Self-contained so the same controller is tested in Node and injected into the renderer.
export function createCapacityRecovery({ request, switchTask, candidates, selected, notify, readLedger, writeLedger, pause = (ms) => new Promise(r => setTimeout(r, ms)) }) {
  const pending = new Map();
  const turns = new Map();
  const latestRequest = new Map();
  const busy = new Set();
  const ledger = readLedger() || {};
  let durable = true;
  const diagnostics = { version: 1, capturedRequests: 0, boundRequests: 0, handled: 0, replayed: 0, stopped: 0, last: null };
  const capacity = error => {
    if (!error || typeof error !== 'object') return false;
    const code = error.codexErrorInfo ?? error.code;
    if (['usageLimitExceeded', 'rateLimitExceeded', 'unauthorized', 'badRequest', 'contextWindowExceeded'].includes(code)) return false;
    return ['serverOverloaded', 'overloaded_error', 'model_capacity_exceeded'].includes(code) ||
      /(?:selected model is at capacity|model (?:is (?:currently )?)?at capacity|server (?:is (?:temporarily )?)?overloaded)/i.test(String(error.message || ''));
  };
  const save = () => {
    const keys = Object.keys(ledger);
    for (const key of keys.slice(0, Math.max(0, keys.length - 128))) delete ledger[key];
    try { writeLedger(ledger); } catch { durable = false; }
  };
  const finish = (key, status, reason) => {
    ledger[key] = { ...ledger[key], status, reason };
    save();
    diagnostics.last = { key, ...ledger[key] };
    if (status !== 'replayed') { diagnostics.stopped++; notify(reason, true); }
  };
  const readLast = async threadId => {
    const page = await request('thread/turns/list', { threadId, limit: 1, sortDirection: 'desc', itemsView: 'full' });
    return Array.isArray(page?.data) ? page.data[0] : Array.isArray(page?.turns) ? page.turns[0] : null;
  };
  const safeInput = (turn, snapshot) => {
    if (!snapshot || snapshot.recovery || !['failed', 'interrupted', 'cancelled'].includes(turn?.status)) return false;
    if (!Array.isArray(turn.items) || !turn.items.length) return false;
    if (turn.items.some(i => !['userMessage', 'reasoning'].includes(i.type))) return false;
    const users = turn.items.filter(i => i.type === 'userMessage');
    const input = snapshot.params.input;
    if (users.length !== 1 || !Array.isArray(input) || !input.length || snapshot.params.toolOutput) return false;
    if (input.some(i => i.type !== 'text' || typeof i.text !== 'string' || i.text_elements?.length)) return false;
    if (!Array.isArray(users[0].content) || users[0].content.some(i => i.type !== 'text' || typeof i.text !== 'string' || i.text_elements?.length)) return false;
    const text = input.map(i => i.text).join('\n');
    return text.length > 0 && text.length <= 32_000 && text === users[0].content.map(i => i.text).join('\n');
  };
  const handle = async p => {
    const threadId = p.threadId, turnId = p.turnId || p.turn?.id;
    const error = p.error || p.turn?.error;
    if (!threadId || !turnId || !capacity(error)) return;
    const key = threadId + ':' + turnId;
    // Background heartbeats are owned by the native scheduler and their
    // bound project. Never interrupt, switch or replay them from the GUI.
    if (turns.get(key)?.heartbeat) return;
    if (ledger[key] || busy.has(threadId)) return;
    // Claim before any await. A reload must not replay an uncertain request.
    ledger[key] = { status: 'claimed', threadId, turnId }; save();
    diagnostics.handled++; busy.add(threadId);
    let target = null, switched = false, dispatched = false;
    try {
      const snapshot = turns.get(key);
      let turn = await readLast(threadId);
      if (!turn || turn.id !== turnId) return finish(key, 'stale', '容量错误属于旧轮次，已保留当前任务；请核对最新状态后操作。');
      if (turn.status === 'inProgress') {
        await request('turn/interrupt', { threadId, turnId });
        for (let i = 0; i < 8; i++) {
          turn = await readLast(threadId);
          if (turn?.id !== turnId || turn.status !== 'inProgress') break;
          await pause(500);
        }
      }
      if (!turn || turn.id !== turnId || turn.status === 'inProgress') return finish(key, 'unconfirmed_stop', '当前模型过载，未能确认本轮已停止。已取消自动换模；请先点停止，再核对执行记录。');
      if (!durable || !safeInput(turn, snapshot) || snapshot.requestId !== latestRequest.get(threadId)) {
        return finish(key, 'unsafe', '当前模型过载，本轮已停止重试。无法证明本轮零副作用，未自动重放；请核对已完成操作，再选模型继续剩余工作。');
      }
      if (!selected(threadId)) return finish(key, 'not_selected', '当前模型过载，本轮已停止重试。请打开原任务，核对后选择模型继续。');
      const source = (await request('thread/read', { threadId, includeTurns: false }))?.thread;
      if (!source || !snapshot.model || source.model !== snapshot.model) return finish(key, 'selection_changed', '模型选择已变化，已停止自动接续；请按当前选择继续。');
      target = candidates(source).find(c => c.model !== source.model);
      if (!target) return finish(key, 'no_candidate', '当前模型过载，本轮已停止重试。没有已验证的备用槽位；请在右下角手动选择其它模型后继续。');
      if (target.provider !== source.modelProvider && (!snapshot.params.approvalPolicy || !snapshot.params.sandboxPolicy)) {
        return finish(key, 'permissions_unknown', '当前模型过载，本轮已停止重试。跨供应商权限无法完整继承，请手动切换并核对访问权限后继续。');
      }
      // Re-read after awaits: never replay an older turn over new input or changed selection.
      const latest = await readLast(threadId);
      if (latest?.id !== turnId || !safeInput(latest, snapshot) || latestRequest.get(threadId) !== snapshot.requestId || !selected(threadId)) {
        return finish(key, 'changed', '任务已有新输入或状态变化，已取消自动接续。');
      }
      const targetBefore = target.threadId && target.threadId !== threadId ? await readLast(target.threadId) : null;
      const targetRequestBefore = latestRequest.get(target.threadId);
      if (targetBefore?.status === 'inProgress') return finish(key, 'target_busy', '备用任务正在执行，已保留原任务且停止重试；不会抢占备用任务。');
      const result = await switchTask(source, target);
      if (!result?.threadId) throw new Error('备用模型切换未通过验收');
      switched = result.threadId !== threadId;
      target = { ...target, threadId: result.threadId };
      // Guard against activity starting in either slot while the handoff was in progress.
      if (latestRequest.get(threadId) !== snapshot.requestId) throw new Error('切换期间原任务收到新输入');
      const targetTurn = await readLast(target.threadId);
      if (targetTurn?.status === 'inProgress' || (switched && (targetTurn?.id !== targetBefore?.id || latestRequest.get(target.threadId) !== targetRequestBefore))) throw new Error('目标任务已收到新输入或正在运行');
      const verified = (await request('thread/read', { threadId: target.threadId, includeTurns: false }))?.thread;
      if (verified?.model !== target.model || (verified?.modelProvider && verified.modelProvider !== target.provider) || !selected(target.threadId)) throw new Error('目标模型、供应商或当前选中任务已变化');
      const params = { ...snapshot.params, threadId: target.threadId, model: target.model, effort: target.effort };
      delete params.clientUserMessageId;
      // Never retry this request, even when the transport times out after server acceptance.
      ledger[key] = { ...ledger[key], status: 'dispatching', targetThreadId: target.threadId, model: target.model }; save();
      dispatched = true;
      const response = await request('turn/start', params);
      const newTurnId = response?.turn?.id;
      if (!newTurnId) throw new Error('接续请求结果不明');
      turns.set(target.threadId + ':' + newTurnId, { recovery: true });
      diagnostics.replayed++;
      finish(key, 'replayed', '已确认原轮次未执行工具，切换备用模型后接续一次。');
      notify('原模型过载；已确认零副作用，使用备用模型接续一次。', false);
    } catch (error) {
      // Keep the source accessible on failure. Do not hide/interrupt a possibly running target.
      if (switched) { try { await request('thread/unarchive', { threadId }); } catch {} }
      finish(key, dispatched ? 'dispatch_uncertain' : 'failed', dispatched
        ? '接续请求结果不明，已保留原任务且不再重发。请先检查目标任务是否正在执行。'
        : '自动接续未完成，已保留原任务且停止重试：' + String(error?.message || error));
    } finally { busy.delete(threadId); }
  };
  const observe = data => {
    if (data?.hostId && data.hostId !== 'local') return;
    if (data?.type === 'codex-capacity-turn-request') {
      if (!data.requestId || !data.params?.threadId) return;
      diagnostics.capturedRequests++;
      latestRequest.set(data.params.threadId, data.requestId);
      if (JSON.stringify(data.params).length <= 65_536) {
        const heartbeat = data.heartbeat === true || data.params.responsesapiClientMetadata?.source === 'automation_heartbeat' || /^automation_heartbeat_(scheduled|run_now)$/.test(data.params.turnTrigger || '');
        pending.set(data.requestId, { params: data.params, requestId: data.requestId, model: data.model, recovery: data.recovery === true, heartbeat });
        if (pending.size > 64) pending.delete(pending.keys().next().value);
      }
    }
    if (data?.type === 'mcp-response') {
      const message = data.message, snapshot = pending.get(message?.id);
      if (snapshot) {
        pending.delete(message.id);
        if (message.result?.turn?.id) {
          diagnostics.boundRequests++;
          turns.set(snapshot.params.threadId + ':' + message.result.turn.id, snapshot);
          if (turns.size > 128) turns.delete(turns.keys().next().value);
        }
        if (message.error && capacity(message.error) && !snapshot.heartbeat) notify('模型容量不足，请选择其它模型；请求未取得轮次 ID，未自动重放。', true);
      }
    }
    if (data?.type === 'mcp-notification' && (data.method === 'error' || data.method === 'turn/completed')) return handle(data.params || {});
  };
  return { observe, diagnostics };
}
