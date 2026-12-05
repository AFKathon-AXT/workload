import { randomUUID } from 'node:crypto';

const MINUTE = 60_000;
const DAY = 86_400_000;
const DEFAULT_ZONE = 'Asia/Seoul';
const HORIZON_DAYS = 7;

function failure(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function timestamp(value) {
  const result = Date.parse(value);
  if (!Number.isFinite(result)) throw failure('INVALID_DATE', '날짜와 시간을 확인해주세요.');
  return result;
}

function dateParts(value, timeZone = DEFAULT_ZONE) {
  return Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(value)).filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
}

function dateInZone(value, zone = DEFAULT_ZONE) {
  const parts = dateParts(value, zone);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function addDays(date, days) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
}

function localAt(date, time, zone = DEFAULT_ZONE) {
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23 || !Number.isInteger(minute) || minute < 0 || minute > 59) {
    throw failure('INVALID_TIME', '시간을 00:00 형식으로 입력해주세요.');
  }
  const intended = Date.UTC(year, month - 1, day, hour, minute);
  let result = intended;
  for (let round = 0; round < 3; round++) {
    const parts = dateParts(result, zone);
    const actual = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
    const difference = intended - actual;
    result += difference;
    if (difference === 0) break;
  }
  return result;
}

function iso(value) { return new Date(value).toISOString(); }
function block(start, end) { return { startAt: iso(start), endAt: iso(end) }; }
function minutes(intervals) { return Math.round(intervals.reduce((sum, item) => sum + item[1] - item[0], 0) / MINUTE); }
function blockMinutes(blocks) { return minutes(blocks.map(item => [timestamp(item.startAt), timestamp(item.endAt)])); }
function sameBlocks(left, right) {
  const canonical = blocks => blocks.map(item => `${timestamp(item.startAt)}:${timestamp(item.endAt)}`).sort().join('|');
  return canonical(left) === canonical(right);
}

function normalizedBlocks(blocks = []) {
  return blocks.map(item => [timestamp(item.startAt), timestamp(item.endAt)]).filter(item => item[1] > item[0]).sort((a, b) => a[0] - b[0]);
}

function freeIntervals(windows, occupied) {
  const blocked = occupied.slice().sort((a, b) => a[0] - b[0]);
  const result = [];
  for (const [start, end] of windows) {
    let cursor = start;
    for (const [from, to] of blocked) {
      if (to <= cursor) continue;
      if (from >= end) break;
      if (from > cursor) result.push([cursor, Math.min(from, end)]);
      cursor = Math.max(cursor, to);
      if (cursor >= end) break;
    }
    if (cursor < end) result.push([cursor, end]);
  }
  return result.filter(([start, end]) => end - start >= MINUTE);
}

function context(workspace, nowISO) {
  const zone = workspace.timeZone || DEFAULT_ZONE;
  const reference = timestamp(workspace.mode === 'demo' ? workspace.referenceAt : nowISO);
  const cutoff = Math.ceil(reference / MINUTE) * MINUTE;
  const anchor = dateInZone(reference, zone);
  const hours = workspace.workingHours || { start: '09:00', end: '18:00', days: [1, 2, 3, 4, 5, 6, 7] };
  const windows = [];
  for (let index = 0; index < HORIZON_DAYS; index++) {
    const date = addDays(anchor, index);
    const weekday = new Date(`${date}T12:00:00Z`).getUTCDay() || 7;
    if (!hours.days.includes(weekday)) continue;
    const from = Math.max(cutoff, localAt(date, hours.start, zone));
    const to = localAt(date, hours.end, zone);
    if (to > from) windows.push([from, to]);
  }
  const horizonEnd = localAt(addDays(anchor, HORIZON_DAYS), '00:00', zone);
  const occupied = (workspace.events || []).flatMap(event => normalizedBlocks([event]));
  return { zone, reference, cutoff, anchor, windows, horizonEnd, occupied };
}

