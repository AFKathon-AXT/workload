import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {rm} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {handleAPI} from '../src/server/api.mjs';
import {createDemoWorkspace,createEmptyWorkspace} from '../src/domain/engine.mjs';
import {writeState,readState,sessionId} from '../src/server/store.mjs';

async function fixture(ws = createDemoWorkspace()) {
  const token=randomBytes(32).toString('base64url');
  const key=sessionId(token);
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
    const body={previewId:preview.id,planId:plan.id,scheduleVersion:preview.scheduleVersion,idempotencyKey:'pending-check',replyDraft:'제안한 마감으로 조정할 수 있을까요?'};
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
    const agreedRequest = agreed.data.workspace.requests.find(r=>r.id===pending.data.request.id);
    assert.equal(agreedRequest.status,'accepted');
    assert.equal(agreedRequest.selectedOption, 'negotiate');
    assert.equal(agreedRequest.replyDraft, body.replyDraft);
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


test('expired review plans cannot be confirmed without another preview', async () => {
  const f = await fixture();
  try {
    const { data: preview } = await f.call('POST', '/api/plans/preview', {
      title: '만료된 검토', deadlineAt: f.ws.anchorDate + 'T18:00:00+09:00', durationMinutes: 120,
    });
    const stored = await readState(f.key);
    stored.previews[preview.id].createdAt -= 31 * 60_000;
    await writeState(f.key, stored);
    const result = await f.call('POST', '/api/plans/confirm', {
      previewId: preview.id, planId: preview.plans[0].id,
      scheduleVersion: preview.scheduleVersion, idempotencyKey: 'expired-review',
    });
    assert.equal(result.status, 409);
    assert.equal(result.error.code, 'PLAN_NOT_FOUND');
    assert.deepEqual((await readState(f.key)).workspace, f.ws);
  } finally { await f.cleanup(); }
});

test('a personal plan cannot add a block after its start has passed', async () => {
  const ws = createEmptyWorkspace();
  ws.workingHours.days = [1, 2, 3, 4, 5, 6, 7];
  const f = await fixture(ws);
  try {
    const { data: preview } = await f.call('POST', '/api/plans/preview', {
      title: '시작 시각이 지난 작업', deadlineAt: new Date(Date.now() + 2 * 86400000).toISOString(),
      durationMinutes: 30,
    });
    const plan = preview.plans[0];
    assert.equal(plan.feasible, true);
    const stored = await readState(f.key);
    const oldBlock = stored.previews[preview.id].plans[0].blocks[0];
    oldBlock.startAt = new Date(Date.now() - 60_000).toISOString();
    await writeState(f.key, stored);
    const result = await f.call('POST', '/api/plans/confirm', {
      previewId: preview.id, planId: plan.id,
      scheduleVersion: preview.scheduleVersion, idempotencyKey: 'elapsed-review',
    });
    assert.equal(result.status, 409);
    assert.equal(result.error.code, 'SCHEDULE_CHANGED');
    assert.deepEqual((await readState(f.key)).workspace, ws);
  } finally { await f.cleanup(); }
});
