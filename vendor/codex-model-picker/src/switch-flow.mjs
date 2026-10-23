// Renderer-embeddable coordinator. Waiting performs reads only and never owns
// the cross-window mutation lock. User interaction invalidates delayed intent.
export function createSwitchFlow({ attempt, report, now = () => Date.now(),
  delay = ms => new Promise(resolve => setTimeout(resolve, ms)), waitMs = 300_000, pollMs = 1500 }) {
  let current = null;
  let disposed = false;
  const cancel = (reason = 'user_interaction') => {
    if (!current) return false;
    if (current.committing) { current.interacted = true; return false; }
    current.cancelled = true;
    report('cancelled', { reason, request: current.request });
    current = null;
    return true;
  };
  const submit = request => {
    if (disposed) return Promise.resolve();
    const key = JSON.stringify([request.sourceThreadId, request.provider, request.model, request.settings ?? {}]);
    if (current?.key === key) return current.promise;
    if (current?.committing) {
      current.interacted = true;
      report('busy', { request });
      return Promise.resolve(); // Never enqueue an obsolete source after commit.
    }
    cancel('superseded');
    const item = { key, request, deadline: now() + waitMs, cancelled: false, committing: false };
    current = item;
    const isCurrent = () => !disposed && !item.cancelled && current === item;
    item.promise = (async () => {
      try {
        while (isCurrent()) {
          const result = await attempt(request, {
            isCurrent,
            canPresent: () => isCurrent() && !item.interacted,
            commit: () => { if (!isCurrent()) return false; item.committing = true; report('committing', { request }); return true; },
          });
          if (!isCurrent()) return;
          if (!result?.wait) { report('settled', { request }); return result; }
          if (now() >= item.deadline || request.existingOnly) {
            report('expired', { reason: result.wait, request });
            return;
          }
          report('waiting', { reason: result.wait, request, deadline: item.deadline });
          await delay(pollMs);
        }
      } finally { if (current === item) current = null; }
    })();
    return item.promise;
  };
  return { submit, cancel, dispose() { cancel('hook_replaced'); disposed = true; } };
}

// Archive acknowledgement alone cannot prove the entrance has moved. The
// native archive path/flag is authoritative; an unknown outcome is not replayed.
export async function archiveAndVerify({ request, threadId, provider, checkpoint = () => {}, readCheckpoint = () => null }) {
  const params = { threadId, ...(provider ? { modelProvider: provider } : {}) };
  const read = async () => {
    const thread = (await request('thread/read', { ...params, includeTurns: false }))?.thread;
    if (thread?.id !== threadId) throw new Error('Archive identity could not be verified.');
    const path = String(thread.path ?? thread.rolloutPath ?? '').replaceAll('\\', '/');
    return { active: thread.status?.type === 'active', archived: thread.archived === true || /\/archived_sessions\//.test(path) };
  };
  const before = await read();
  if (before.active) throw new Error('Source became active before archive.');
  if (before.archived) { checkpoint({ status: 'confirmed', threadId }); return; }
  if (['pending', 'unknown'].includes(readCheckpoint()?.status)) throw new Error('Previous archive outcome is unknown; automatic replay is blocked.');
  checkpoint({ status: 'pending', threadId });
  let error;
  try { await request('thread/archive', params); } catch (caught) { error = caught; }
  let after;
  try { after = await read(); } catch (caught) { error ??= caught; }
  if (after?.archived && !after.active) { checkpoint({ status: 'confirmed', threadId }); return; }
  checkpoint({ status: 'unknown', threadId });
  throw new Error('Archive not confirmed; reconcile before retrying. ' + (error?.message ?? 'Native readback did not show an archived task.'));
}