function before(intervals, deadline) {
  return intervals.map(([from, to]) => [from, Math.min(to, deadline)]).filter(([from, to]) => to > from);
}

function allocations(item, windows, occupied) {
  const free = before(freeIntervals(windows, occupied), item.deadline);
  const needed = item.duration * MINUTE;
  if (minutes(free) < item.duration) return [];
  if (!item.splittable) {
    const choices = [];
    for (const [start, end] of free) {
      if (end - start < needed) continue;
      choices.push([[start, start + needed]]);
      if (end - start > needed) choices.push([[end - needed, end]]);
    }
    return choices;
  }
  const fill = reverse => {
    let remaining = needed;
    const result = [];
    for (const [start, end] of reverse ? free.slice().reverse() : free) {
      const duration = Math.min(remaining, end - start);
      result.push(reverse ? [end - duration, end] : [start, start + duration]);
      remaining -= duration;
      if (remaining <= 0) break;
    }
    return result.sort((a, b) => a[0] - b[0]);
  };
  const early = fill(false);
  const late = fill(true);
  return JSON.stringify(early) === JSON.stringify(late) ? [early] : [early, late];
}

function taskItem(task, ctx) {
  const duration = Number(task.remainingMinutes);
  if (!Number.isInteger(duration) || duration < 0 || duration > 10080) throw failure('INVALID_DURATION', '작업 시간을 분 단위로 확인해주세요.');
  return { id: task.id, duration, deadline: Math.min(timestamp(task.deadlineAt), ctx.horizonEnd), splittable: task.splittable !== false, task };
}

function validateDraft(draft, ctx) {
  if (!draft || typeof draft.title !== 'string' || !draft.title.trim()) throw failure('TITLE_REQUIRED', '작업 이름을 입력해주세요.');
  if (!Number.isInteger(draft.durationMinutes) || draft.durationMinutes < 1 || draft.durationMinutes > 10080) {
    throw failure('INVALID_DURATION', '예상 소요 시간을 1분에서 10,080분 사이로 입력해주세요.');
  }
  const deadline = timestamp(draft.deadlineAt);
  if (deadline <= ctx.cutoff) throw failure('DEADLINE_PASSED', '마감이 지났어요. 새 마감을 입력해주세요.');
  if (deadline > ctx.horizonEnd) throw failure('OUTSIDE_HORIZON', '앞으로 7일 안의 요청을 검토할 수 있어요. 마감을 조정해주세요.');
  return { id: '__request__', duration: draft.durationMinutes, deadline, splittable: draft.splittable !== false };
}

