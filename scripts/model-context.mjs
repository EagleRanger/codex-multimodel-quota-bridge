import { open, realpath } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, sep } from 'node:path';

// Bound total I/O separately from memory. Tool payloads are discarded while
// scanning; only candidate metadata records are assembled, at most 8 MiB each.
export async function scanContextMetadata(file, start, end) {
  let position=start, skipPartial=start>0, latest=null;
  let prefix=Buffer.alloc(0), parts=[], size=0, candidate=null, oversized=false;
  const reset=()=>{prefix=Buffer.alloc(0);parts=[];size=0;candidate=null;oversized=false};
  const consume=(piece, complete)=>{
    if(skipPartial){if(complete)skipPartial=false;return}
    size+=piece.length;
    if(prefix.length<512)prefix=Buffer.concat([prefix,piece.subarray(0,512-prefix.length)]);
    if(candidate===null && (prefix.length===512 || complete)) candidate=/"type"\s*:\s*"(?:turn_context|compacted)"/.test(prefix.toString('utf8'));
    if(size>8*1024*1024){oversized=true;parts=[]}
    else if(candidate!==false && !oversized)parts.push(piece);
    if(!complete)return;
    if(candidate){
      if(oversized)latest={unknown:'最近上下文记录超过有界元数据内存预算。'};
      else try{
        const event=JSON.parse(Buffer.concat(parts).toString('utf8'));
        if(['turn_context','compacted'].includes(event.type))latest={type:event.type,timestamp:event.timestamp,model:event.payload?.model};
      }catch{latest={unknown:'最近上下文记录不完整。'}}
    }
    reset();
  };
  while(position<end){
    const block=Buffer.alloc(Math.min(1024*1024,end-position));
    const {bytesRead}=await file.read(block,0,block.length,position);
    if(bytesRead!==block.length)return {unknown:'历史读取期间发生变化，请先核对原生状态。'};
    let offset=0,index;
    while((index=block.indexOf(10,offset))!==-1){consume(block.subarray(offset,index),true);offset=index+1}
    if(offset<block.length)consume(block.subarray(offset),false);
    position+=bytesRead;
  }
  if(size)consume(Buffer.alloc(0),true);
  return latest;
}

// Read only metadata from a bounded tail of the native-authoritative rollout.
// This never edits history, transmits content, or scans other tasks.
export async function inspectModelContext({ thread, threadId, model, provider, codexHome, providerForModel, maxBytes = 32 * 1024 * 1024 }) {
  if (!thread || thread.id !== threadId || thread.model !== model || thread.modelProvider !== provider || providerForModel(model) !== provider) {
    throw new Error('原生任务、所选模型和供应商不一致，未核验上下文。');
  }
  if (thread.status?.type === 'active') throw new Error('目标任务正在执行，不能核验或压缩切换上下文。');
  const unknown = reason => ({ status: 'unknown', reason, threadId, model, provider });
  if (!thread.path || !isAbsolute(thread.path)) return unknown('原生任务没有可核验的历史路径。');
  const path = await realpath(thread.path);
  const roots = await Promise.all(['sessions', 'archived_sessions'].map(name => realpath(join(codexHome, name)).catch(() => null)));
  if (!roots.some(root => { if (!root) return false; const rel = relative(root, path); return rel && !rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel); }) || !basename(path).endsWith(`-${threadId}.jsonl`)) {
    throw new Error('原生历史路径或任务编号不一致，未读取。');
  }
  const file = await open(path, 'r');
  try {
    const before = await file.stat();
    const head = Buffer.alloc(Math.min(before.size, 256 * 1024));
    const headRead = await file.read(head, 0, head.length, 0);
    const first = head.subarray(0, headRead.bytesRead).toString('utf8').split('\n')[0];
    // session_meta can contain huge base instructions. Extract its identity,
    // rather than parsing or returning those instructions.
    if (!/"type"\s*:\s*"session_meta"/.test(first) || !first.includes(`"${threadId}"`) || !new RegExp('"id"\\s*:\\s*"' + threadId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '"').test(first)) {
      throw new Error('原生历史头部身份不可核验。');
    }
    const start = Math.max(0, before.size - maxBytes);
    const event = await scanContextMetadata(file, start, before.size);
    const after = await file.stat();
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) return unknown('历史读取期间发生变化，请先核对原生状态。');
    if (event?.unknown) return unknown(event.unknown);
    if (event) {
      if (event.type === 'compacted') return { status: 'compatible', basis: 'native_compaction', compactedAt: event.timestamp, threadId, model, provider };
      const previousModel = event.model;
      if (typeof previousModel !== 'string' || !/^(gpt-|glm-|deepseek-)/.test(previousModel)) return unknown('旧上下文模型无法识别。');
      const previousProvider = previousModel.startsWith('glm-') ? 'zai'
        : previousModel.startsWith('deepseek-') ? 'deepseek' : providerForModel(previousModel);
      return { status: previousProvider === provider ? 'compatible' : 'needs_native_compaction', basis: 'turn_context', previousModel, previousProvider, contextAt: event.timestamp, threadId, model, provider };
    }
    return start ? unknown('有界历史范围内没有上下文元数据。') : { status: 'compatible', basis: 'no_previous_context', threadId, model, provider };
  } finally { await file.close(); }
}
