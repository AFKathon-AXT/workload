import test from 'node:test';
import assert from 'node:assert/strict';
import { importCalendar, exportCalendar } from '../src/server/calendar.mjs';
import { readState, writeState } from '../src/server/store.mjs';

function connectedState() {
  return {
    workspace: { mode: 'personal', timeZone: 'Asia/Seoul', version: 1, events: [], tasks: [] },
    googleTokens: {access_token:'test-token',expiresAt:Date.now()+3_600_000},
    calendar: {managed:{},lastSyncedAt:null,syncError:null},
  };
}

test('calendar import cannot silently truncate additional pages of blocking events', async () => {
  const originalFetch=globalThis.fetch;
  let calls=0;
  const state=connectedState();
  globalThis.fetch=async()=>{
    calls++;
    return new Response(JSON.stringify({items:[{id:`fixed-${calls}`,summary:'고정 일정',start:{dateTime:'2030-01-01T09:00:00+09:00'},end:{dateTime:'2030-01-01T10:00:00+09:00'}}],nextPageToken:`page-${calls+1}`}),{status:200,headers:{'Content-Type':'application/json'}});
  };
  try {
    await assert.rejects(()=>importCalendar(state,'test-workspace'),{code:'CALENDAR_LIMIT'});
    assert.equal(calls,5);
    assert.deepEqual(state.workspace.events,[], 'an incomplete calendar import must not replace the old event snapshot');
  } finally { globalThis.fetch=originalFetch; }
});

test('routine calendar sync preserves completed app-managed event history', async () => {
  const originalFetch=globalThis.fetch;
  const state=connectedState();
  const start=new Date(Date.now()-7_200_000).toISOString();
  const end=new Date(Date.now()-3_600_000).toISOString();
  state.workspace.tasks=[{id:'completed',title:'완료한 작업',blocks:[{startAt:start,endAt:end}]}];
  state.calendar.managed={'completed:0':'old-owned-event'};
  const methods=[];
  globalThis.fetch=async(_url,options={})=>{
    methods.push(options.method||'GET');
    return options.method==='DELETE' ? new Response(null,{status:204}) : new Response(JSON.stringify({id:'old-owned-event',start:{dateTime:start},end:{dateTime:end},extendedProperties:{private:{afkWorkspace:'test-workspace'}}}),{status:200});
  };
  try {
    await exportCalendar(state,'test-workspace');
    assert.equal(methods.includes('DELETE'),false,'completed history must not disappear on routine sync');
  } finally {globalThis.fetch=originalFetch;}
});

test('Supabase writes carry the fetched revision and report conflicting concurrent changes', async () => {
  const originalFetch=globalThis.fetch;
  const originalURL=process.env.SUPABASE_URL;
  const originalKey=process.env.SUPABASE_SERVICE_ROLE_KEY;
  process.env.SUPABASE_URL='https://example.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY='test-only-not-a-real-key';
  let databaseRevision=2;
  let databasePayload={workspace:{id:'test',version:1}};
  globalThis.fetch=async(url,options={})=>{
    if(!options.method)return new Response(JSON.stringify([{payload:databasePayload,revision:databaseRevision}]),{status:200});
    assert.ok(String(url).includes('rpc/afk_save_workspace'));
    const body=JSON.parse(options.body);
    if(body.p_expected_revision!==databaseRevision)return new Response(JSON.stringify({code:'40001'}),{status:409});
    databaseRevision++;
    databasePayload=body.p_payload;
    return new Response(JSON.stringify(databaseRevision),{status:200});
  };
  try {
    const first=await readState('a'.repeat(64));
    const concurrent=await readState('a'.repeat(64));
    first.workspace.version=2;
    await writeState('a'.repeat(64),first);
    assert.equal(first.__storageRevision,3);
    concurrent.workspace.version=3;
    await assert.rejects(()=>writeState('a'.repeat(64),concurrent),{code:'STATE_CONFLICT'});
    assert.equal(databasePayload.workspace.version,2,'stale writer must not overwrite successful newer state');
  } finally {
    globalThis.fetch=originalFetch;
    if(originalURL===undefined)delete process.env.SUPABASE_URL;else process.env.SUPABASE_URL=originalURL;
    if(originalKey===undefined)delete process.env.SUPABASE_SERVICE_ROLE_KEY;else process.env.SUPABASE_SERVICE_ROLE_KEY=originalKey;
  }
});
