// The desktop broadcasts native notifications to auxiliary renderer windows.
// A switch is owned by the selected task window, then claimed under Web Locks.
export function ownsProviderSwitch({ href = '', sourceThreadId, selectedIds = [], native = false }) {
  if (!href) return true; // Non-browser fixtures.
  if (/avatar-overlay/.test(href)) return false;
  if (/detached-window\.html/.test(href) && !selectedIds.includes(sourceThreadId)) return false;
  return !native || selectedIds.includes(sourceThreadId);
}

export function createSwitchDispatchClaims({ read, write, now = () => Date.now() }) {
  const tokenFor = request => {
    const identity = request.requestId ?? request.requestedAt;
    return identity == null ? null : JSON.stringify([request.sourceThreadId, request.provider, request.model, identity]);
  };
  const claim = request => {
    const token = tokenFor(request);
    if (!token) return { accepted: true, token: null };
    const entries = read();
    if (entries[token]) return { accepted: false, token };
    const terminal = Object.entries(entries).filter(([, item]) => item.status !== 'claimed').sort((a, b) => a[1].at - b[1].at);
    while (Object.keys(entries).length >= 256 && terminal.length) delete entries[terminal.shift()[0]];
    if (Object.keys(entries).length >= 256) throw new Error('Unresolved model switches require reconciliation.');
    entries[token] = { status: 'claimed', at: now() };
    write(entries); // Failure stops before native mutation; uncertain claims never replay.
    return { accepted: true, token };
  };
  const finish = (token, status) => {
    if (!token) return;
    const entries = read();
    if (entries[token]) { entries[token] = { status, at: now() }; write(entries); }
  };
  return { claim, finish };
}

// Compatibility patch for a live v5/hook89 desktop. It changes only dispatch,
// retaining that process's model protocol until a normal desktop restart.
export function buildLiveSwitchDispatchPatch() {
  return `(() => {
    if (globalThis.__CODEX_SWITCH_DISPATCH_PATCH__ === 1) return;
    const previous = globalThis.__CODEX_PROVIDER_SWITCH_LISTENER__;
    if (typeof previous !== 'function') throw new Error('Native picker listener missing');
    const owns = (${ownsProviderSwitch.toString()});
    const claims = (${createSwitchDispatchClaims.toString()})({
      read: () => JSON.parse(localStorage.getItem('codex-provider-switch-dispatch-v1') || '{}'),
      write: value => localStorage.setItem('codex-provider-switch-dispatch-v1', JSON.stringify(value)),
    });
    window.removeEventListener('message', previous);
    const listener = event => {
      const data = event.data;
      const native = data?.type === 'mcp-notification' && data.method === 'codex/provider-switch-request';
      if (!native && data?.type !== 'codex-provider-switch-request') return previous(event);
      const request = native ? data.params : data;
      const selectedIds = [...document.querySelectorAll('[data-app-action-sidebar-thread-id]')]
        .filter(row => row.dataset.appActionSidebarThreadSelected === 'true' || row.dataset.appActionSidebarThreadActive === 'true')
        .map(row => row.dataset.appActionSidebarThreadId?.replace(/^local:/, ''));
      if (!owns({ href: location.href, sourceThreadId: request?.sourceThreadId, selectedIds, native })) return;
      const execute = () => {
        const claimed = claims.claim(request);
        if (!claimed.accepted) return;
        // Forward synchronously while holding the claim lock. The old listener
        // queues its own full transaction lock before this callback returns.
        previous(event);
        claims.finish(claimed.token, 'dispatched');
      };
      const pending = navigator.locks?.request
        ? navigator.locks.request('codex-provider-switch-dispatch-v1', execute)
        : Promise.resolve().then(execute);
      void pending.catch(error => { const s=globalThis.__CODEX_MODEL_PICKER_OVERRIDE__?.providerSwitch; if(s) s.lastError=String(error?.message||error); });
    };
    globalThis.__CODEX_PROVIDER_SWITCH_LISTENER__ = listener;
    window.addEventListener('message', listener);
    globalThis.__CODEX_SWITCH_DISPATCH_PATCH__ = 1;
  })();`;
}
