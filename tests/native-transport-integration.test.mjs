import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const proxyScript = process.env.PICKER_PROXY_TEST_SCRIPT ?? fileURLToPath(new URL('../scripts/app-server-proxy.mjs',import.meta.url));

test('successful version probe works under the desktop Windows PowerShell error policy', {skip:process.platform!=='win32'}, async()=>{
  const root=await mkdtemp(join(tmpdir(),'picker-transport-fixture-'));
  const bin=join(root,'OpenAI','Codex','bin');await mkdir(bin,{recursive:true});
  await copyFile(process.execPath,join(bin,'codex.exe'));
  const script=join(root,'probe.ps1');
  await writeFile(script,`$ErrorActionPreference = 'Stop'\n$result = & $env:PICKER_PROBE_NODE $env:PICKER_PROBE_SCRIPT --version 2>&1\nif ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }\n$result\n`);
  const child=spawn(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script],{
    cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe'],
    env:{...process.env,LOCALAPPDATA:root,USERPROFILE:root,CODEX_HOME:root,CODEX_CLI_PATH:'',PATH:'',PICKER_PROBE_NODE:process.execPath,PICKER_PROBE_SCRIPT:proxyScript},
  });
  let stdout='',stderr='',timer;
  child.stdout.on('data',x=>stdout+=x);child.stderr.on('data',x=>stderr+=x);
  const exited=new Promise(resolve=>child.once('close',(code,signal)=>resolve({code,signal})));
  try{
    const result=await Promise.race([exited,new Promise((_,reject)=>timer=setTimeout(()=>reject(Error('PowerShell version probe hung')),5000))]);
    assert.equal(result.code,0,stderr);
    assert.match(stdout,/^v\d+\.\d+\.\d+/m);
    assert.equal(stderr,'','successful probes must not emit a NativeCommandError');
  }finally{
    clearTimeout(timer);child.kill();await exited;
    assert.ok(resolve(root).startsWith(resolve(tmpdir())+sep));await rm(root,{recursive:true,force:true});
  }
});

for (const ignoresEof of [false,true]) test(`parent disconnect ${ignoresEof?'bounds shutdown of an unresponsive backend':'drains and closes its owned backend'}`, {skip:process.platform!=='win32'}, async()=>{
  const root=await mkdtemp(join(tmpdir(),'picker-transport-fixture-'));
  const bin=join(root,'OpenAI','Codex','bin');await mkdir(bin,{recursive:true});
  await copyFile(process.execPath,join(bin,'codex.exe'));
  await writeFile(join(root,'desktop-model-providers.json'),JSON.stringify({default_provider:'openai',model_providers:{}}));
  await writeFile(join(root,'app-server'),`
    setInterval(()=>{},1000);
    const input=require('node:readline').createInterface({input:process.stdin});
    input.on('line',line=>{const m=JSON.parse(line);process.stdout.write(JSON.stringify({id:m.id,result:{pid:process.pid}})+'\\n')});
    input.on('close',()=>{${ignoresEof?'':`process.stdout.write(JSON.stringify({method:'fixture/shutdown',params:{graceful:true}})+'\\n',()=>process.exit(0));`}});
  `);
  const child=spawn(process.execPath,[proxyScript,'app-server'],{
    cwd:root,windowsHide:true,stdio:['pipe','pipe','pipe'],
    env:{...process.env,LOCALAPPDATA:root,USERPROFILE:root,CODEX_HOME:root,CODEX_CLI_PATH:'',PATH:''},
  });
  let stdout='',stderr='',timer,nativePid;
  child.stdout.on('data',x=>stdout+=x);child.stderr.on('data',x=>stderr+=x);
  const exited=new Promise(resolve=>child.once('close',(code,signal)=>resolve({code,signal})));
  try{
    const ready=new Promise(resolve=>child.stdout.on('data',()=>{
      for(const line of stdout.trim().split('\n')){try{const m=JSON.parse(line);if(m.id===1){nativePid=m.result.pid;resolve()}}catch{}}
    }));
    child.stdin.write(JSON.stringify({id:1,method:'test/ready',params:{}})+'\n');
    await Promise.race([ready,new Promise((_,reject)=>timer=setTimeout(()=>reject(Error('fixture not ready: '+stderr)),3000))]);
    clearTimeout(timer);
    child.stdin.end();
    const result=await Promise.race([exited,new Promise((_,reject)=>timer=setTimeout(()=>reject(Error('parent disconnected but proxy or native backend survived: '+stderr)),4500))]);
    assert.equal(result.code,ignoresEof?1:0);
    assert.throws(()=>process.kill(nativePid,0),{code:'ESRCH'},'owned native backend must not be orphaned');
    if(!ignoresEof){
      assert.equal(stdout.trim().split('\n').map(JSON.parse).filter(x=>x.method==='fixture/shutdown').length,1,'graceful final frame must drain exactly once');
      assert.equal(stderr,'');
    }
    const state=JSON.parse(await readFile(join(root,'CodexModelPicker','app-server-proxy-state.json'),'utf8'));
    assert.equal(state.status,'closed');
  }finally{
    clearTimeout(timer);child.stdin.destroy();child.kill();await exited;
    if(nativePid){try{process.kill(nativePid)}catch{}}
    assert.ok(resolve(root).startsWith(resolve(tmpdir())+sep));await rm(root,{recursive:true,force:true});
  }
});