function trySchedule(workspace, ctx, requestItem = null) {
  const items = (workspace.tasks || []).map(task => taskItem(task, ctx)).filter(item => item.duration > 0);
  const fixed = ctx.occupied.slice();
  const result = new Map();
  const flexible = [];
  for (const item of items) {
    const future = normalizedBlocks(item.task.blocks).map(([start, end]) => [Math.max(start, ctx.cutoff), end]).filter(([start, end]) => end > start);
    if (item.task.movable === false && future.length) {
      if (minutes(future) !== item.duration || (!item.splittable && future.length !== 1) || future.some(([start], index) => index > 0 && start < future[index - 1][1])) {
        ctx.inconsistentFixedTask = true;
        return null;
      }
      if (future.some(([, end]) => end > item.deadline)) return null;
      if (future.some(([start, end]) => fixed.some(([a, b]) => start < b && end > a))) return null;
      fixed.push(...future);
      result.set(item.id, future);
    } else flexible.push(item);
  }

  // First preserve all existing positions. A request should not move work unnecessarily.
  const baseline = new Map(result);
  const occupiedBaseline = fixed.slice();
  let baselineValid = true;
  for (const item of flexible) {
    const blocks = normalizedBlocks(item.task.blocks).map(([start, end]) => [Math.max(start, ctx.cutoff), end]).filter(([start, end]) => end > start);
    const free = before(freeIntervals(ctx.windows, occupiedBaseline), item.deadline);
    const inside = blocks.every(([start, end]) => free.some(([a, b]) => start >= a && end <= b));
    if (!inside || minutes(blocks) !== item.duration || (!item.splittable && blocks.length !== 1)) { baselineValid = false; break; }
    occupiedBaseline.push(...blocks);
    baseline.set(item.id, blocks);
  }
  if (baselineValid) {
    if (!requestItem) return baseline;
    const choices = allocations(requestItem, ctx.windows, occupiedBaseline);
    if (choices.length) { baseline.set(requestItem.id, choices[0]); return baseline; }
  }

  // Deadline-first bounded search also tries late placements to preserve contiguous gaps.
  const queue = [...flexible, ...(requestItem ? [requestItem] : [])].sort((a, b) => a.deadline - b.deadline || (a.id === '__request__' ? -1 : b.id === '__request__' ? 1 : 0) || Number(a.splittable) - Number(b.splittable) || b.duration - a.duration);
  let remainingNodes = 12000;
  const visit = (index, occupied) => {
    if (index >= queue.length) return new Map(result);
    if (--remainingNodes <= 0) { ctx.searchLimitReached = true; return null; }
    const available = freeIntervals(ctx.windows, occupied);
    const deadlines = [...new Set(queue.slice(index).map(item => item.deadline))];
    for (const deadline of deadlines) {
      const required = queue.slice(index).filter(item => item.deadline <= deadline).reduce((sum, item) => sum + item.duration, 0);
      if (required > minutes(before(available, deadline))) return null;
    }
    const item = queue[index];
    for (const choice of allocations(item, ctx.windows, occupied)) {
      result.set(item.id, choice);
      const found = visit(index + 1, [...occupied, ...choice]);
      if (found) return found;
      result.delete(item.id);
    }
    return null;
  };
  return visit(0, fixed);
}

function changesFor(workspace, schedule, ctx) {
  return workspace.tasks.flatMap(task => {
    const future = schedule?.get(task.id);
    const existingFuture = normalizedBlocks(task.blocks).some(([, end]) => end > ctx.cutoff);
    if (!future || (task.movable === false && existingFuture)) return [];
    const past = normalizedBlocks(task.blocks).filter(([start]) => start < ctx.cutoff).map(([start, end]) => block(start, Math.min(end, ctx.cutoff)));
    const after = [...past, ...future.map(([start, end]) => block(start, end))];
    return sameBlocks(task.blocks || [], after) ? [] : [{ taskId: task.id, title: task.title, before: task.blocks || [], after }];
  });
}

function formattedDate(value, zone) {
  return new Intl.DateTimeFormat('ko-KR', { timeZone: zone, month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: false }).format(new Date(value));
}

function durationText(value) {
  const hours = Math.floor(value / 60);
  const rest = value % 60;
  return `${hours ? `${hours}시간` : ''}${hours && rest ? ' ' : ''}${rest ? `${rest}분` : ''}` || '0분';
}

