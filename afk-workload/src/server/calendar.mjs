import { createHash, randomBytes } from 'node:crypto';
import { AppError } from './errors.mjs';

export const hasCalendar = () => Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.GOOGLE_REDIRECT_URI && (!process.env.VERCEL || process.env.TOKEN_ENCRYPTION_KEY));
export function calendarState(state) {
  return { connected: Boolean(state.googleTokens), lastSyncedAt: state.calendar?.lastSyncedAt || null, syncError: state.calendar?.syncError || null };
}

export function connectURL(state) {
  if (!hasCalendar()) throw new AppError('CALENDAR_NOT_CONFIGURED', '캘린더 연결 설정이 아직 준비되지 않았어요. 일정을 직접 추가해서 사용할 수 있어요.', 503);
  if (state.workspace.mode === 'demo') throw new AppError('DEMO_CALENDAR', '예시 일정은 외부 캘린더와 연결하지 않아요. 내 일정으로 시작한 뒤 연결해주세요.');
  const token = randomBytes(24).toString('base64url'); const verifier = randomBytes(48).toString('base64url');
  state.oauth = { token, verifier, expiresAt: Date.now() + 10 * 60 * 1000 };
  const params = new URLSearchParams({ client_id: process.env.GOOGLE_CLIENT_ID, redirect_uri: process.env.GOOGLE_REDIRECT_URI, response_type: 'code', scope: 'https://www.googleapis.com/auth/calendar.events', access_type: 'offline', prompt: 'consent', state: token, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

async function tokenRequest(values) {
  const response = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', signal: AbortSignal.timeout(12000), headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: process.env.GOOGLE_CLIENT_ID, client_secret: process.env.GOOGLE_CLIENT_SECRET, ...values }) });
  if (!response.ok) throw new AppError('CALENDAR_AUTH_FAILED', '캘린더 인증을 완료하지 못했어요. 다시 연결해주세요.', 401, true);
  return response.json();
}

export async function finishOAuth(state, params) {
  if (!state.oauth || state.oauth.expiresAt < Date.now() || !params.get('state') || state.oauth.token !== params.get('state')) throw new AppError('OAUTH_EXPIRED', '연결 요청이 만료됐어요. 다시 연결해주세요.', 400, true);
  if (params.get('error')) { delete state.oauth; throw new AppError('OAUTH_CANCELLED', '캘린더 연결을 취소했어요. 직접 입력으로 계속 사용할 수 있어요.'); }
  const code = params.get('code'); if (!code) throw new AppError('OAUTH_NO_CODE', '캘린더 연결을 완료하지 못했어요. 다시 연결해주세요.', 400, true);
  const result = await tokenRequest({ code, code_verifier: state.oauth.verifier, grant_type: 'authorization_code', redirect_uri: process.env.GOOGLE_REDIRECT_URI });
  state.googleTokens = { access_token: result.access_token, refresh_token: result.refresh_token || state.googleTokens?.refresh_token, expiresAt: Date.now() + result.expires_in * 1000 };
  delete state.oauth; state.calendar = { ...state.calendar, syncError: null, managed: state.calendar?.managed || {} };
}

async function accessToken(state) {
  if (!state.googleTokens) throw new AppError('CALENDAR_NOT_CONNECTED', '캘린더를 연결한 뒤 다시 시도해주세요.', 409);
  if (state.googleTokens.expiresAt > Date.now() + 60000) return state.googleTokens.access_token;
  if (!state.googleTokens.refresh_token) throw new AppError('CALENDAR_RECONNECT', '캘린더를 다시 연결해주세요.', 401, true);
  const result = await tokenRequest({ grant_type: 'refresh_token', refresh_token: state.googleTokens.refresh_token });
  state.googleTokens = { ...state.googleTokens, access_token: result.access_token, expiresAt: Date.now() + result.expires_in * 1000 };
  return result.access_token;
}

async function google(state, path, options = {}) {
  const response = await fetch(`https://www.googleapis.com/calendar/v3/${path}`, { ...options, signal: AbortSignal.timeout(12000), headers: { Authorization: `Bearer ${await accessToken(state)}`, 'Content-Type': 'application/json', ...options.headers } });
  if (!response.ok) {
    const error = new AppError(response.status === 401 ? 'CALENDAR_RECONNECT' : 'CALENDAR_SYNC_FAILED', response.status === 401 ? '캘린더를 다시 연결해주세요.' : '캘린더에 반영하지 못했어요. 다시 시도해주세요.', response.status, true);
    throw error;
  }
  return response.status === 204 ? null : response.json();
}

export async function importCalendar(state, workspaceKey) {
  if (state.workspace.mode === 'demo') throw new AppError('DEMO_CALENDAR', '예시 일정은 외부 캘린더에 반영하지 않아요.');
  const start = new Date(); const end = new Date(start.getTime() + 7 * 86400000);
  const params = new URLSearchParams({ timeMin: start.toISOString(), timeMax: end.toISOString(), singleEvents: 'true', orderBy: 'startTime', maxResults: '250' });
  let imported = []; let pages = 0;
  do {
    const result = await google(state, `calendars/primary/events?${params}`);
    for (const event of result.items || []) {
      if (event.status === 'cancelled' || event.transparency === 'transparent') continue;
      if (event.extendedProperties?.private?.afkWorkspace === workspaceKey) continue;
      const startAt = event.start?.dateTime || (event.start?.date ? `${event.start.date}T00:00:00+09:00` : null);
      const endAt = event.end?.dateTime || (event.end?.date ? `${event.end.date}T00:00:00+09:00` : null);
      if (!startAt || !endAt) continue;
      imported.push({ id: `google-${event.id}`, title: event.summary || '제목 없는 일정', startAt: new Date(startAt).toISOString(), endAt: new Date(endAt).toISOString(), source: 'google', appManaged: false });
    }
    pages++;
    if (!result.nextPageToken) break;
    if (pages >= 5) throw new AppError('CALENDAR_LIMIT', '불러올 일정이 너무 많아 전체 일정을 확인하지 못했어요. 동기화를 완료하지 않았어요.');
    params.set('pageToken', result.nextPageToken);
  } while (true);
  const old = state.workspace.events.filter(e => e.source === 'google');
  if (JSON.stringify(old) !== JSON.stringify(imported)) { state.workspace.events = [...state.workspace.events.filter(e => e.source !== 'google'), ...imported]; state.workspace.version++; }
  state.calendar = { ...state.calendar, lastSyncedAt: new Date().toISOString(), syncError: null };
}

export async function exportCalendar(state, workspaceKey) {
  if (state.workspace.mode === 'demo') throw new AppError('DEMO_CALENDAR', '예시 일정은 외부 캘린더에 반영하지 않아요.');
  state.calendar ||= {}; state.calendar.managed ||= {};
  const wanted = new Map();
  for (const task of state.workspace.tasks) {
    for (const [index, block] of (task.blocks || []).entries()) {
      if (Date.parse(block.endAt) <= Date.now()) continue;
      const key = `${task.id}:${index}`; const id = createHash('sha256').update(`${workspaceKey}:${key}`).digest('hex').slice(0, 40);
      wanted.set(key, { id, task, block });
    }
  }
  // Never edit/delete arbitrary Google events: check app-specific ownership first.
  for (const [key, desired] of wanted) {
    const body = { summary: desired.task.title, start: { dateTime: desired.block.startAt, timeZone: state.workspace.timeZone }, end: { dateTime: desired.block.endAt, timeZone: state.workspace.timeZone }, description: 'AFK Workload에서 확정한 작업 일정', extendedProperties: { private: { afkWorkspace: workspaceKey, afkTask: desired.task.id } } };
    let existing;
    try { existing = await google(state, `calendars/primary/events/${desired.id}`); }
    catch (e) { if (e.status !== 404 && e.status !== 410) throw e; }
    if (existing) {
      if (existing.extendedProperties?.private?.afkWorkspace !== workspaceKey) throw new AppError('CALENDAR_OWNERSHIP', '이 앱이 만든 일정인지 확인하지 못해 변경을 중단했어요.', 409);
      await google(state, `calendars/primary/events/${desired.id}`, { method: 'PATCH', body: JSON.stringify(body) });
    } else {
      await google(state, 'calendars/primary/events', { method: 'POST', body: JSON.stringify({ id: desired.id, ...body }) });
    }
    state.calendar.managed[key] = desired.id;
  }
  for (const [key, id] of Object.entries(state.calendar.managed)) {
    if (wanted.has(key)) continue;
    try {
      const existing = await google(state, `calendars/primary/events/${id}`);
      const endAt = existing.end?.dateTime || (existing.end?.date ? `${existing.end.date}T00:00:00+09:00` : null);
      // Historical appointments must survive cleanup even if the local task was removed.
      if (endAt && Date.parse(endAt) <= Date.now()) { delete state.calendar.managed[key]; continue; }
      if (existing.extendedProperties?.private?.afkWorkspace === workspaceKey) await google(state, `calendars/primary/events/${id}`, { method: 'DELETE' });
    } catch (e) { if (e.status !== 404 && e.status !== 410) throw e; }
    delete state.calendar.managed[key];
  }
  state.calendar.lastSyncedAt = new Date().toISOString(); state.calendar.syncError = null;
}

export async function safeSync(state, workspaceKey, { read = true, write = true } = {}) {
  if (!state.googleTokens || state.workspace.mode === 'demo') return;
  try {
    if (read) await importCalendar(state, workspaceKey);
    if (write) await exportCalendar(state, workspaceKey);
  } catch (error) { state.calendar ||= {}; state.calendar.syncError = error instanceof AppError ? error.message : '캘린더 연결이 지연되고 있어요. 다시 시도해주세요.'; }
}
