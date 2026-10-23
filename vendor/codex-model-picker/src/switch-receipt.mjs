// Pure helpers, embedded into the renderer. Receipts contain IDs/hashes only.
export function assertPairIdentity(source, target, registry, familyId, provider) {
  const normalize = value => String(value ?? '').replace(/\\/g, '/').replace(/\/$/, '').toLowerCase();
  if (!source?.id || !target?.id || source.id === target.id) throw new Error('Invalid source/target identity.');
  const family = registry.families[familyId];
  if (registry.threadToFamily[source.id] !== familyId || registry.threadToFamily[target.id] !== familyId || family?.providers?.[provider] !== target.id) {
    throw new Error('Provider slot identity conflicts with the task family.');
  }
  if (target.modelProvider && target.modelProvider !== provider) throw new Error('Native target provider conflicts with the registered slot.');
  if (source.cwd && target.cwd && normalize(source.cwd) !== normalize(target.cwd)) throw new Error('Source and target workspaces differ.');
  if (source.projectId && target.projectId && source.projectId !== target.projectId) throw new Error('Source and target project identities differ.');
}

export function createSwitchReceipts({ registry, save, now = () => Date.now() }) {
  const unresolved = receipt => ['pending', 'unknown'].includes(receipt?.effect?.status);
  const begin = (familyId, intent) => {
    const family = registry.families[familyId];
    const previous = family.switchReceipt;
    if (['pending', 'unknown'].includes(previous?.archive?.status) && (previous.fingerprint !== intent.fingerprint || previous.sourceThreadId !== intent.sourceThreadId || previous.provider !== intent.provider)) throw new Error('Interrupted archival must be reconciled before a different switch.');
    if (unresolved(previous)) throw new Error('Previous switch result is unknown; reconcile its native receipt before retrying.');
    if (['pending', 'unknown'].includes(previous?.initialization?.status) && (previous.fingerprint !== intent.fingerprint || previous.sourceThreadId !== intent.sourceThreadId || previous.provider !== intent.provider)) throw new Error('Interrupted initialization must be reconciled before a different switch.');
    if (['pending', 'unknown'].includes(previous?.contextRepair?.status) && (previous.fingerprint !== intent.fingerprint || previous.sourceThreadId !== intent.sourceThreadId || previous.provider !== intent.provider || previous.model !== intent.model)) throw new Error('Interrupted context repair must be reconciled before a different switch.');
    if (['pending', 'unknown'].includes(previous?.automation?.status) && (previous.fingerprint !== intent.fingerprint || previous.sourceThreadId !== intent.sourceThreadId || previous.provider !== intent.provider)) throw new Error('Interrupted scheduled handoff must be reconciled before a different switch.');
    if (previous && previous.fingerprint === intent.fingerprint && previous.sourceThreadId === intent.sourceThreadId && previous.provider === intent.provider) {
      Object.assign(previous, { model: intent.model, phase: 'preparing', updatedAt: now() });
      save();
      return previous;
    }
    const receipt = { version: 1, id: 'switch-' + now() + '-' + Math.random().toString(36).slice(2), ...intent, phase: 'preparing', updatedAt: now(), handoffConfirmed: false, continuation: 'unverified' };
    family.switchReceipt = receipt;
    save(); // A durable write failure must stop before any remote mutation.
    return receipt;
  };
  const patch = (receipt, values) => { Object.assign(receipt, values, { updatedAt: now() }); save(); };
  const dispatch = (receipt, requestId, kind) => {
    if (unresolved(receipt)) throw new Error('A switch mutation is still unresolved.');
    patch(receipt, { effect: { requestId, kind, status: 'pending' } });
  };
  const settle = message => {
    for (const [familyId, family] of Object.entries(registry.families)) {
      const receipt = family.switchReceipt;
      if (!unresolved(receipt) || receipt.effect.requestId !== message?.id) continue;
      if (message.error) {
        // Only an explicit unknown-method rejection proves an injection did not run.
        // All other errors remain uncertain until native evidence resolves them.
        const unsupported = /unknown variant|method not found/i.test(String(message.error.message));
        patch(receipt, { effect: { ...receipt.effect, status: unsupported ? 'rejected' : 'unknown' } });
        return true;
      }
      if (receipt.effect.kind === 'create') {
        const thread = message.result?.thread ?? message.result;
        const occupied = family.providers[receipt.provider];
        if (!thread?.id || thread.id === receipt.sourceThreadId || (occupied && occupied !== thread.id) || (thread.modelProvider && thread.modelProvider !== receipt.provider) || (registry.threadToFamily[thread.id] && registry.threadToFamily[thread.id] !== familyId)) {
          patch(receipt, { effect: { ...receipt.effect, status: 'unknown' } });
          return true;
        }
        family.providers[receipt.provider] = thread.id;
        registry.threadToFamily[thread.id] = familyId;
        receipt.targetThreadId = thread.id;
      }
      receipt.handoffConfirmed = true; // create includes the same bounded instructions.
      patch(receipt, { effect: { ...receipt.effect, status: 'confirmed' } });
      return true;
    }
    return false;
  };
  const observeTurn = (params, method) => {
    const turn = params?.turn;
    if (!params?.threadId || !turn?.id) return false;
    const family = registry.families[registry.threadToFamily[params.threadId]];
    const receipt = family?.switchReceipt;
    if (receipt?.targetThreadId === params.threadId && receipt.initialization?.turnId === turn.id && method === 'turn/completed') {
      patch(receipt, { initialization: { turnId: turn.id, status: turn.status === 'completed' ? 'completed' : 'failed' } });
      return true;
    }
    if (!receipt || receipt.phase !== 'committed' || receipt.targetThreadId !== params.threadId || !receipt.handoffConfirmed) return false;
    if (method === 'turn/started') { patch(receipt, { pendingTurnId: turn.id }); return true; }
    if (method !== 'turn/completed' || receipt.pendingTurnId !== turn.id) return false;
    const reply = (turn.items ?? []).some(item => item.type === 'agentMessage' && typeof item.text === 'string' && item.text.trim());
    // Only a matched completed native turn with output is response evidence.
    // It does NOT prove semantic recovery; the explicit acceptance probe does.
    if (turn.status === 'completed' && reply) patch(receipt, { continuation: 'reply_observed', observedTurnId: turn.id });
    else if (turn.status === 'failed') patch(receipt, { continuation: 'failed', observedTurnId: turn.id });
    else return false;
    return true;
  };
  return { begin, patch, dispatch, settle, observeTurn, unresolved };
}