function makePlan(kind, workspace, draft, ctx, schedule, deadline, duration, shortage) {
  const changes = schedule ? changesFor(workspace, schedule, ctx) : [];
  const permissionMoves = changes.some(change => workspace.tasks.find(task => task.id === change.taskId)?.requiresAgreement);
  const feasible = Boolean(schedule);
  const requiresAgreement = kind !== 'accept' || permissionMoves;
  const labels = { accept: '그대로 수락', negotiate: '마감 협의', reduce: '범위 축소' };
  let description;
  let replyDraft;
  if (kind === 'accept') {
    description = feasible ? (changes.length ? `기존 작업 ${changes.length}개의 시간 배치를 바꾸면 마감을 지킬 수 있어요.` : '기존 일정을 옮기지 않고 배치할 수 있어요.') : '기존 마감을 유지하면서 새 작업을 모두 배치하기 어려워요.';
    replyDraft = feasible ? `${draft.title} 요청을 확인했어요. ${formattedDate(deadline, ctx.zone)}까지 진행할 수 있어요.${permissionMoves ? ' 기존 작업 시간 조정에 대한 확인을 받은 뒤 최종 확정할게요.' : ''}` : '';
  } else if (kind === 'negotiate') {
    description = feasible ? `${formattedDate(deadline, ctx.zone)}까지로 마감을 협의할 수 있어요.` : '검토 기간 안에서 기존 약속을 지킬 수 있는 대안 마감을 찾지 못했어요.';
    replyDraft = feasible ? `${draft.title} 요청을 확인했어요. 기존에 약속한 작업이 있어 ${formattedDate(deadline, ctx.zone)}까지 진행할 수 있어요. 이 일정으로 조정할 수 있을까요?` : '';
  } else {
    description = feasible ? `마감 전 ${durationText(duration)} 분량으로 작업 범위를 협의할 수 있어요.` : '기존 마감 전에는 줄인 작업도 배치할 여유가 없어요.';
    replyDraft = feasible ? `${draft.title} 요청을 확인했어요. ${formattedDate(deadline, ctx.zone)}까지는 ${durationText(duration)} 정도를 확보할 수 있어요. 이 시간 안에서 우선 처리할 범위를 정할 수 있을까요?` : '';
  }
  return { id: randomUUID(), optionType: kind, label: labels[kind], description, feasible,
    proposedDeadlineAt: iso(deadline), durationMinutes: duration, shortageMinutes: shortage,
    requiresAgreement, blocks: (schedule?.get('__request__') || []).map(([start, end]) => block(start, end)), changes, replyDraft };
}

export function createEmptyWorkspace(nowISO = new Date().toISOString()) {
  timestamp(nowISO);
  return { id: randomUUID(), version: 1, mode: 'personal', timeZone: DEFAULT_ZONE, referenceAt: iso(timestamp(nowISO)), anchorDate: dateInZone(nowISO),
    workingHours: { start: '09:00', end: '18:00', days: [1, 2, 3, 4, 5] }, events: [], tasks: [], requests: [] };
}

export function createDemoWorkspace(nowISO = new Date().toISOString()) {
  const workspace = createEmptyWorkspace(nowISO);
  let anchor = addDays(dateInZone(nowISO), 1);
  while ([0, 6].includes(new Date(`${anchor}T12:00:00Z`).getUTCDay())) anchor = addDays(anchor, 1);
  const at = (day, time) => iso(localAt(addDays(anchor, day), time));
  const demoBlock = (day, start, end) => ({ startAt: at(day, start), endAt: at(day, end) });
  workspace.mode = 'demo';
  workspace.anchorDate = anchor;
  workspace.referenceAt = at(0, '09:00');
  workspace.workingHours.days = [1, 2, 3, 4, 5, 6, 7];
  workspace.events = [
    { id: 'demo-class', title: '전공 수업', ...demoBlock(0, '09:00', '10:00'), source: 'manual', appManaged: false },
    { id: 'demo-lunch', title: '점심시간', ...demoBlock(0, '12:00', '13:00'), source: 'manual', appManaged: false },
    { id: 'demo-meeting', title: '클라이언트 미팅', ...demoBlock(0, '14:00', '15:00'), source: 'manual', appManaged: false },
    { id: 'demo-class-2', title: '실습 수업', ...demoBlock(1, '13:00', '15:00'), source: 'manual', appManaged: false },
  ];
  workspace.tasks = [
    { id: 'demo-design', title: '클라이언트 시안 전달', category: 'freelance', deadlineAt: at(0, '12:00'), remainingMinutes: 120, movable: false, splittable: false, requiresAgreement: false, blocks: [demoBlock(0, '10:00', '12:00')] },
    { id: 'demo-study', title: '시험공부', category: 'study', deadlineAt: at(2, '18:00'), remainingMinutes: 120, movable: true, splittable: true, requiresAgreement: false, blocks: [demoBlock(0, '15:00', '17:00')] },
    { id: 'demo-assignment', title: '과제 최종 검토', category: 'study', deadlineAt: at(0, '18:00'), remainingMinutes: 60, movable: true, splittable: false, requiresAgreement: false, blocks: [demoBlock(0, '17:00', '18:00')] },
  ];
  return workspace;
}

