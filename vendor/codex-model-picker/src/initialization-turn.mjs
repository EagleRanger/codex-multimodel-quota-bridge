// Paginated history is a persisted snapshot. An in-flight turn can temporarily
// appear interrupted there before its final events have been flushed.
export async function initializeTargetHistory({ request, subscribe, threadId, provider, onStarted = () => {}, timeoutMs = 90_000, now = Date.now, pause = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  const terminalEvents = new Map();
  let turnId;
  let attempted = false;
  let settled = false;
  const unsubscribe = subscribe(data => {
    if (data?.type !== 'mcp-notification' || data.method !== 'turn/completed' || data.params?.threadId !== threadId) return;
    const turn = data.params.turn;
    if (turn?.id) terminalEvents.set(turn.id, turn);
  });
  try {
    attempted = true;
    const started = await request('turn/start', {
      threadId, ...(provider ? { modelProvider: provider } : {}), effort: 'low',
      input: [{ type: 'text', text: '这是供应商切换的初始化交接。只依据开发指令中已经内嵌的项目 Loop 与精简交接包核对；本轮不要调用工具或另读文件，只用一句话确认已接续并等待用户下一条指令，不要开始项目工作。' }],
    }, 20_000);
    turnId = started?.turn?.id ?? started?.id;
    if (!turnId) throw new Error('Target task initialization did not return a turn ID.');
    onStarted(turnId);
    const deadline = now() + timeoutMs;
    while (now() < deadline) {
      const terminal = terminalEvents.get(turnId);
      if (terminal) {
        settled = true;
        if (terminal.status === 'completed') return 'materialized';
        throw new Error('Target task initialization failed: ' + String(terminal.error?.message ?? terminal.status));
      }
      const page = await request('thread/turns/list', { threadId, ...(provider ? { modelProvider: provider } : {}), limit: 2, sortDirection: 'desc', itemsView: 'summary' }, 12_000);
      const turns = Array.isArray(page?.data) ? page.data : Array.isArray(page?.turns) ? page.turns : [];
      // Never substitute another turn, or treat a disk-only interrupted stub
      // as a live completion. Only this exact turn may satisfy initialization.
      if (turns.find(turn => turn?.id === turnId)?.status === 'completed') {
        settled = true;
        return 'materialized';
      }
      await pause(500);
    }
    throw new Error('Target task initialization timed out; its final state is unconfirmed.');
  } catch (error) {
    if (attempted && !settled) error.initializationUncertain = true;
    throw error;
  } finally {
    unsubscribe();
  }
}
