import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const directory = await mkdtemp(join(tmpdir(), 'afk-api-test-'));
process.env.DATA_DIR = directory;
for (const key of ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'GEMINI_API_KEY', 'GEMINI_MODEL', 'AI_API_URL', 'AI_API_KEY', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'VERCEL']) delete process.env[key];
const { handleAPI } = await import('../src/server/api.mjs');
after(async () => rm(directory, { recursive: true, force: true }));

async function call(path, { method = 'GET', body, cookie, origin = 'http://localhost:4317' } = {}) {
  const req = Readable.from(body === undefined ? [] : [JSON.stringify(body)]);
  req.url = path; req.method = method;
  req.headers = { host: 'localhost:4317', origin, ...(cookie ? { cookie } : {}) };
  const headers = {};
  let raw = '';
  const res = { statusCode: 200, setHeader(name, value) { headers[name.toLowerCase()] = value; }, end(value = '') { raw = String(value); } };
  await handleAPI(req, res);
  let payload; try { payload = JSON.parse(raw); } catch { payload = raw; }
  return { status: res.statusCode, headers, payload, data: payload.data, cookie: headers['set-cookie']?.split(';')[0] || cookie };
}
async function demo() {
  const first = await call('/api/workspace');
  const seeded = await call('/api/workspace/demo', { method: 'POST', cookie: first.cookie });
  return { cookie: first.cookie, workspace: seeded.data.workspace };
}
function request(ws, overrides = {}) {
  return { title: '랜딩 페이지 문구 수정', message: 'SECRET_SENTINEL_FROM_ORIGINAL', deadlineAt: new Date(`${ws.anchorDate}T18:00:00+09:00`).toISOString(), durationMinutes: 120, splittable: true, ...overrides };
}
async function preview(session, overrides = {}) {
  const result = await call('/api/plans/preview', { method: 'POST', cookie: session.cookie, body: request(session.workspace, overrides) });
  assert.equal(result.status, 200, JSON.stringify(result.payload)); return result.data;
}
function confirmBody(preview, kind = 'accept') {
  return { previewId: preview.id, planId: preview.plans.find(p => p.optionType === kind && p.feasible)?.id, scheduleVersion: preview.scheduleVersion, idempotencyKey: crypto.randomUUID() };
}

