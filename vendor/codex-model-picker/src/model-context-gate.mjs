// Embedded in the renderer. Only the native compaction operation is allowed;
// no acknowledgements, business replay, task creation or history editing.
export function createModelContextGate({ request, subscribe, now = () => Date.now(), timeoutMs = 90_000 }) {
  return async ({ threadId, model, provider, readReceipt = () => null, writeReceipt = () => {}, notify = () => {} }) => {
    const inspect = () => request('codex/model-context/read', { threadId, model, provider });
    let state = await inspect();
    const previous = readReceipt();
    if (['pending', 'unknown'].includes(previous?.status)) {
      const after = Date.parse(state.compactedAt ?? '');
      if (state.status !== 'compatible' || state.basis !== 'native_compaction' || !Number.isFinite(after) || after < previous.requestedAt || previous.threadId !== threadId || previous.model !== model || previous.provider !== provider) {
        const error = new Error('之前的原生压缩回执尚未确认；请先对账，不重复压缩或交接。');
        error.contextRepairUncertain = true;
        throw error;
      }
      writeReceipt({ ...previous, status: 'confirmed', reconciled: true });
    }
    if (state.status === 'compatible') return { ...state, repair: previous?.status ? 'reconciled' : 'not_needed' };
    if (state.status !== 'needs_native_compaction') throw new Error('旧上下文核验未通过：' + (state.reason ?? state.status));
    const receipt = { status: 'pending', threadId, model, provider, requestedAt: now(), previousModel: state.previousModel, turnId: null };
    // Durable write must succeed before native mutation.
    writeReceipt(receipt);
    notify('正在用所选模型整理旧上下文，完成后继续切换…');
    let unsubscribe = () => {}, timer, acknowledged = false, terminal = null, startedId = null;
    let accept, fail;
    const completed = new Promise((resolve, reject) => { accept = resolve; fail = reject; });
    // Request rejection can arrive before completion is awaited.
    completed.catch(() => {});
    const finish = () => {
      if (!acknowledged || !terminal) return;
      if (terminal.status !== 'completed' || terminal.error || !(terminal.items ?? []).length || !terminal.items.every(item => item.type === 'contextCompaction')) {
        fail(new Error('原生上下文整理没有返回单一成功压缩轮次。')); return;
      }
      accept(terminal);
    };
    try {
      unsubscribe = subscribe(data => {
        if (data?.type !== 'mcp-notification' || data.params?.threadId !== threadId) return;
        const turn = data.params.turn;
        if (data.method === 'turn/started' && turn?.id) {
          if (startedId && startedId !== turn.id) { fail(new Error('上下文整理期间出现并发轮次，请核对原生任务。')); return; }
          startedId = turn.id;
          try { writeReceipt({ ...receipt, turnId: startedId }); } catch (error) { fail(error); }
        }
        if (data.method === 'turn/completed' && startedId && turn?.id === startedId) { terminal = turn; finish(); }
      });
      timer = setTimeout(() => fail(new Error('原生压缩仍未确认；已保留来源任务，不重复发送。')), timeoutMs);
      await request('thread/compact/start', { threadId }, 12_000);
      acknowledged = true;
      finish();
      const turn = await completed;
      state = await inspect();
      const compactedAt = Date.parse(state.compactedAt ?? '');
      if (state.status !== 'compatible' || state.basis !== 'native_compaction' || !Number.isFinite(compactedAt) || compactedAt < receipt.requestedAt) throw new Error('压缩结束后的上下文读回未通过。');
      writeReceipt({ ...receipt, status: 'confirmed', turnId: turn.id, compactedAt: state.compactedAt });
      return { ...state, repair: 'native_compaction', turnId: turn.id };
    } catch (error) {
      try { writeReceipt({ ...receipt, status: 'unknown', turnId: startedId }); } catch {}
      error.contextRepairUncertain = true;
      throw error;
    } finally { clearTimeout(timer); unsubscribe(); }
  };
}
