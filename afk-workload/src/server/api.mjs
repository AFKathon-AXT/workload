import { randomBytes, randomUUID } from 'node:crypto';
import { createDemoWorkspace, createEmptyWorkspace, previewPlans, applyPlan, planTouchesElapsedTime } from '../domain/engine.mjs';
import { analyzeMessage, hasAI } from './ai.mjs';
import { readState, writeState, withSession, sessionId, storageMode } from './store.mjs';
import { calendarState, hasCalendar, connectURL, finishOAuth, importCalendar, safeSync } from './calendar.mjs';
import { AppError, invariant } from './errors.mjs';

function json(res, status, body) {
  res.statusCode = status; res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.setHeader('Cache-Control', 'no-store'); res.end(JSON.stringify(body));
}
function fail(res, error) {
  const known = error instanceof AppError || error?.code;
  const engineInputCodes = ['OUTSIDE_HORIZON', 'DEADLINE_PASSED', 'INVALID_DATE', 'INVALID_TIME', 'INVALID_DURATION', 'TITLE_REQUIRED'];
  const engineConflictCodes = ['PLAN_NOT_FEASIBLE', 'PROTECTED_TASK', 'SCHEDULE_CHANGED'];
  const safeEngineMessage = [...engineInputCodes, ...engineConflictCodes].includes(error?.code) ? error.message : null;
  const friendly = error instanceof AppError ? error.message : safeEngineMessage || ({ STALE_VERSION: '일정이 바뀌었어요. 다시 검토해주세요.', INFEASIBLE_PLAN: '선택한 일정으로는 작업을 완료할 수 없어요. 다른 조건을 선택해주세요.', PLAN_NOT_FOUND: '검토안을 찾지 못했어요. 다시 검토해주세요.' }[error?.code]);
  json(res, error.status || (engineInputCodes.includes(error?.code) ? 400 : friendly ? 409 : 500), { error: { code: known ? error.code : 'INTERNAL_ERROR', message: friendly || '처리하지 못했어요. 입력을 유지하고 다시 시도해주세요.', retryable: error.retryable ?? true } });
  if (!known) console.error('Request failed:', error?.name || 'Error');
}
async function bodyOf(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') { try { return JSON.parse(req.body); } catch { throw new AppError('INVALID_JSON', '입력 형식을 확인해주세요.'); } }
  let data = ''; let length = 0;
  for await (const chunk of req) { length += Buffer.byteLength(chunk); if (length > 65536) throw new AppError('BODY_TOO_LARGE', '입력이 너무 길어요. 메시지를 줄여 다시 시도해주세요.', 413); data += chunk; }
  try { return data ? JSON.parse(data) : {}; } catch { throw new AppError('INVALID_JSON', '입력 형식을 확인해주세요.'); }
}
function text(value, name, max = 120) { invariant(typeof value === 'string' && value.trim() && value.length <= max, 'INVALID_INPUT', `${name}을 확인해주세요.`); return value.trim(); }
const PREVIEW_TTL = 30 * 60_000;
function minutes(value) { const n = Number(value); invariant(Number.isInteger(n) && n >= 1 && n <= 10080, 'INVALID_DURATION', '소요 시간을 1~10080분으로 입력해주세요.'); return n; }
function date(value) { invariant(typeof value === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value)), 'INVALID_DATE', '날짜와 시간을 확인해주세요.'); return new Date(value).toISOString(); }
function bool(value, fallback) { return typeof value === 'boolean' ? value : fallback; }
function requestDraft(body, state) {
  const deadlineAt = date(body.deadlineAt);
  invariant(Date.parse(deadlineAt) > Date.parse(reference(state.workspace)), 'PAST_DEADLINE', '현재 기준 시각 이후의 마감을 입력해주세요.');
  const anchor = new Intl.DateTimeFormat('en-CA', { timeZone: state.workspace.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(reference(state.workspace)));
  invariant(Date.parse(deadlineAt) <= Date.parse(`${anchor}T00:00:00+09:00`) + 7 * 86400000, 'OUTSIDE_HORIZON', '이번 검토는 오늘을 포함한 7일을 다뤄요. 검토 기간 안의 마감을 입력해주세요.');
  return { id: randomUUID(), title: text(body.title, '작업명'), message: typeof body.message === 'string' ? body.message.slice(0, 6000) : '', deadlineAt, durationMinutes: minutes(body.durationMinutes), splittable: bool(body.splittable, true) };
}
function reference(workspace) { return workspace.mode === 'demo' ? workspace.referenceAt : new Date().toISOString(); }
function newState() { return { workspace: createEmptyWorkspace(), previews: {}, confirmations: {}, calendar: { managed: {}, lastSyncedAt: null, syncError: null } }; }
function response(state, notice = null) {
  const workspace = structuredClone(state.workspace);
  // Internal stored plans and tokens never enter the public workspace response.
  for (const request of workspace.requests || []) delete request.pendingPlan;
  return { workspace, capabilities: { ai: hasAI(), calendar: hasCalendar(), storage: storageMode() }, calendar: calendarState(state), notice: notice || state.notice || null };
}
function cleanPreview(preview) { const result = structuredClone(preview); if (result.request) delete result.request.message; return result; }
function publicRequest(request) { if (!request) return null; const result = { ...request }; delete result.pendingPlan; return result; }
async function refreshCalendar(state, key) {
  if (!state.googleTokens || state.workspace.mode === 'demo') return;
  try { await importCalendar(state, key); }
  catch (error) {
    state.calendar ||= {}; state.calendar.syncError = error instanceof AppError ? error.message : '캘린더에 연결하지 못했어요.';
    await writeState(key, state);
    throw new AppError('CALENDAR_UNVERIFIED', '최신 캘린더를 확인하지 못했어요. 동기화를 다시 시도한 뒤 검토해주세요.', 503, true);
  }
}
function checkOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) { invariant(req.headers['sec-fetch-site'] !== 'cross-site', 'CROSS_SITE', '이 화면에서 다시 시도해주세요.', 403); return; }
  const allowedHost = req.headers['x-forwarded-host'] || req.headers.host;
  let host; try { host = new URL(origin).host; } catch { throw new AppError('CROSS_SITE', '요청 주소를 확인해주세요.', 403); }
  invariant(host === allowedHost, 'CROSS_SITE', '이 화면에서 다시 시도해주세요.', 403);
}
function adjustPersonalAnchor(state) {
  if (state.workspace.mode !== 'personal') return;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: state.workspace.timeZone || 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  if (state.workspace.anchorDate !== today) { state.workspace.anchorDate = today; state.workspace.referenceAt = new Date().toISOString(); state.workspace.version++; state.previews = {}; }
}