for (const appServer of [true, false]) test(`native exit closes ${appServer ? 'app-server' : 'passthrough'} proxy while parent stdin remains open`, {skip:process.platform!=='win32'}, async()=>{
  const root=await mkdtemp(join(tmpdir(),'picker-transport-fixture-'));
  const bin=join(root,'OpenAI','Codex','bin');await mkdir(bin,{recursive:true});
  await copyFile(process.execPath,join(bin,'codex.exe'));
  await writeFile(join(root,'desktop-model-providers.json'),JSON.stringify({default_provider:'openai',model_providers:{}}));
  const entry=appServer?'app-server':'native-fixture';
  await writeFile(join(root,entry),`
    require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
      const m=JSON.parse(line);
      if(m.method==='test/exit') process.stdout.write(JSON.stringify({id:m.id,result:{final:true}})+'\\n',()=>process.exit(23));
    });
  `);
  const child=spawn(process.execPath,[process.env.PICKER_PROXY_TEST_SCRIPT ?? fileURLToPath(new URL('../scripts/app-server-proxy.mjs',import.meta.url)),entry],{
    cwd:root,windowsHide:true,stdio:['pipe','pipe','pipe'],
    env:{...process.env,LOCALAPPDATA:root,USERPROFILE:root,CODEX_HOME:root,CODEX_CLI_PATH:'',PATH:''},
  });
  let stdout='',stderr='',timer;
  child.stdout.on('data',x=>stdout+=x);child.stderr.on('data',x=>stderr+=x);
  const exited=new Promise(resolve=>child.once('exit',(code,signal)=>resolve({code,signal})));
  try{
    // Keep parent input OPEN, as Electron does. The native child exits anyway.
    child.stdin.write(JSON.stringify({id:1,method:'test/pending',params:{}})+'\n');
    child.stdin.write(JSON.stringify({id:2,method:'test/exit',params:{}})+'\n');
    const result=await Promise.race([exited,new Promise((_,reject)=>timer=setTimeout(()=>reject(Error('proxy stranded with open stdin: '+stderr)),4000))]);
    assert.equal(result.code,23);
    const messages=stdout.trim().split('\n').filter(Boolean).map(JSON.parse);
    assert.equal(messages.filter(x=>x.id===2).length,1,'final frame must not be duplicated or discarded');
    assert.equal(messages.find(x=>x.id===2)?.result.final,true);
    if(appServer){
      assert.match(messages.find(x=>x.id===1)?.error.message,/unconfirmed/);
      const state=JSON.parse(await readFile(join(root,'CodexModelPicker','app-server-proxy-state.json'),'utf8'));
      assert.equal(state.status,'closed');assert.equal(state.exit.code,23);
    }
  }finally{
    clearTimeout(timer);child.stdin.destroy();child.kill();await exited;
    assert.ok(resolve(root).startsWith(resolve(tmpdir())+sep));await rm(root,{recursive:true,force:true});
  }
});
