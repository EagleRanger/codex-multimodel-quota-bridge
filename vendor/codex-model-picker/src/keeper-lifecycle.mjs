export function createKeeperOutageTracker({ timeoutMs = 60_000, now = Date.now } = {}) {
  let outageSince = null;
  return {
    healthy() { outageSince = null; },
    unreachable() {
      const at = now();
      outageSince ??= at;
      return at - outageSince >= timeoutMs;
    },
  };
}