export async function handleAPI(req, res) {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`); const path = url.pathname; const method = req.method;
    if (method === 'GET' && path === '/api/health') return json(res, 200, { data: { ok: true } });
    if (method !== 'GET') checkOrigin(req);
    let token = String(req.headers.cookie || '').split(';').map(x => x.trim()).find(x => x.startsWith('afk_session='))?.slice(12);
    if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
      token = randomBytes(32).toString('base64url');
      const secure = req.headers['x-forwarded-proto'] === 'https' || process.env.VERCEL;
      res.setHeader('Set-Cookie', `afk_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800${secure ? '; Secure' : ''}`);
    }
    const key = sessionId(token); const body = method === 'GET' ? {} : await bodyOf(req);
    await withSession(key, async () => {
      const state = await readState(key) || newState(); adjustPersonalAnchor(state);
      const ws = state.workspace;
      if (method === 'GET' && path === '/api/workspace') { await writeState(key, state); return json(res, 200, { data: response(state) }); }
      if (method === 'POST' && path === '/api/workspace/demo') {
        if (ws.mode !== 'demo') state.personalBackup = structuredClone(ws);
        state.workspace = createDemoWorkspace(); state.previews = {}; state.confirmations = {};
        await writeState(key, state); return json(res, 200, { data: response(state, '예시 일정이에요. 변경 사항은 예시 공간에만 저장해요.') });
      }
      if (method === 'POST' && path === '/api/workspace/reset') {
        state.workspace = ws.mode === 'demo' && state.personalBackup ? state.personalBackup : createEmptyWorkspace();
        delete state.personalBackup; state.previews = {}; state.confirmations = {};
        await writeState(key, state); return json(res, 200, { data: response(state, '내 일정으로 돌아왔어요.') });
      }
      if (method === 'POST' && path === '/api/requests/analyze') {
        const message = text(body.message, '받은 메시지', 6000);
        const data = await analyzeMessage(message, reference(ws), ws.timeZone); return json(res, 200, { data });
      }
      if (method === 'POST' && path === '/api/plans/preview') {
        await refreshCalendar(state, key);
        const preview = previewPlans(ws, requestDraft(body, state));
        const safe = cleanPreview(preview);
        state.previews[safe.id] = { ...safe, createdAt: Date.now() };
        for (const [id, saved] of Object.entries(state.previews)) if (Date.now() - saved.createdAt > PREVIEW_TTL) delete state.previews[id];
        if (Object.keys(state.previews).length > 12) delete state.previews[Object.keys(state.previews)[0]];
        await writeState(key, state); return json(res, 200, { data: preview });
      }
      if (method === 'POST' && path === '/api/plans/confirm') {
        const idempotencyKey = text(body.idempotencyKey, '요청 번호', 160);
        const signature = `${body.previewId}:${body.planId}:${body.scheduleVersion}`;
        const prior = state.confirmations[idempotencyKey];
        if (prior) { invariant(prior.signature === signature, 'DUPLICATE_KEY', '요청 번호가 다른 작업에 사용됐어요. 다시 검토해주세요.', 409); return json(res, 200, { data: { ...response(state), request: publicRequest(ws.requests.find(r => r.id === prior.requestId)) } }); }
        const preview = state.previews[body.previewId]; invariant(preview && Date.now() - preview.createdAt <= PREVIEW_TTL, 'PLAN_NOT_FOUND', '검토안이 만료됐어요. 다시 검토해주세요.', 409);
        await refreshCalendar(state, key);
        if (preview.scheduleVersion !== ws.version) { state.previews = {}; await writeState(key, state); throw new AppError('SCHEDULE_CHANGED', '외부 캘린더나 기존 일정이 바뀌었어요. 다시 검토해주세요.', 409, true); }
        invariant(preview.scheduleVersion === ws.version && Number(body.scheduleVersion) === ws.version, 'SCHEDULE_CHANGED', '일정이 바뀌었어요. 다시 검토해주세요.', 409);
        const selected = preview.plans.find(p => p.id === body.planId); invariant(selected?.feasible, 'INFEASIBLE_PLAN', '선택한 조건으로는 완료할 수 없어요. 다른 안을 선택해주세요.', 409);
        if (ws.mode === 'personal' && !selected.requiresAgreement && planTouchesElapsedTime(selected)) {
          throw new AppError('SCHEDULE_CHANGED', '검토 중 일부 배치 시간이 지났어요. 다시 검토해주세요.', 409);
        }
        if (body.replyDraft !== undefined) {
          invariant(typeof body.replyDraft === 'string' && body.replyDraft.length <= 3000,
            'INVALID_INPUT', '답장은 3000자 이내로 입력해주세요.');
          selected.replyDraft = body.replyDraft.trim();
        }
        state.workspace = applyPlan(ws, preview, body.planId);
        state.confirmations[idempotencyKey] = { signature, requestId: preview.request.id };
        if (Object.keys(state.confirmations).length > 100) delete state.confirmations[Object.keys(state.confirmations)[0]];
        state.previews = {};
        // Persist local commitment first. External synchronization has its own visible status.
        await writeState(key, state);
        const request = state.workspace.requests.find(r => r.id === preview.request.id);
        if (request?.status === 'accepted') { await safeSync(state, key, { read: false }); await writeState(key, state); }
        return json(res, 200, { data: { ...response(state, request?.status === 'waiting' ? '협의안을 저장했어요. 동의를 받은 뒤 일정에 반영해주세요.' : '작업과 일정을 저장했어요.'), request: request ? { ...request, pendingPlan: undefined } : null } });
      }
      if (method === 'PATCH' && /^\/api\/requests\/[^/]+$/.test(path)) {
        const id = path.split('/').at(-1); const request = ws.requests.find(r => r.id === id);
        invariant(request, 'REQUEST_NOT_FOUND', '요청을 찾지 못했어요.', 404);
        invariant(['agree', 'decline'].includes(body.action), 'INVALID_ACTION', '진행할 작업을 선택해주세요.');
        if (request.status !== 'waiting') return json(res, 200, { data: response(state, '이미 처리한 요청이에요.') });
        if (body.action === 'decline') { request.status = 'declined'; request.updatedAt = new Date().toISOString(); delete request.pendingPlan; ws.version++; }
        else {
          await refreshCalendar(state, key);
          const pending = request.pendingPlan; invariant(pending, 'PLAN_NOT_FOUND', '협의안을 찾지 못했어요. 새 요청으로 다시 검토해주세요.', 409);
          const desired = { ...pending.request, id: request.id, title: request.title, deadlineAt: pending.proposedDeadlineAt, durationMinutes: pending.durationMinutes, message: '' };
          const updated = previewPlans(ws, desired);
          const accept = updated.plans.find(p => p.optionType === 'accept' && p.feasible);
          invariant(accept, 'SCHEDULE_CHANGED', '그동안 일정이 바뀌었어요. 같은 조건으로 새 요청을 검토해주세요.', 409);
          state.workspace = applyPlan(ws, updated, accept.id, { agreementConfirmed: true });
        }
        state.previews = {}; await writeState(key, state);
        if (body.action === 'agree') { await safeSync(state, key, { read: false }); await writeState(key, state); }
        return json(res, 200, { data: response(state, body.action === 'agree' ? '동의받은 조건을 일정에 반영했어요.' : '요청을 거절로 표시했어요.') });
      }
      if ((method === 'POST' && path === '/api/tasks') || (method === 'PATCH' && /^\/api\/tasks\/[^/]+$/.test(path))) {
        const existing = method === 'PATCH' ? ws.tasks.find(t => t.id === path.split('/').at(-1)) : null;
        if (method === 'PATCH') invariant(existing, 'TASK_NOT_FOUND', '작업을 찾지 못했어요.', 404);
        invariant(existing || ws.tasks.length < 100, 'TASK_LIMIT', '한 공간에는 작업을 100개까지 저장할 수 있어요.');
        const input = { ...existing, ...body };
        const deadlineAt = date(input.deadlineAt); invariant(Date.parse(deadlineAt) > Date.parse(reference(ws)), 'PAST_DEADLINE', '현재 기준 시각 이후의 마감을 입력해주세요.');
        const anchor = new Intl.DateTimeFormat('en-CA', { timeZone: ws.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(reference(ws)));
        const horizonEnd = Date.parse(`${anchor}T00:00:00+09:00`) + 7 * 86400000;
        invariant(Date.parse(deadlineAt) <= horizonEnd, 'OUTSIDE_HORIZON', '이번 버전은 앞으로 7일 안의 작업을 관리해요. 검토 기간 안의 마감을 입력해주세요.');
        const task = { id: existing?.id || randomUUID(), title: text(input.title, '작업명'), category: ['study', 'freelance', 'personal'].includes(input.category) ? input.category : 'personal', deadlineAt, remainingMinutes: minutes(input.remainingMinutes), movable: bool(input.movable, true), splittable: bool(input.splittable, true), requiresAgreement: bool(input.requiresAgreement, false), blocks: existing?.blocks || [] };
        // Edited work must be reallocated by next preview; never retain stale duration/deadline blocks.
        if (existing && (task.remainingMinutes !== existing.remainingMinutes || task.deadlineAt !== existing.deadlineAt)) {
          const cutoff = Date.parse(reference(ws));
          invariant(task.movable || !existing.blocks?.some(block => Date.parse(block.endAt) > cutoff), 'TASK_LOCKED', '배치가 고정된 작업이에요. 시간 이동을 허용한 뒤 수정해주세요.', 409);
          task.blocks = (existing.blocks || []).filter(block => Date.parse(block.startAt) < cutoff).map(block => ({ startAt: block.startAt, endAt: new Date(Math.min(Date.parse(block.endAt), cutoff)).toISOString() }));
        }
        if (existing) ws.tasks[ws.tasks.indexOf(existing)] = task; else ws.tasks.push(task);
        ws.version++; state.previews = {}; await writeState(key, state); return json(res, 200, { data: response(state) });
      }
      if (method === 'DELETE' && /^\/api\/tasks\/[^/]+$/.test(path)) {
        const id = path.split('/').at(-1); invariant(ws.tasks.some(t => t.id === id), 'TASK_NOT_FOUND', '작업을 찾지 못했어요.', 404);
        ws.tasks = ws.tasks.filter(t => t.id !== id); ws.version++; state.previews = {}; await writeState(key, state); return json(res, 200, { data: response(state) });
      }
      if (method === 'POST' && path === '/api/events') {
        const startAt = date(body.startAt), endAt = date(body.endAt);
        invariant(Date.parse(startAt) < Date.parse(endAt), 'INVALID_EVENT', '종료 시간을 시작 시간 이후로 입력해주세요.');
        invariant(ws.events.filter(e => e.source === 'manual').length < 100, 'EVENT_LIMIT', '직접 추가하는 일정은 100개까지 저장할 수 있어요.');
        ws.events.push({ id: randomUUID(), title: text(body.title, '일정명'), startAt, endAt, source: 'manual', appManaged: false }); ws.version++; state.previews = {};
        await writeState(key, state); return json(res, 200, { data: response(state) });
      }
      if (method === 'DELETE' && /^\/api\/events\/[^/]+$/.test(path)) {
        const event = ws.events.find(e => e.id === path.split('/').at(-1)); invariant(event?.source === 'manual', 'EVENT_PROTECTED', '외부 캘린더 일정은 원래 캘린더에서 수정해주세요.', 403);
        ws.events = ws.events.filter(e => e.id !== event.id); ws.version++; state.previews = {}; await writeState(key, state); return json(res, 200, { data: response(state) });
      }
      if (method === 'PATCH' && path === '/api/settings') {
        const hours = body.workingHours;
        invariant(hours && /^\d{2}:\d{2}$/.test(hours.start) && /^\d{2}:\d{2}$/.test(hours.end), 'INVALID_HOURS', '작업 가능 시간을 확인해주세요.');
        const validClock = s => { const [h, m] = s.split(':').map(Number); return h >= 0 && h <= 23 && m >= 0 && m <= 59; };
        invariant(validClock(hours.start) && validClock(hours.end) && hours.start < hours.end, 'INVALID_HOURS', '같은 날의 시작·종료 시간을 확인해주세요.');
        invariant(Array.isArray(hours.days) && hours.days.length && hours.days.every(n => Number.isInteger(n) && n >= 1 && n <= 7), 'INVALID_DAYS', '작업 가능한 요일을 하나 이상 선택해주세요.');
        ws.workingHours = { start: hours.start, end: hours.end, days: [...new Set(hours.days)] }; ws.version++; state.previews = {}; await writeState(key, state); return json(res, 200, { data: response(state) });
      }
      if (method === 'GET' && path === '/api/calendar/connect') {
        const location = connectURL(state); await writeState(key, state); res.statusCode = 302; res.setHeader('Location', location); return res.end();
      }
      if (method === 'GET' && path === '/api/calendar/callback') {
        try { await finishOAuth(state, url.searchParams); await importCalendar(state, key); state.notice = '캘린더를 연결하고 일정을 불러왔어요.'; }
        catch (e) { state.notice = e instanceof AppError ? e.message : '캘린더 연결을 완료하지 못했어요. 다시 시도해주세요.'; }
        await writeState(key, state); res.statusCode = 302; res.setHeader('Location', '/'); return res.end();
      }
      if (method === 'POST' && path === '/api/calendar/sync') {
        invariant(state.googleTokens, 'CALENDAR_NOT_CONNECTED', '캘린더를 연결한 뒤 다시 시도해주세요.', 409);
        await safeSync(state, key); state.previews = {}; await writeState(key, state); return json(res, 200, { data: response(state) });
      }
      if (method === 'POST' && path === '/api/calendar/disconnect') {
        delete state.googleTokens; delete state.oauth; state.calendar = { managed: {}, lastSyncedAt: null, syncError: null };
        ws.events = ws.events.filter(e => e.source !== 'google'); ws.version++; state.previews = {};
        await writeState(key, state); return json(res, 200, { data: response(state, '캘린더 연결을 해제했어요. 외부 캘린더의 기존 일정은 그대로예요.') });
      }
      throw new AppError('NOT_FOUND', '요청한 기능을 찾지 못했어요.', 404);
    });
  } catch (error) { fail(res, error); }
}