export function parseRequestRules(message, nowISO = new Date().toISOString(), timeZone = DEFAULT_ZONE) {
  const text = String(message || '').trim().slice(0, 12000);
  const warnings = ['규칙 기반으로 추출했어요. 작업명과 마감, 시간을 확인해주세요.'];
  let deadlineAt = null;
  let durationMinutes = null;
  const today = dateInZone(nowISO, timeZone);
  let requestedDate = null;
  const explicitDate = text.match(/\b(20\d{2})[-./](\d{1,2})[-./](\d{1,2})\b/);
  if (explicitDate) {
    const date = `${explicitDate[1]}-${explicitDate[2].padStart(2, '0')}-${explicitDate[3].padStart(2, '0')}`;
    const valid = new Date(`${date}T00:00:00Z`);
    if (Number.isFinite(valid.getTime()) && valid.toISOString().slice(0, 10) === date) requestedDate = date;
  } else {
    const monthDate = text.match(/(\d{1,2})\s*월\s*(\d{1,2})\s*일/);
    if (monthDate) {
      const date = `${today.slice(0, 4)}-${monthDate[1].padStart(2, '0')}-${monthDate[2].padStart(2, '0')}`;
      const parsed = new Date(`${date}T00:00:00Z`);
      if (Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date) requestedDate = date;
    } else if (/모레/.test(text)) requestedDate = addDays(today, 2);
    else if (/내일/.test(text)) requestedDate = addDays(today, 1);
    else if (/오늘|금일/.test(text)) requestedDate = today;
    else {
      const weekday = text.match(/(다음\s*주\s*|이번\s*주\s*)?([월화수목금토일])요일/);
      if (weekday) {
        const target = '일월화수목금토'.indexOf(weekday[2]);
        const current = new Date(`${today}T12:00:00Z`).getUTCDay();
        let difference = (target - current + 7) % 7;
        if (weekday[1]?.includes('다음')) difference = (target || 7) - (current || 7) + 7;
        else if (weekday[1]?.includes('이번')) difference = (target || 7) - (current || 7);
        requestedDate = addDays(today, difference);
      }
    }
  }
  const colonTime = text.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
  const koreanTime = text.match(/(오전|오후)?\s*(\d{1,2})\s*시(?!간)(?:\s*(반|\d{1,2}\s*분))?/);
  let time = null;
  if (colonTime) time = `${colonTime[1].padStart(2, '0')}:${colonTime[2]}`;
  else if (koreanTime) {
    let hour = Number(koreanTime[2]);
    const minute = koreanTime[3] === '반' ? 30 : Number(koreanTime[3]?.replace(/\D/g, '') || 0);
    if (koreanTime[1] === '오후' && hour < 12) hour += 12;
    if (koreanTime[1] === '오전' && hour === 12) hour = 0;
    if (!koreanTime[1] && hour >= 1 && hour <= 12) warnings.push('오전인지 오후인지 확인하고 마감 시각을 입력해주세요.');
    else if (hour <= 23 && minute <= 59) time = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  }
  if (requestedDate && time) deadlineAt = iso(localAt(requestedDate, time, timeZone));
  else if (requestedDate) warnings.push('날짜는 있지만 마감 시각이 없어요. 직접 입력해주세요.');
  else if (time) warnings.push('시간은 있지만 마감 날짜가 없어요. 직접 입력해주세요.');

  // "2시" is a clock time, "2시간" is effort. Do not interpret a deadline as duration.
  const effort = text.match(/(?:약\s*)?(\d+(?:\.\d+)?)\s*시간(?:\s*(\d+)\s*분)?/);
  const minuteEffort = text.match(/(?:약\s*)?(\d+)\s*분\s*(?:정도|쯤|가량|소요|걸|작업|필요)/);
  if (effort) durationMinutes = Math.round(Number(effort[1]) * 60 + Number(effort[2] || 0));
  else if (minuteEffort) durationMinutes = Number(minuteEffort[1]);
  if (!(durationMinutes > 0 && durationMinutes <= 10080)) durationMinutes = null;
  let title = text.split(/\n/).find(Boolean) || '';
  title = title.replace(/^(안녕하세요[,.!]?\s*|안녕[,.!]?\s*)/, '').trim().slice(0, 90);
  if (!title) title = '';
  const missingFields = [...(!title ? ['title'] : []), ...(!deadlineAt ? ['deadlineAt'] : []), ...(!durationMinutes ? ['durationMinutes'] : [])];
  return { title, deadlineAt, durationMinutes, missingFields, source: 'rules', warnings };
}