test('new users see an empty private workspace; separate cookies do not share data', async () => {
  const a = await call('/api/workspace'); const b = await call('/api/workspace');
  assert.equal(a.status, 200); assert.equal(a.data.workspace.mode, 'personal'); assert.equal(a.data.workspace.tasks.length, 0);
  assert.notEqual(a.cookie, b.cookie); assert.notEqual(a.data.workspace.id, b.data.workspace.id);
  assert.equal(a.data.capabilities.ai, false); assert.equal(a.data.capabilities.calendar, false);
  assert.match(a.headers['set-cookie'], /HttpOnly/);
});
test('three-stage demo computes, commits, and survives a fresh API read', async () => {
  const session = await demo(); const p = await preview(session); const body = confirmBody(p);
  const result = await call('/api/plans/confirm', { method: 'POST', cookie: session.cookie, body });
  assert.equal(result.status, 200, JSON.stringify(result.payload)); assert.equal(result.data.request.status, 'accepted');
  const read = await call('/api/workspace', { cookie: session.cookie });
  assert.equal(read.data.workspace.tasks.length, session.workspace.tasks.length + 1);
  assert.equal(read.data.workspace.requests.length, 1);
  assert.deepEqual(read.data.workspace.events, session.workspace.events);
  assert.ok(read.data.workspace.tasks.find(t => t.id.startsWith('request-')).blocks.length);
});
test('double click and response retry create only one commitment', async () => {
  const session = await demo(); const p = await preview(session); const body = confirmBody(p);
  const results = await Promise.all([call('/api/plans/confirm', { method: 'POST', cookie: session.cookie, body }), call('/api/plans/confirm', { method: 'POST', cookie: session.cookie, body })]);
  assert.ok(results.every(r => r.status === 200));
  const result = await call('/api/workspace', { cookie: session.cookie });
  assert.equal(result.data.workspace.requests.length, 1); assert.equal(result.data.workspace.tasks.length, 4);
});
test('edited reply is saved along with selected plan', async () => {
  const session = await demo(); const p = await preview(session);
  const result = await call('/api/plans/confirm', { method: 'POST', cookie: session.cookie, body: { ...confirmBody(p), replyDraft: '확인했어요. 이 일정으로 진행할게요.' } });
  assert.equal(result.data.request.replyDraft, '확인했어요. 이 일정으로 진행할게요.');
});
test('saving a negotiation never changes old tasks or fixed events', async () => {
  const session = await demo(); const p = await preview(session, { durationMinutes: 360 });
  const result = await call('/api/plans/confirm', { method: 'POST', cookie: session.cookie, body: confirmBody(p, 'negotiate') });
  assert.equal(result.status, 200, JSON.stringify(result.payload)); assert.equal(result.data.request.status, 'waiting');
  assert.deepEqual(result.data.workspace.tasks, session.workspace.tasks); assert.deepEqual(result.data.workspace.events, session.workspace.events);
});
test('agreement recomputes using current schedule and applies exactly once', async () => {
  const session = await demo(); const p = await preview(session, { durationMinutes: 360 });
  const pending = await call('/api/plans/confirm', { method: 'POST', cookie: session.cookie, body: confirmBody(p, 'negotiate') });
  const id = pending.data.request.id;
  const accepted = await call(`/api/requests/${id}`, { method: 'PATCH', cookie: session.cookie, body: { action: 'agree' } });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.payload)); assert.equal(accepted.data.workspace.requests[0].status, 'accepted');
  assert.equal(accepted.data.workspace.tasks.length, 4);
  const twice = await call(`/api/requests/${id}`, { method: 'PATCH', cookie: session.cookie, body: { action: 'agree' } });
  assert.equal(twice.data.workspace.tasks.length, 4);
});
test('declining a pending request leaves calendar and tasks unchanged', async () => {
  const session = await demo(); const p = await preview(session, { durationMinutes: 360 });
  const pending = await call('/api/plans/confirm', { method: 'POST', cookie: session.cookie, body: confirmBody(p, 'negotiate') });
  const result = await call(`/api/requests/${pending.data.request.id}`, { method: 'PATCH', cookie: session.cookie, body: { action: 'decline' } });
  assert.equal(result.data.workspace.requests[0].status, 'declined'); assert.deepEqual(result.data.workspace.tasks, session.workspace.tasks);
});
test('stale preview is rejected after schedule mutation', async () => {
  const session = await demo(); const p = await preview(session);
  await call('/api/events', { method: 'POST', cookie: session.cookie, body: { title: '새 약속', startAt: `${session.workspace.anchorDate}T16:00:00+09:00`, endAt: `${session.workspace.anchorDate}T17:00:00+09:00` } });
  const result = await call('/api/plans/confirm', { method: 'POST', cookie: session.cookie, body: confirmBody(p) });
  assert.equal(result.status, 409); assert.equal(result.payload.error.code, 'PLAN_NOT_FOUND');
});
test('raw request text is not persisted; missing AI is explicitly rule-based', async () => {
  const session = await demo(); await preview(session);
  for (const file of await readdir(directory)) if (file.endsWith('.json')) assert.ok(!(await readFile(join(directory, file), 'utf8')).includes('SECRET_SENTINEL_FROM_ORIGINAL'));
  const result = await call('/api/requests/analyze', { method: 'POST', cookie: session.cookie, body: { message: '문구 수정 부탁드려요.' } });
  assert.equal(result.data.source, 'rules'); assert.equal(result.data.deadlineAt, null); assert.equal(result.data.durationMinutes, null);
});
test('manual task CRUD preserves identifiers and validates deadlines', async () => {
  const session = await demo(); const payload = { title: '시험 문제 풀이', deadlineAt: `${session.workspace.anchorDate}T18:00:00+09:00`, remainingMinutes: 30, category: 'study' };
  const add = await call('/api/tasks', { method: 'POST', cookie: session.cookie, body: payload });
  const task = add.data.workspace.tasks.at(-1); assert.equal(task.title, payload.title);
  const edit = await call(`/api/tasks/${task.id}`, { method: 'PATCH', cookie: session.cookie, body: { title: '수정한 작업', remainingMinutes: 45 } });
  assert.equal(edit.data.workspace.tasks.at(-1).id, task.id); assert.equal(edit.data.workspace.tasks.at(-1).remainingMinutes, 45);
  const del = await call(`/api/tasks/${task.id}`, { method: 'DELETE', cookie: session.cookie }); assert.equal(del.data.workspace.tasks.length, 3);
  const bad = await call('/api/tasks', { method: 'POST', cookie: session.cookie, body: { ...payload, deadlineAt: '2000-01-01T00:00:00Z' } }); assert.equal(bad.status, 400);
});
test('cross-site writes, invalid duration and forged plan fail without data mutation', async () => {
  const session = await demo();
  const foreign = await call('/api/workspace/demo', { method: 'POST', cookie: session.cookie, origin: 'https://attacker.example' }); assert.equal(foreign.status, 403);
  const bad = await call('/api/plans/preview', { method: 'POST', cookie: session.cookie, body: request(session.workspace, { durationMinutes: -1 }) }); assert.equal(bad.status, 400);
  const forged = await call('/api/plans/confirm', { method: 'POST', cookie: session.cookie, body: { previewId: 'fake', planId: 'fake', scheduleVersion: 1, idempotencyKey: 'fake' } }); assert.equal(forged.status, 409);
  const result = await call('/api/workspace', { cookie: session.cookie }); assert.equal(result.data.workspace.requests.length, 0);
});
test('Sunday settings are accepted and demo exit restores personal workspace', async () => {
  const initial = await call('/api/workspace');
  const settings = await call('/api/settings', { method: 'PATCH', cookie: initial.cookie, body: { workingHours: { start: '10:00', end: '17:00', days: [7] } } }); assert.equal(settings.status, 200);
  await call('/api/workspace/demo', { method: 'POST', cookie: initial.cookie });
  const restored = await call('/api/workspace/reset', { method: 'POST', cookie: initial.cookie });
  assert.equal(restored.data.workspace.mode, 'personal'); assert.deepEqual(restored.data.workspace.workingHours.days, [7]);
});
