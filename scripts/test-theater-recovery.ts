import assert from 'node:assert/strict';
import type { TheaterSession } from '../src/types';
import { parseTheaterReply } from '../src/lib/theater/theaterReply';

const storage = new Map<string,string>();
Object.assign(globalThis, {
  localStorage: {getItem: (k:string)=>storage.get(k) ?? null,
    setItem: (k:string,v:string)=>storage.set(k,v), removeItem:(k:string)=>storage.delete(k)},
  fetch: () => { throw new Error('Network access forbidden in local recovery'); },
});
const {resolveTheaterTurn} = await import('../src/lib/theater/theaterEngine');
const {captureSessionSnapshot, truncateAndRollbackSession} = await import('../src/lib/theater/theaterHistory');
const {createInitialConquestState} = await import('../src/lib/theater/theaterConquest');
const {saveTheaterSessionToDb,loadTheaterSessionsFromDb} = await import('../src/lib/theater/theaterDb');

const receipt = (raw: string, finishReason?:string) => ({raw, finishReason, receivedAt:123456});
const parse = (raw:string, reason?:string)=>parseTheaterReply(receipt(raw,reason));
assert.equal(parse('说明\n```json\n{"content":"你好！","statDelta":{"favor":2,},}\n```').statDelta.favor,2);
assert.equal(parse("{content:'路上小心。'}").content,'路上小心。');
assert.equal(parse('（他转过身）你来了。').content,'（他转过身）你来了。');
assert.equal(parse('{"content":"这句"引语"还在。","statDelta":').content,'这句"引语"还在。');
assert.equal(parse('{"content":"前半句','MAX_TOKENS').content,'前半句');
assert.throws(()=>parse('','SAFETY'),/限制/);
assert.throws(()=>parse('','length'),/截断/);
assert.throws(()=>parse(''),/空/);
for(const raw of ['<html>bad gateway</html>','{"error":"oops"}','{"thoughts":"secret"}','ERROR: 402.','Bad Gateway.','Service unavailable.','{}'])
  assert.throws(()=>parse(raw));

const base = { id:'story',characterId:'role',status:'playing',chapter:'一',currentLocation:'城外',
  currentTime:'清晨',intimacy:40,messages:[],tempMemories:[],
  conquestState:createInitialConquestState(true,{favor:10,trust:30}) } as unknown as TheaterSession;
const initial=captureSessionSnapshot(base);
base.conquestState!.stats.favor=40;
const before=captureSessionSnapshot(base);
base.messages=[{id:'open',sender:'ai',text:'开局',timestamp:1,stateAfter:initial},
  {id:'user',sender:'user',text:'进城吧',timestamp:2,stateBefore:before}];
const original=JSON.stringify(base);
const raw='{"content":"好。","updatedLocation":"城内","intimacyDelta":2,"statDelta":{"favor":3}}';
const apply = (session:TheaterSession, text=raw)=>resolveTheaterTurn(session,receipt(text),'进城吧').next;
const success=apply(base);
assert.equal(JSON.stringify(base),original);
assert.equal(success.conquestState!.stats.favor,43);
assert.equal(success.messages[2].stateBefore!.conquestState!.stats.favor,40);
assert.equal(success.messages[2].stateAfter!.conquestState!.stats.favor,43);
assert.equal(success.conquestState!.logs[0].messageId,success.messages[2].id);
let current=structuredClone(success);
for(let i=0;i<5;i++){
  const draft=truncateAndRollbackSession(current,2,true);
  assert.equal(draft.conquestState!.stats.favor,40);
  assert.equal(draft.currentLocation,'城外');
  assert.equal(draft.intimacy,40);
  assert.throws(()=>apply(draft,'{}'));
  assert.deepEqual(current.conquestState!.stats,success.conquestState!.stats);
  current=apply(draft);
  assert.equal(current.conquestState!.stats.favor,43);
  assert.equal(current.intimacy,42);
  assert.equal(current.messages.length,3);
}
const legacy=structuredClone(success);
delete legacy.messages[2].stateBefore;
delete legacy.messages[2].stateAfter;
delete legacy.messages[2].stateDelta;
assert.equal(truncateAndRollbackSession(legacy,2,true).conquestState!.stats.favor,40);
for (const broken of ['{"content":"好。","statDelta":{"favor":','好的。','{"content":"好。","statDelta":{"favor":"oops"}}']){
  const recovered=apply(base,broken);
  assert.equal(recovered.messages[2].recoveryNotice?.includes('数值未更新'),true);
  assert.deepEqual(recovered.conquestState,base.conquestState);
}
const saved={...base,lastError:{message:'恢复',receipt:receipt(raw),userMessageId:'user'}};
await saveTheaterSessionToDb(saved);
const [loaded]=await loadTheaterSessionsFromDb();
const resumed=resolveTheaterTurn(loaded,loaded.lastError!.receipt!,'进城吧').next;
await saveTheaterSessionToDb(resumed);
const [done]=await loadTheaterSessionsFromDb();
assert.equal(done.lastError,undefined);
assert.equal(done.conquestState!.stats.favor,43);
const {runTheaterTurn}=await import('../src/lib/theater/theaterTurn');
let calls=0;
const regen={targetRegenId:success.messages[2].id};
const broken=async()=>{ calls++; return receipt('{"thoughts":"incomplete'); };
const first=runTheaterTurn(success,regen,broken);
await assert.rejects(runTheaterTurn(success,regen,broken),/重复/);
const failed=await first;
assert.deepEqual(failed.next.messages,success.messages);
assert.deepEqual(failed.next.conquestState,success.conquestState);
const [restored]=await loadTheaterSessionsFromDb();
assert.equal(restored.lastError?.receipt?.raw,'{"thoughts":"incomplete');
const local=await runTheaterTurn(restored,restored.lastError!);
assert.equal(calls,1);
assert.equal(local.next.messages[2].id,regen.targetRegenId);
const networkFail=await runTheaterTurn(local.next,local.next.lastError!,async()=>{throw Error('offline')});
assert.equal(networkFail.next.lastError?.receipt?.raw,restored.lastError?.receipt?.raw);
const interrupted={...restored.lastError!,receipt:receipt(raw)};
const recovered=await runTheaterTurn(restored,interrupted);
assert.equal(recovered.next.lastError,undefined);
assert.equal(recovered.next.conquestState!.stats.favor,43);
assert.equal(recovered.next.messages.length,3);
assert.equal(calls,1);
await assert.rejects(runTheaterTurn(recovered.next,interrupted),/剧情已变化/);
const editFail=await runTheaterTurn(success,{userMessageId:'user',editText:'再等等'},broken);
assert.deepEqual(editFail.next.messages,success.messages);
const editSuccess=await runTheaterTurn(editFail.next,editFail.next.lastError!,async(_,prompt)=>{
  assert.equal(prompt,'再等等');
  return receipt('{"content":"好。","statDelta":{"favor":-1}}');
});
assert.equal(editSuccess.next.conquestState!.stats.favor,39);
assert.equal(editSuccess.next.messages[1].text,'再等等');
console.log('PASS: duplicate request, interrupted cache, network failure, stale retry and edited turn');
console.log('PASS: theater parser, five regenerations, legacy rollback, local recovery and cleanup');
process.exit(0);
