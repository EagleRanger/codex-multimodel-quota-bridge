import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fetchDevToolsTargets, selectCodexTaskPage } from "../vendor/codex-model-picker/src/devtools.mjs";
import { createCdpClient } from "../vendor/codex-model-picker/src/cdp-client.mjs";
import { HOOK_VERSION } from "../vendor/codex-model-picker/src/injection-source.mjs";

const state = JSON.parse(await readFile(join(process.env.LOCALAPPDATA, "CodexModelPicker/state.json"), "utf8"));
const target = selectCodexTaskPage(await fetchDevToolsTargets(state.port));
const client = createCdpClient(target.webSocketDebuggerUrl);
await client.opened;
try {
  const response = await client.send("Runtime.evaluate", {
    expression: `(async () => {
      const host = document.querySelector('[id^="codex-quota-widget-host"]');
      if (!host?.shadowRoot) throw new Error("Quota widget is missing");
      const root = host.shadowRoot, toggle = root.getElementById("toggle"), panel = root.querySelector(".panel");
      const wasOpen = panel.classList.contains("open");
      const wasResetOpen = panel.classList.contains("reset-open");
      const oldFocus = document.activeElement;
      const oldStyle = host.style.cssText;
      const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const rect = e => { const r=e.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height}; };
      const opened = () => panel.classList.contains("open");
      const setOpen = value => { if(opened() !== value) toggle.click(); };
      try {
        setOpen(true);
        const clickOpens = opened();
        root.getElementById("detail").dispatchEvent(new PointerEvent("pointerdown", {bubbles:true,composed:true}));
        const internalStaysOpen = opened();
        document.dispatchEvent(new KeyboardEvent("keyup", {key:"Escape"}));
        const escapeCloses = !opened();
        setOpen(true);
        document.dispatchEvent(new PointerEvent("pointerdown", {bubbles:true}));
        const outsideCloses = !opened();
        const summary=rect(toggle), title=rect(toggle.querySelector(".title")), values=rect(root.querySelector(".summary-values"));
        const padding=Number.parseFloat(getComputedStyle(toggle).paddingRight);
        const balancedGapDifference=Math.abs((values.left-title.right)-(summary.right-padding-values.right));
        host.style.width="230px";
        await frame();
        const narrow=rect(toggle), narrowValues=rect(root.querySelector(".summary-values"));
        const narrowFits=narrowValues.left>=narrow.left && narrowValues.right<=narrow.right;
        const narrowCentered=Math.abs((narrowValues.left-narrow.left)-(narrow.right-narrowValues.right))<1;
        host.style.cssText=oldStyle;
        await frame();
        setOpen(true);
        const detail=rect(root.getElementById("detail")), hostBox=rect(host);
        const popupAboveBar=detail.bottom<=hostBox.top;
        const profile=[...document.querySelectorAll("button")].find(e=>["打开个人资料菜单","打开设置","open profile menu","open settings"].includes(e.getAttribute("aria-label")));
        const profileBox=profile?rect(profile):null;
        const profileReachable=profileBox?profile.contains(document.elementFromPoint((profileBox.left+profileBox.right)/2,(profileBox.top+profileBox.bottom)/2)):false;
        root.getElementById("tibo-toggle").click();
        const resetOpens=panel.classList.contains("reset-open")&&!opened();
        const resetBox=rect(root.getElementById("reset-detail"));
        const resetAboveBar=resetBox.bottom<=hostBox.top && resetBox.top>=0;
        root.getElementById("reset-detail").dispatchEvent(new PointerEvent("pointerdown",{bubbles:true,composed:true}));
        const resetInternalStaysOpen=panel.classList.contains("reset-open");
        const resetEstimate=root.getElementById("reset-estimate").textContent;
        const resetAnnounced=root.getElementById("reset-announced").textContent;
        const resetDeadline=root.getElementById("reset-deadline").textContent;
        const resetDeadlineVisible=!root.getElementById("reset-deadline").hidden;
        const resetPublished=root.getElementById("reset-published").textContent;
        const resetNote=root.getElementById("reset-note").textContent;
        const resetOriginalHref=root.getElementById("reset-original-link").getAttribute("href");
        toggle.click();
        const quotaAndResetExclusive=opened()&&!panel.classList.contains("reset-open");
        root.getElementById("tibo-toggle").click();
        document.dispatchEvent(new KeyboardEvent("keyup",{key:"Escape"}));
        const resetEscapeCloses=!panel.classList.contains("reset-open");
        root.getElementById("tibo-toggle").click();
        document.dispatchEvent(new PointerEvent("pointerdown",{bubbles:true}));
        const resetOutsideCloses=!panel.classList.contains("reset-open");
        return {hook:globalThis.__CODEX_MODEL_PICKER_OVERRIDE__?.hookVersion,hostCount:document.querySelectorAll('[id^="codex-quota-widget-host"]').length,
          clickOpens,internalStaysOpen,escapeCloses,outsideCloses,balancedGapDifference,narrowFits,narrowCentered,popupAboveBar,profileReachable,
          resetOpens,resetAboveBar,resetInternalStaysOpen,quotaAndResetExclusive,resetEscapeCloses,resetOutsideCloses,resetEstimate,resetAnnounced,resetDeadline,resetDeadlineVisible,resetPublished,resetNote,resetOriginalHref,
          latestEvent:globalThis.__CODEX_RESET_LAST_PAYLOAD__?.signals?.[0]?.eventId,
          latestCategory:globalThis.__CODEX_RESET_LAST_PAYLOAD__?.signals?.[0]?.category,
          resetForecastVisible:!root.getElementById("reset-estimate").hidden,
          tiboText:root.getElementById("tibo-text").textContent,tiboUrl:root.getElementById("reset-original-link").href,collapsedLinkRemoved:!root.querySelector("#tibo-signal a"),
          providerStates:[...root.querySelectorAll(".provider-summary")].map(e=>e.dataset.state)};
      } finally {host.style.cssText=oldStyle;setOpen(wasOpen);if(panel.classList.contains("reset-open")!==wasResetOpen)root.getElementById("tibo-toggle").click();oldFocus?.focus?.({preventScroll:true});}
    })()`, awaitPromise: true, returnByValue: true,
  });
  if (response.exceptionDetails) throw new Error(response.exceptionDetails.text);
  const result = response.result.value;
  assert.equal(result.hook, HOOK_VERSION);
  assert.equal(result.hostCount, 1);
  for (const key of ["clickOpens", "internalStaysOpen", "escapeCloses", "outsideCloses", "narrowFits", "narrowCentered", "popupAboveBar", "profileReachable"]) assert.equal(result[key], true, key + ": " + JSON.stringify(result));
  assert.ok(result.balancedGapDifference < 1);
  for (const key of ["resetOpens","resetAboveBar","resetInternalStaysOpen","quotaAndResetExclusive","resetEscapeCloses","resetOutsideCloses"]) assert.equal(result[key],true,key);
  assert.ok(result.resetEstimate && result.resetPublished);
  assert.equal(result.collapsedLinkRemoved,true);
  const expectedDeadline=process.argv.find(arg=>arg.startsWith("--expected-deadline="))?.slice(20);
  if(expectedDeadline) {
    assert.equal(result.resetDeadlineVisible,true);
    assert.equal(result.resetDeadline,expectedDeadline);
    assert.ok(result.tiboText.includes(expectedDeadline),"collapsed signal must show reset time, not post time");
  }
  const expectedCompleted=process.argv.find(arg=>arg.startsWith("--expected-completed="))?.slice(21);
  if(expectedCompleted) {
    assert.equal(result.latestEvent,expectedCompleted);
    assert.equal(result.latestCategory,"reset_confirmed");
    assert.equal(result.resetDeadlineVisible,false);
    assert.equal(result.resetForecastVisible,false);
    assert.match(result.tiboText,/已确认重置完成/);
    assert.ok(result.resetOriginalHref.endsWith(expectedCompleted.replace(/^tibo:/,"")));
  }
  const expectedScheduled=process.argv.find(arg=>arg.startsWith("--expected-scheduled="))?.slice(21);
  if(expectedScheduled) {
    assert.equal(result.latestEvent,expectedScheduled);
    assert.equal(result.latestCategory,"reset_scheduled");
    assert.equal(result.resetDeadlineVisible,true);
    assert.equal(result.resetForecastVisible,true);
    assert.ok(result.resetOriginalHref.endsWith(expectedScheduled.replace(/^tibo:/,"")));
  }
  console.log(JSON.stringify({ passed: true, ...result }, null, 2));
  const screenshotPath = process.argv.find(arg => arg.startsWith("--screenshot="))?.slice(13);
  if (screenshotPath) {
    const shot = await client.send("Page.captureScreenshot", {format:"png",clip:{x:52,y:590,width:284,height:282,scale:1}});
    await writeFile(screenshotPath, Buffer.from(shot.data, "base64"));
  }
  const resetScreenshotPath = process.argv.find(arg => arg.startsWith("--reset-screenshot="))?.slice(19);
  if (resetScreenshotPath) {
    const opened = await client.send("Runtime.evaluate", {expression: `(() => {const h=document.querySelector('[id^="codex-quota-widget-host"]'),r=h.shadowRoot,p=r.querySelector('.panel');const before={quota:p.classList.contains('open'),reset:p.classList.contains('reset-open')};if(!before.reset)r.getElementById('tibo-toggle').click();const a=r.getElementById('reset-detail').getBoundingClientRect(),b=h.getBoundingClientRect();return {before,clip:{x:b.left,y:a.top-4,width:b.width,height:b.bottom-a.top+4,scale:1}};})()`,returnByValue:true});
    try {
      const shot = await client.send("Page.captureScreenshot", {format:"png",clip:opened.result.value.clip});
      await writeFile(resetScreenshotPath,Buffer.from(shot.data,"base64"));
    } finally {
      await client.send("Runtime.evaluate",{expression:`(() => {const r=document.querySelector('[id^="codex-quota-widget-host"]').shadowRoot,b=${JSON.stringify(opened.result.value.before)};if(!b.reset)r.getElementById('tibo-toggle').click();if(b.quota)r.getElementById('toggle').click();})()`});
    }
  }
} finally { client.close(); }