export function previewPlans(workspace, draft, nowISO = new Date().toISOString()) {
  const ctx = context(workspace, nowISO);
  const request = { ...structuredClone(draft), id: draft.id || randomUUID(), title: draft.title?.trim() };
  const item = validateDraft(request, ctx);
  const warnings = [];
  const baseline = trySchedule(workspace, ctx);
  if (!baseline) warnings.push('기존 작업도 현재 작업 가능 시간 안에 모두 배치하기 어려워요. 기존 일정과 소요 시간을 먼저 확인해주세요.');
  const acceptSchedule = baseline ? trySchedule(workspace, ctx, item) : null;
  const beforeDeadline = minutes(before(freeIntervals(ctx.windows, ctx.occupied), item.deadline));
  let lower = acceptSchedule ? item.duration : 0;
  let upper = Math.max(lower, beforeDeadline);
  if (baseline) {
    while (lower < upper) {
      const amount = Math.ceil((lower + upper) / 2);
      if (trySchedule(workspace, ctx, { ...item, duration: amount })) lower = amount;
      else upper = amount - 1;
    }
  }
  const availableMinutes = baseline ? lower : 0;
  const shortage = Math.max(0, item.duration - availableMinutes);
  const accept = makePlan('accept', workspace, request, ctx, acceptSchedule, item.deadline, item.duration, shortage);
  let laterDeadline = item.deadline;
  let laterSchedule = null;
  for (let day = 0; baseline && day < HORIZON_DAYS; day++) {
    const date = addDays(dateInZone(item.deadline, ctx.zone), day);
    const candidate = localAt(date, workspace.workingHours.end, ctx.zone);
    if (candidate <= item.deadline || candidate > ctx.horizonEnd) continue;
    const scheduled = trySchedule(workspace, ctx, { ...item, deadline: candidate });
    if (scheduled) { laterSchedule = scheduled; laterDeadline = candidate; break; }
  }
  const negotiate = makePlan('negotiate', workspace, request, ctx, laterSchedule, laterDeadline, item.duration, shortage);
  const reducedDuration = Math.min(availableMinutes, Math.max(0, item.duration - Math.min(30, Math.max(1, Math.floor(item.duration / 2)))));
  const reducedSchedule = baseline && reducedDuration > 0 ? trySchedule(workspace, ctx, { ...item, duration: reducedDuration }) : null;
  const reduce = makePlan('reduce', workspace, request, ctx, reducedSchedule, item.deadline, reducedDuration, shortage);
  if (ctx.inconsistentFixedTask) warnings.push('고정 작업의 남은 시간과 예약 구간이 맞지 않아요. 작업 시간과 나눠 배치 설정을 확인해주세요.');
  if (ctx.searchLimitReached) warnings.push('가능한 배치를 모두 확인하지 못했어요. 다른 배치가 있을 수 있으니 작업을 나눠 배치하거나 조건을 조정해 다시 검토해주세요.');
  return { id: randomUUID(), scheduleVersion: workspace.version, request,
    plans: [accept, negotiate, reduce],
    summary: { availableMinutes, existingMinutes: workspace.tasks.reduce((sum, task) => sum + task.remainingMinutes, 0), requestedMinutes: item.duration, shortageMinutes: shortage }, warnings };
}

