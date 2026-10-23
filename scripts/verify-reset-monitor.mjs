import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {fetchDevToolsTargets,selectCodexTaskPage} from "../vendor/codex-model-picker/src/devtools.mjs";
import {createCdpClient} from "../vendor/codex-model-picker/src/cdp-client.mjs";
import {HOOK_VERSION} from "../vendor/codex-model-picker/src/injection-source.mjs";

const state=JSON.parse(await readFile(process.env.LOCALAPPDATA+"/CodexModelPicker/state.json","utf8"));
const client=createCdpClient(selectCodexTaskPage(await fetchDevToolsTargets(state.port)).webSocketDebuggerUrl);
await client.opened;
const evaluate=async expression=>{
  const r=await client.send("Runtime.evaluate",{expression,awaitPromise:true,returnByValue:true});
  if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));
  return r.result.value;
};
const read=`(() => {
  const h=document.querySelector('[id^="codex-quota-widget-host"]'),s=h?.shadowRoot,p=globalThis.__CODEX_RESET_LAST_PAYLOAD__;
  return {hook:globalThis.__CODEX_MODEL_PICKER_OVERRIDE__?.hookVersion,hidden:document.hidden,
    text:s?.getElementById('tibo-text')?.textContent,feedback:s?.getElementById('reset-refresh-result')?.textContent,
    busy:s?.getElementById('tibo-refresh')?.disabled,checked:p?.sourceHealth?.checkedAt,health:p?.sourceHealth,
    latest:p?.signals?.[0],forecastHidden:s?.getElementById('reset-deadline')?.hidden};
})()`;
try {
  const before=await evaluate(read);assert.equal(before.hook,HOOK_VERSION);
  await evaluate(`(async()=>{const b=document.querySelector('[id^="codex-quota-widget-host"]').shadowRoot.getElementById('tibo-refresh');
    const start=Date.now();while(b.disabled&&Date.now()-start<22000)await new Promise(r=>setTimeout(r,200));
    if(b.disabled)throw Error('previous check did not settle');b.click();})()`);
  const immediate=await evaluate(read);
  assert.equal(immediate.busy,true);assert.match(immediate.text,/正在核对/);
  await evaluate(`(async()=>{const b=document.querySelector('[id^="codex-quota-widget-host"]').shadowRoot.getElementById('tibo-refresh');
    const start=Date.now();while(b.disabled&&Date.now()-start<22000)await new Promise(r=>setTimeout(r,200));
    if(b.disabled)throw Error('manual check did not settle');})()`);
  const manual=await evaluate(read);
  assert.equal(manual.health.ok,true);
  assert.ok(manual.latest?.eventId);
  assert.match(manual.feedback,/已核对|已更新|已找回/);
  assert.notEqual(manual.checked,before.checked);
  console.log(JSON.stringify({stage:"manual",passed:true,before:before.checked,immediate,after:manual}));
  if(process.argv.includes("--natural")) {
    assert.equal(manual.hidden,false,"natural poll requires the existing page to remain visible");
    const start=Date.now();
    let next;
    do {
      await new Promise(r=>setTimeout(r,2000));
      next=await evaluate(read);
    } while(next.checked===manual.checked && Date.now()-start<140000);
    assert.notEqual(next.checked,manual.checked,"natural poll did not advance without a click");
    assert.equal(next.health.ok,true);
    console.log(JSON.stringify({stage:"natural",passed:true,elapsedMs:Date.now()-start,after:next}));
  }
} finally {client.close();}
