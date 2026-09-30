// Keep scheduled follow-ups on the visible provider slot before archiving the old one.
export async function rebindHeartbeatAutomations({ sourceThreadId, targetThreadId, listAutomations, updateAutomation, readCheckpoint = () => null, writeCheckpoint = () => {} }) {
  if (!sourceThreadId || !targetThreadId || sourceThreadId === targetThreadId) {
    throw new Error("Automation rebind requires distinct source and target tasks.");
  }
  const read = async () => {
    const result = await listAutomations();
    if (!Array.isArray(result?.items)) throw new Error("Native automation list is unavailable.");
    return result.items;
  };
  const fields = (item, destination) => ({
    id: item.id,
    kind: "heartbeat",
    name: item.name,
    prompt: item.prompt,
    status: item.status,
    rrule: item.rrule,
    targetThreadId: destination,
    model: null,
    reasoningEffort: null,
    ...(Object.hasOwn(item, "notificationPolicy") ? { notificationPolicy: item.notificationPolicy } : {}),
  });
  const sameContract = (left, right) =>
    left?.id === right?.id && left?.kind === "heartbeat" &&
    left.name === right.name && left.prompt === right.prompt &&
    left.status === right.status && left.rrule === right.rrule &&
    JSON.stringify(left.notificationPolicy) === JSON.stringify(right.notificationPolicy);
  const hashContract = async item => {
    const data = JSON.stringify([item.id, item.kind, item.name, item.prompt, item.status, item.rrule, item.notificationPolicy ?? null]);
    const hash = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(data));
    return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
  };
  const existing = readCheckpoint();
  const rows = await read();
  let before = rows.filter(item =>
    item?.kind === "heartbeat" && item.targetThreadId === sourceThreadId);
  if (existing && ['pending', 'unknown'].includes(existing.status)) {
    if (existing.sourceThreadId !== sourceThreadId || existing.targetThreadId !== targetThreadId) throw new Error('Scheduled handoff checkpoint has different endpoints.');
    before = [];
    for (const entry of existing.entries) {
      const current = rows.find(item => item.id === entry.id);
      if (!current || await hashContract(current) !== entry.contractHash || ![sourceThreadId, targetThreadId].includes(current.targetThreadId)) throw new Error('Scheduled handoff checkpoint requires reconciliation: ' + entry.id);
      before.push({ ...current, targetThreadId: sourceThreadId });
    }
    if (rows.some(item => item.kind === 'heartbeat' && item.targetThreadId === sourceThreadId && !before.some(saved => saved.id === item.id))) throw new Error('New heartbeat appeared during interrupted handoff; inspect before continuing.');
  }
  if (before.length === 0) return { ids: [], moved: 0 };
  const ids = before.map(item => item.id);
  if (new Set(ids).size !== ids.length || ids.some(id => typeof id !== "string" || !id)) {
    throw new Error("Native automation list contains invalid or duplicate ids.");
  }
  const checkpoint = { sourceThreadId, targetThreadId, status: 'pending', entries: await Promise.all(before.map(async item => ({ id: item.id, contractHash: await hashContract(item) }))) };
  await writeCheckpoint(checkpoint);
  try {
    for (const original of before) {
      const current = (await read()).find(item => item.id === original.id);
      if (!sameContract(current, original) || ![sourceThreadId, targetThreadId].includes(current.targetThreadId)) {
        throw new Error("Scheduled task changed during provider handoff: " + original.id);
      }
      if (current.targetThreadId !== targetThreadId) await updateAutomation(fields(original, targetThreadId));
      const confirmed = (await read()).find(item => item.id === original.id);
      if (!sameContract(confirmed, original) || confirmed.targetThreadId !== targetThreadId) {
        throw new Error("Scheduled task target was not verified: " + original.id);
      }
    }
    const final = await read();
    if (final.some(item => item.kind === 'heartbeat' && item.targetThreadId === sourceThreadId) || before.some(original => !final.some(item => sameContract(item, original) && item.targetThreadId === targetThreadId))) throw new Error('Scheduled bindings changed before source archive.');
    await writeCheckpoint({ ...checkpoint, status: 'confirmed' });
    return { ids, moved: ids.length };
  } catch (error) {
    const rollbackErrors = [];
    for (const original of before) {
      try {
        const current = (await read()).find(item => item.id === original.id);
        if (!sameContract(current, original)) throw new Error("task changed or disappeared");
        if (current.targetThreadId === targetThreadId) {
          await updateAutomation(fields(original, sourceThreadId));
        } else if (current.targetThreadId !== sourceThreadId) {
          throw new Error("task points to an unexpected thread");
        }
        const restored = (await read()).find(item => item.id === original.id);
        if (!sameContract(restored, original) || restored.targetThreadId !== sourceThreadId) {
          throw new Error("rollback readback failed");
        }
      } catch (rollbackError) {
        rollbackErrors.push(original.id + ": " + String(rollbackError?.message ?? rollbackError));
      }
    }
    try { await writeCheckpoint({ ...checkpoint, status: rollbackErrors.length ? 'unknown' : 'rolled_back' }); }
    catch (persistError) { rollbackErrors.push('checkpoint: ' + String(persistError?.message ?? persistError)); }
    const failed = new Error("Scheduled task handoff failed: " + String(error?.message ?? error) +
      (rollbackErrors.length ? "; binding needs inspection: " + rollbackErrors.join("; ") : "; original binding verified"));
    failed.rollbackVerified = rollbackErrors.length === 0;
    throw failed;
  }
}