export function planTouchesElapsedTime(plan, now = Date.now()) {
  if (plan.blocks.some(item => timestamp(item.startAt) < now)) return true;
  const elapsed = blocks => {
    const ranges = [];
    for (const [start, end] of normalizedBlocks(blocks)) {
      if (start >= now) break;
      const last = ranges.at(-1);
      if (last && last[1] >= start) last[1] = Math.min(Math.max(last[1], end), now);
      else ranges.push([start, Math.min(end, now)]);
    }
    return JSON.stringify(ranges);
  };
  return plan.changes.some(change => elapsed(change.before) !== elapsed(change.after));
}

export function applyPlan(workspace, preview, planId, { agreementConfirmed = false } = {}) {
  if (workspace.version !== preview.scheduleVersion) throw failure('SCHEDULE_CHANGED', '일정이 바뀌었어요. 다시 검토해주세요.');
  const plan = preview.plans.find(item => item.id === planId);
  if (!plan || !plan.feasible) throw failure('PLAN_NOT_FEASIBLE', '이 안으로는 일정을 확정할 수 없어요. 다른 안을 선택해주세요.');
  const result = structuredClone(workspace);
  const createdAt = new Date().toISOString();
  const awaiting = plan.requiresAgreement && !agreementConfirmed;
  const request = {
    id: preview.request.id,
    title: preview.request.title,
    deadlineAt: plan.proposedDeadlineAt,
    durationMinutes: plan.durationMinutes,
    status: awaiting ? 'waiting' : 'accepted',
    selectedOption: plan.optionType,
    replyDraft: plan.replyDraft,
    planId: plan.id,
    createdAt,
    updatedAt: createdAt,
  };
  if (awaiting) {
    request.pendingPlan = {
      request: { id: request.id, title: request.title, deadlineAt: request.deadlineAt, durationMinutes: request.durationMinutes, splittable: preview.request.splittable !== false },
      optionType: plan.optionType,
      proposedDeadlineAt: plan.proposedDeadlineAt,
      durationMinutes: plan.durationMinutes,
    };
  } else {
    for (const change of plan.changes) {
      const task = result.tasks.find(item => item.id === change.taskId);
      if (!task || (task.movable === false && (task.blocks || []).length)) throw failure('PROTECTED_TASK', '고정된 작업은 이동할 수 없어요. 다시 검토해주세요.');
      task.blocks = structuredClone(change.after);
    }
    result.tasks.push({ id: `request-${request.id}`, title: request.title, category: 'freelance', deadlineAt: request.deadlineAt,
      remainingMinutes: request.durationMinutes, movable: true, splittable: preview.request.splittable !== false, requiresAgreement: true, blocks: structuredClone(plan.blocks) });
  }
  const oldIndex = result.requests.findIndex(item => item.id === request.id);
  if (oldIndex >= 0) {
    const previous = result.requests[oldIndex];
    request.createdAt = previous.createdAt;
    if (agreementConfirmed && previous.status === 'waiting') {
      request.selectedOption = previous.selectedOption;
      request.replyDraft = previous.replyDraft;
    }
    result.requests[oldIndex] = request;
  } else result.requests.push(request);
  result.version += 1;
  return result;
}
