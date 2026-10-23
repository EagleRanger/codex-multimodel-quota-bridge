import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

test("stdio resume hydrates native settings after restart, preserves manual Astra and does not forward failed reads", { skip: process.platform !== "win32" }, async () => {
  const root = await mkdtemp(join(tmpdir(), "picker-resume-fixture-"));
  const runtime = join(root, "OpenAI", "Codex", "bin");
  await mkdir(runtime, { recursive: true });
  await mkdir(join(root, 'sessions'));
  for (const threadId of ['glm', 'race']) await writeFile(join(root, 'sessions', `rollout-now-${threadId}.jsonl`), JSON.stringify({ type: 'session_meta', payload: { id: threadId } }) + '\n' + JSON.stringify({ type: 'turn_context', payload: { model: 'glm-5.3-flash' } }) + '\n');
  // Node acts as the isolated native server. No user session or model endpoint
  // is used; the real proxy's process boundary and private read routing are used.
  await copyFile(process.execPath, join(runtime, "codex.exe"));
  await writeFile(join(root, "desktop-model-providers.json"), JSON.stringify({ default_provider: "openai", model_providers: { "glm-5.3-flash": "zai" } }));
  const automationRoot = join(root, "automations", "daily");
  await mkdir(automationRoot, { recursive: true });
  const binding = 'version = 1\nid = "daily"\nkind = "heartbeat"\nstatus = "ACTIVE"\ntarget_thread_id = "glm"\n';
  await writeFile(join(automationRoot, "automation.toml"), binding);
  await mkdir(join(root, "automations", "race"), { recursive: true });
  await writeFile(join(root, "automations", "race", "automation.toml"), binding.replace('"daily"', '"race"').replace('"glm"', '"race"'));
  await writeFile(join(root, "app-server"), `
    const { createInterface } = require('node:readline');
    const { appendFileSync, writeFileSync } = require('node:fs');
    let model = 'gpt-6.1-sol', effort = 'xhigh';
    createInterface({ input: process.stdin }).on('line', line => {
      const m = JSON.parse(line); if (m.id == null) return;
      appendFileSync('native-trace.jsonl', JSON.stringify(m) + '\\n');
      let result = {};
      if (m.method === 'thread/read' && m.params.threadId === 'missing') {
        process.stdout.write(JSON.stringify({id:m.id,error:{code:-1,message:'native task missing'}})+'\\n'); return;
      }
      if (m.method === 'thread/settings/update') { model=m.params.model; effort=m.params.reasoningEffort; }
      if (m.method === 'thread/read') {
        const external = ['glm','race'].includes(m.params.threadId);
        result = {thread:{id:m.params.threadId,model:external?'glm-5.3-flash':model,reasoningEffort:external?'high':effort,modelProvider:external?'zai':'openai',path:external?require('node:path').resolve('sessions','rollout-now-'+m.params.threadId+'.jsonl'):null}};
        if (m.params.threadId === 'race') writeFileSync('automations/race/automation.toml', 'id = "race"\\nkind = "heartbeat"\\nstatus = "PAUSED"\\ntarget_thread_id = "race"\\n');
      }
      if (m.method === 'turn/start') result = {turn:{id:'one-heartbeat'}};
      if (m.method === 'thread/resume') result = {thread:{id:m.params.threadId,model:m.params.model,reasoningEffort:m.params.reasoningEffort,modelProvider:'openai'}};
      process.stdout.write(JSON.stringify({id:m.id,result})+'\\n');
    });
  `);
  const script = resolve(dirname(fileURLToPath(import.meta.url)), "../scripts/app-server-proxy.mjs");
  const child = spawn(process.execPath, [script, "app-server", "--stdio"], {
    cwd: root, windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, LOCALAPPDATA: root, USERPROFILE: root, CODEX_HOME: root, CODEX_CLI_PATH: "" },
  });
  const closed = new Promise(resolve => child.once("exit", resolve));
  const messages = [], pending = new Map();
  let stderr = "", nextId = 1;
  child.stderr.on("data", value => { stderr += value; });
  createInterface({ input: child.stdout }).on("line", line => {
    const m = JSON.parse(line); messages.push(m);
    if (pending.has(m.id)) { const done = pending.get(m.id); pending.delete(m.id); done(m); }
  });
  const ask = (method, params) => new Promise((ok, bad) => {
    const id = nextId++, timer = setTimeout(() => bad(Error(`timeout: ${stderr}`)), 15_000);
    pending.set(id, m => { clearTimeout(timer); ok(m); });
    child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
  });
  try {
    const first = await ask("thread/resume", { threadId: "cad", model: "gpt-6-astra", reasoningEffort: "high" });
    assert.equal(first.result.thread.model, "gpt-6.1-sol");
    assert.equal(first.result.thread.reasoningEffort, "xhigh");
    await ask("thread/settings/update", { threadId: "cad", model: "gpt-6-astra", reasoningEffort: "xhigh" });
    const manual = await ask("thread/resume", { threadId: "cad", model: "gpt-6.1-sol", reasoningEffort: "high" });
    assert.equal(manual.result.thread.model, "gpt-6-astra");
    assert.equal(manual.result.thread.reasoningEffort, "xhigh");
    const failed = await ask("thread/resume", { threadId: "missing", model: "gpt-6-astra" });
    assert.match(failed.error.message, /native task missing/);
    assert.equal(messages.some(m => String(m.id).startsWith("picker-resume-read-")), false);
    const trace = (await readFile(join(root, "native-trace.jsonl"), "utf8")).trim().split("\n").map(JSON.parse);
    assert.equal(trace.filter(m => m.method === "thread/resume").length, 2);
    assert.equal(trace.some(m => m.method === "thread/resume" && m.params.threadId === "missing"), false);
    const params = { threadId: "glm", model: null, effort: null, turnTrigger: "automation_heartbeat_scheduled",
      responsesapiClientMetadata: { source: "automation_heartbeat" },
      input: [{ type: "text", text: "<heartbeat>\n<automation_id>daily</automation_id>\n<instructions>run once</instructions>\n</heartbeat>" }],
      approvalPolicy: "never", collaborationMode: { mode: "default", settings: { model: "gpt-6-astra", reasoning_effort: "xhigh", developer_instructions: "keep" } },
    };
    const scheduled = await ask("turn/start", params);
    assert.equal(scheduled.result.turn.id, "one-heartbeat");
    const compatible = await ask('codex/model-context/read', { threadId: 'glm', model: 'glm-5.3-flash', provider: 'zai' });
    assert.equal(compatible.result.status, 'compatible');
    await writeFile(join(root, 'sessions', 'rollout-now-glm.jsonl'), JSON.stringify({ type: 'session_meta', payload: { id: 'glm' } }) + '\n' + JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-6-sol' } }) + '\n');
    const guarded = await ask('turn/start', params);
    assert.match(guarded.error.message, /旧上下文/);
    const mismatch = await ask('codex/model-context/read', { threadId: 'glm', model: 'glm-5.3-flash', provider: 'zai' });
    assert.equal(mismatch.result.previousModel, 'gpt-6-sol');
    assert.equal(mismatch.result.status, 'needs_native_compaction');
    assert.equal(JSON.stringify(mismatch).includes('payload'), false);
    await writeFile(join(automationRoot, "automation.toml"), binding.replace('"ACTIVE"', '"PAUSED"'));
    const paused = await ask("turn/start", params);
    assert.match(paused.error.message, /绑定、状态或目标已变化/);
    const racing = await ask("turn/start", { ...params, threadId: "race", input: [{ type: "text", text: params.input[0].text.replace('daily', 'race') }] });
    assert.match(racing.error.message, /绑定、状态或目标已变化/);
    const finalTrace = (await readFile(join(root, "native-trace.jsonl"), "utf8")).trim().split("\n").map(JSON.parse);
    const starts = finalTrace.filter(m => m.method === "turn/start");
    assert.equal(starts.length, 1);
    assert.equal(starts[0].params.model, "glm-5.3-flash");
    assert.equal(starts[0].params.effort, "high");
    assert.equal(starts[0].params.collaborationMode.settings.model, "glm-5.3-flash");
    assert.equal(starts[0].params.collaborationMode.settings.developer_instructions, "keep");
    assert.deepEqual(starts[0].params.input, params.input);
    assert.equal(messages.some(m => m.method === "codex/provider-switch-request"), false);
    assert.equal(finalTrace.some(m => ["thread/archive", "thread/start", "thread/unarchive"].includes(m.method)), false);
  } finally {
    child.stdin.end();
    await closed;
    assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep));
    await rm(root, { recursive: true, force: true });
  }
});
