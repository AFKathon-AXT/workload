import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {rm} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {handleAPI} from '../src/server/api.mjs';
import {createDemoWorkspace} from '../src/domain/engine.mjs';
import {writeState,sessionId} from '../src/server/store.mjs';

async function fixture() {
  const token=randomBytes(32).toString('base64url');
  const key=sessionId(token);
  const ws=createDemoWorkspace();
  const state={workspace:ws,previews:{},confirmations:{},calendar:{managed:{},lastSyncedAt:null,syncError:null}};
  await writeState(key,state);
  const call=async(method,url,body={})=>{
    let serialized='';
    const res={statusCode:200,setHeader(){},end(text=''){serialized=text;}};
    await handleAPI({method,url,body,headers:{host:'localhost',origin:'http://localhost',cookie:`afk_session=${token}`}},res);
    return {status:res.statusCode,...JSON.parse(serialized)};
  };
  return {ws,state,key,call,cleanup:()=>rm(join(resolve(process.env.DATA_DIR||'.data'),`${key}.json`),{force:true})};
}

test('pending agreement is revalidated, preserves older request records, and applies only once',async()=>{
  const f=await fixture();
  try {
    f.ws.requests.push({id:'old-record',title:'예전 요청',status:'declined',durationMinutes:30,deadlineAt:f.ws.referenceAt,replyDraft:'',createdAt:f.ws.referenceAt});
    await writeState(f.key,f.state);
    const before=structuredClone(f.ws.tasks);
    const result=await f.call('POST','/api/plans/preview',{title:'테스트 요청',deadlineAt:`${f.ws.anchorDate}T18:00:00+09:00`,durationMinutes:120,splittable:false});
    assert.equal(result.status,200);
    const preview=result.data;
    const plan=preview.plans.find(p=>p.optionType==='negotiate'&&p.feasible);
    assert.ok(plan);
    const body={previewId:preview.id,planId:plan.id,scheduleVersion:preview.scheduleVersion,idempotencyKey:'pending-check'};
    const pending=await f.call('POST','/api/plans/confirm',body);
    assert.equal(pending.status,200);
    assert.equal(pending.data.request.status,'waiting');
    assert.deepEqual(pending.data.workspace.tasks,before);
    assert.equal(pending.data.workspace.requests.length,2);
    const duplicate=await f.call('POST','/api/plans/confirm',body);
    assert.equal(duplicate.status,200);
    assert.equal(duplicate.data.workspace.requests.length,2);
    const agreed=await f.call('PATCH',`/api/requests/${pending.data.request.id}`,{action:'agree',idempotencyKey:'agree-check'});
    assert.equal(agreed.status,200);
    assert.equal(agreed.data.workspace.requests.find(r=>r.id===pending.data.request.id).status,'accepted');
    assert.equal(agreed.data.workspace.requests.find(r=>r.id==='old-record').status,'declined');
    const count=agreed.data.workspace.tasks.length;
    const retried=await f.call('PATCH',`/api/requests/${pending.data.request.id}`,{action:'agree',idempotencyKey:'agree-check'});
    assert.equal(retried.status,200);
    assert.equal(retried.data.workspace.tasks.length,count);
  } finally {await f.cleanup();}
});

test('editing remaining effort preserves historical blocks and clears only future allocation',async()=>{
  const f=await fixture();
  try {
    const task=f.ws.tasks.find(t=>t.id==='demo-study');
    const cutoff=Date.parse(f.ws.referenceAt);
    const historical={startAt:new Date(cutoff-7_200_000).toISOString(),endAt:new Date(cutoff-3_600_000).toISOString()};
    task.blocks.unshift(historical);
    await writeState(f.key,f.state);
    const result=await f.call('PATCH',`/api/tasks/${task.id}`,{remainingMinutes:150});
    assert.equal(result.status,200);
    const edited=result.data.workspace.tasks.find(t=>t.id===task.id);
    assert.deepEqual(edited.blocks,[historical]);
  } finally {await f.cleanup();}
});
