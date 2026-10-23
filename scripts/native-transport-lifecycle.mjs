// A stdio proxy must terminate when its owned backend closes. Setting only
// exitCode keeps a readable parent stdin alive and leaves Electron connected
// to a backend that can no longer answer. No restart or request replay here.
export function bindNativeTransport({ child, input = process.stdin, output = process.stdout,
  errorOutput = process.stderr, onStopped = () => {}, onClosed = async () => {},
  exit = code => process.exit(code), shutdownMs = 1500, closeOnInputEnd = false }) {
  let stopped = false, finishing = false, transportError = null, parentEnded = false;
  let parentCloseTimer, forcedCloseTimer;
  const stop = reason => {
    if (stopped) return;
    stopped = true;
    onStopped(reason);
  };
  const finish = async (code, signal) => {
    if (finishing) return;
    finishing = true;
    clearTimeout(parentCloseTimer);
    clearTimeout(forcedCloseTimer);
    const result = { code: Number.isInteger(code) ? code : null, signal: signal ?? null,
      error: transportError?.code ?? null };
    const exitCode = Number.isInteger(code) ? code : 1;
    stop(result);
    input.destroy();
    child.stdin?.destroy();
    // Callback failure or an unavailable output pipe must never strand stdin.
    const timer = setTimeout(() => exit(exitCode), shutdownMs);
    try { await onClosed(result); }
    catch (error) { if (!errorOutput.destroyed) errorOutput.write('Picker backend-close bookkeeping failed: ' + error.message + '\n'); }
    // --version is a normal short-lived command. Windows PowerShell 5 with
    // ErrorActionPreference=Stop treats even code-0 stderr as NativeCommandError.
    if ((exitCode !== 0 || result.signal || result.error) && !errorOutput.destroyed) {
      errorOutput.write('Picker native backend closed: ' + JSON.stringify(result) + '\n');
    }
    if (output.destroyed || !output.writable) { clearTimeout(timer); exit(exitCode); return; }
    output.end(() => { clearTimeout(timer); exit(exitCode); });
  };
  const parentClosed = () => {
    if (parentEnded || finishing) return;
    parentEnded = true;
    stop({ error: 'parent_input_closed' });
    // Give the owned app-server an EOF first so it can drain and shut down.
    // A stuck native process must not outlive the vanished desktop transport.
    child.stdin?.end();
    parentCloseTimer = setTimeout(() => {
      transportError ??= { code: 'PARENT_INPUT_CLOSED_TIMEOUT' };
      child.kill(); // Only the exact child created by this proxy.
      forcedCloseTimer = setTimeout(() => { void finish(1, null); }, shutdownMs);
    }, shutdownMs);
  };
  // Passthrough commands such as exec-server may intentionally run without
  // stdin. Apply the bounded disconnect policy only to the app-server channel.
  if (closeOnInputEnd) {
    input.once('end', parentClosed);
    input.once('close', parentClosed);
  }
  child.once('exit', (code, signal) => stop({ code, signal }));
  // close occurs after the final native stdout frames have been drained.
  child.once('close', (code, signal) => { void finish(code, signal); });
  child.once('error', error => { transportError = error; stop({ error: error.code }); });
  child.stdin?.on('error', error => {
    transportError = error;
    stop({ error: error.code });
    child.kill(); // Only the child this proxy created; its input is unusable.
    void finish(1, null);
  });
  output.on('error', () => { stop({ error: 'parent_output_closed' }); child.kill(); void finish(1, null); });
  errorOutput.on('error', () => {});
}
