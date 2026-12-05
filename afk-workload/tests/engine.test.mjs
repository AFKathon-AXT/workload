import test from 'node:test';
import assert from 'node:assert/strict';
import { createDemoWorkspace, createEmptyWorkspace, parseRequestRules, previewPlans, applyPlan } from '../src/domain/engine.mjs';

const NOW = '2026-12-07T00:00:00.000Z'; // Monday 09:00 Seoul
const at = (day, time) => `2026-12-${String(7 + day).padStart(2, '0')}T${time}:00+09:00`;
const empty = () => {
  const w = createEmptyWorkspace(NOW);
  w.workingHours.days = [1, 2, 3, 4, 5, 6, 7];
  return w;
};
const draft = (overrides = {}) => ({ id: 'incoming', title: '새 요청', message: '', deadlineAt: at(0, '18:00'), durationMinutes: 120, splittable: false, ...overrides });
const event = (id, start, end) => ({ id, title: id, startAt: start, endAt: end, source: 'manual', appManaged: false });
const task = (id, minutes, due, options = {}) => ({ id, title: id, category: 'study', deadlineAt: due, remainingMinutes: minutes, movable: true, splittable: true, requiresAgreement: false, blocks: [], ...options });
function noOverlap(workspace, plan) {
  const replaced = new Map(plan.changes.map(change => [change.taskId, change.after]));
  const intervals = [...workspace.events, ...workspace.tasks.flatMap(t => replaced.get(t.id) || t.blocks), ...plan.blocks]
    .map(b => [Date.parse(b.startAt), Date.parse(b.endAt)]).sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < intervals.length; i++) assert.ok(intervals[i][0] >= intervals[i - 1][1], 'must never double book');
}

test('dynamic demo produces a feasible 2-hour plan with actual study/task movement', () => {
  const w = createDemoWorkspace(NOW);
  const d = { ...draft(), deadlineAt: `${w.anchorDate}T18:00:00+09:00` };
  const preview = previewPlans(w, d, NOW);
  const plan = preview.plans[0];
  assert.equal(plan.feasible, true);
  assert.ok(plan.changes.length > 0);
  noOverlap(w, plan);
  assert.deepEqual(w.tasks.find(t => t.id === 'demo-design').blocks, [{startAt:`${w.anchorDate}T01:00:00.000Z`,endAt:`${w.anchorDate}T03:00:00.000Z`}]);
});

test('accept saves actual task and original workspace stays immutable', () => {
  const w = empty();
  const preview = previewPlans(w, draft(), NOW);
  const next = applyPlan(w, preview, preview.plans[0].id);
  assert.equal(next.tasks.length, 1);
  assert.equal(next.requests[0].status, 'accepted');
  assert.equal(next.version, w.version + 1);
  assert.equal(w.tasks.length, 0);
});

test('waiting proposals preserve every old task and event and omit raw message', () => {
  const w = empty();
  const preview = previewPlans(w, draft({message:'민감한 원문'}), NOW);
  const next = applyPlan(w, preview, preview.plans[1].id);
  assert.equal(next.requests[0].status, 'waiting');
  assert.deepEqual(next.events, w.events);
  assert.deepEqual(next.tasks, w.tasks);
  assert.equal(JSON.stringify(next).includes('민감한 원문'), false);
});

test('stale previews cannot overwrite a newly changed workspace', () => {
  const w = empty();
  const preview = previewPlans(w, draft(), NOW);
  assert.throws(() => applyPlan({...w,version:2},preview,preview.plans[0].id), {code:'SCHEDULE_CHANGED'});
});

test('capacity is before deadline, not total free time in the week', () => {
  const w = empty();
  w.events.push(event('busy', at(0,'09:00'), at(0,'17:00')));
  const preview = previewPlans(w, draft(), NOW);
  assert.equal(preview.plans[0].feasible, false);
  assert.equal(preview.summary.availableMinutes, 60);
  assert.equal(preview.summary.shortageMinutes, 60);
  assert.equal(preview.plans[1].feasible, true);
  assert.ok(Date.parse(preview.plans[1].proposedDeadlineAt) > Date.parse(draft().deadlineAt));
});

test('two fragmented hours cannot fit an unsplittable two-hour request', () => {
  const w = empty();
  w.workingHours.end = '12:00';
  w.events.push(event('gap', at(0,'10:00'), at(0,'11:00')));
  const preview = previewPlans(w, draft({deadlineAt:at(0,'12:00')}), NOW);
  assert.equal(preview.plans[0].feasible, false);
  assert.equal(preview.summary.availableMinutes, 60);
  const splittable = previewPlans(w, draft({deadlineAt:at(0,'12:00'),splittable:true}), NOW);
  assert.equal(splittable.plans[0].feasible, true);
  assert.equal(splittable.plans[0].blocks.length, 2);
});

test('old task deadlines remain hard and old tasks are not silently dropped', () => {
  const w = empty();
  w.tasks = [task('urgent',120,at(0,'11:00'))];
  const preview = previewPlans(w, draft({deadlineAt:at(0,'11:00'),durationMinutes:60}), NOW);
  assert.equal(preview.plans[0].feasible, false);
  assert.equal(preview.plans[1].feasible, true);
  const plan = preview.plans[1];
  const urgent = plan.changes.find(c => c.taskId === 'urgent');
  assert.ok(urgent.after.every(b => Date.parse(b.endAt) <= Date.parse(w.tasks[0].deadlineAt)));
  noOverlap(w, plan);
});

test('nonmovable blocks are protected', () => {
  const w = empty();
  w.tasks = [task('fixed',180,at(0,'12:00'),{movable:false,splittable:false,blocks:[{startAt:at(0,'09:00'),endAt:at(0,'12:00')}]})];
  const preview = previewPlans(w,draft({deadlineAt:at(0,'12:00'),durationMinutes:30}),NOW);
  assert.equal(preview.plans[0].feasible,false);
  assert.ok(preview.plans.every(p => p.changes.every(c => c.taskId !== 'fixed')));
});

test('fixed task duration must match its protected future blocks exactly', () => {
  const w = empty();
  w.tasks = [task('inconsistent',60,at(0,'18:00'),{movable:false,blocks:[{startAt:at(0,'09:00'),endAt:at(0,'11:00')}]})];
  const preview=previewPlans(w,draft(),NOW);
  assert.ok(preview.plans.every(plan=>!plan.feasible));
  assert.ok(preview.warnings.some(message=>message.includes('예약 구간')));
});

test('contradictory working-hour bounds cannot yield a feasible plan', () => {
  const w=empty();
  w.workingHours={start:'18:00',end:'09:00',days:[1,2,3,4,5,6,7]};
  const preview=previewPlans(w,draft(),NOW);
  assert.equal(preview.summary.availableMinutes,0);
  assert.ok(preview.plans.every(plan=>!plan.feasible));
});

test('ISO weekday 7 enables Sunday-only availability', () => {
  const w=empty();
  w.workingHours.days=[7];
  const preview=previewPlans(w,draft({deadlineAt:at(6,'18:00')}),NOW);
  assert.equal(preview.plans[0].feasible,true);
  assert.equal(preview.summary.availableMinutes,540);
  assert.ok(preview.plans[0].blocks.every(b=>new Date(b.startAt).getUTCDate()===13));
});

test('bounded packing search reports uncertainty when it cannot examine every arrangement', () => {
  const w=empty();
  w.workingHours.end='14:00';
  for(let index=0;index<8;index++)w.tasks.push(task(`packing-${index}`,180,at(6,'14:00'),{splittable:false}));
  const preview=previewPlans(w,draft({durationMinutes:15}),NOW);
  assert.ok(preview.plans.every(plan=>!plan.feasible));
  assert.ok(preview.warnings.some(message=>message.includes('모두 확인하지 못했어요')));
});

test('moving a previously promised task requires agreement before applying', () => {
  const w = createDemoWorkspace(NOW);
  w.tasks.find(t => t.id === 'demo-study').requiresAgreement = true;
  const preview = previewPlans(w,draft({deadlineAt:`${w.anchorDate}T18:00:00+09:00`}),NOW);
  const plan = preview.plans[0];
  assert.equal(plan.requiresAgreement,true);
  const next = applyPlan(w,preview,plan.id);
  assert.equal(next.requests[0].status,'waiting');
  assert.deepEqual(next.tasks,w.tasks);
});

test('personal scheduling never puts work before now', () => {
  const w = empty();
  const later = at(0,'16:30');
  const preview = previewPlans(w,draft({durationMinutes:60}),later);
  assert.equal(preview.plans[0].feasible,true);
  assert.ok(preview.plans[0].blocks.every(b => Date.parse(b.startAt)>=Date.parse(later)));
});

test('parser never invents an unspecified deadline or effort', () => {
  const parsed = parseRequestRules('랜딩 페이지 문구를 수정해주세요.',NOW);
  assert.equal(parsed.source,'rules');
  assert.equal(parsed.deadlineAt,null);
  assert.equal(parsed.durationMinutes,null);
  assert.ok(parsed.missingFields.includes('deadlineAt'));
});

test('parser distinguishes relative Korean deadline and work duration', () => {
  const parsed = parseRequestRules('내일 오후 6시까지 문구 수정 부탁해요. 약 2시간 30분 정도 걸려요.',NOW);
  assert.equal(Date.parse(parsed.deadlineAt),Date.parse(at(1,'18:00')));
  assert.equal(parsed.durationMinutes,150);
  const onlyDate = parseRequestRules('내일까지 부탁해요',NOW);
  assert.equal(onlyDate.deadlineAt,null);
});

test('parser rejects impossible explicit dates and does not convert clock minutes to effort', () => {
  const parsed = parseRequestRules('2026-02-30 오후 6시 30분까지 부탁해요.',NOW);
  assert.equal(parsed.deadlineAt,null);
  assert.equal(parsed.durationMinutes,null);
});

test('duration text cannot silently become a deadline and ambiguous clock times require confirmation', () => {
  const durationOnly = parseRequestRules('내일 문구 수정을 해주세요. 2시간 정도 걸려요.', NOW);
  assert.equal(durationOnly.durationMinutes, 120);
  assert.equal(durationOnly.deadlineAt, null);
  const ambiguous = parseRequestRules('내일 6시까지 부탁해요.', NOW);
  assert.equal(ambiguous.deadlineAt, null);
  const clock24 = parseRequestRules('내일 18시까지 부탁해요.', NOW);
  assert.equal(Date.parse(clock24.deadlineAt),Date.parse(at(1,'18:00')));
});

test('explicit next-week Sunday resolves to end of next week, not this week', () => {
  const parsed = parseRequestRules('다음 주 일요일 오후 6시까지 부탁해요.', NOW);
  assert.equal(parsed.deadlineAt, '2026-12-20T09:00:00.000Z');
});

test('a nonmovable task without a chosen block is scheduled and gets a protected block on apply', () => {
  const w=empty();
  w.tasks=[task('unscheduled',60,at(0,'18:00'),{movable:false})];
  const preview=previewPlans(w,draft(),NOW);
  assert.equal(preview.plans[0].feasible,true);
  assert.equal(preview.plans[0].changes.find(c=>c.taskId==='unscheduled').after.length,1);
  const next=applyPlan(w,preview,preview.plans[0].id);
  assert.equal(next.tasks.find(t=>t.id==='unscheduled').blocks.length,1);
});

test('expired and outside-horizon deadlines are rejected with actionable errors', () => {
  const w = empty();
  assert.throws(()=>previewPlans(w,draft({deadlineAt:at(0,'08:00')}),NOW),{code:'DEADLINE_PASSED'});
  assert.throws(()=>previewPlans(w,draft({deadlineAt:'2027-01-01T18:00:00+09:00'}),NOW),{code:'OUTSIDE_HORIZON'});
});

test('infeasible options cannot be confirmed', () => {
  const w = empty();
  w.events.push(event('all-day',at(0,'09:00'),at(0,'18:00')));
  const preview=previewPlans(w,draft(),NOW);
  assert.throws(()=>applyPlan(w,preview,preview.plans[0].id),{code:'PLAN_NOT_FEASIBLE'});
});

test('overdue existing work produces honest warning and no feasible new promise', () => {
  const w=empty();
  w.tasks=[task('overdue',60,at(0,'08:00'))];
  const preview=previewPlans(w,draft(),NOW);
  assert.ok(preview.warnings.length>0);
  assert.ok(preview.plans.every(plan=>!plan.feasible));
});

test('varied task mixes preserve every duration, deadline, and nonoverlap in feasible plans', () => {
  const minute = 60_000;
  const base = Date.parse(NOW);
  for (let seed = 1; seed <= 60; seed++) {
    let state = seed;
    const random = () => ((state = (state * 16807) % 2147483647) / 2147483647);
    const w = empty();
    for (let index = 0, count = Math.floor(random() * 9); index < count; index++) {
      const deadline = new Date(base + Math.floor(random() * 6) * 86400000 + 9 * 60 * minute).toISOString();
      w.tasks.push(task(`mixed-${index}`, 15 + Math.floor(random() * 12) * 15, deadline, {splittable:random() > 0.4}));
    }
    const deadline = new Date(base + Math.floor(random() * 6) * 86400000 + 9 * 60 * minute).toISOString();
    const preview = previewPlans(w, draft({deadlineAt:deadline,durationMinutes:15 + Math.floor(random() * 15) * 15,splittable:random() > 0.5}), NOW);
    for (const plan of preview.plans.filter(p => p.feasible)) {
      assert.equal(plan.blocks.reduce((sum,b)=>sum+(Date.parse(b.endAt)-Date.parse(b.startAt))/minute,0),plan.durationMinutes);
      assert.ok(plan.blocks.every(b=>Date.parse(b.endAt)<=Date.parse(plan.proposedDeadlineAt)));
      for (const old of w.tasks) {
        const change=plan.changes.find(c=>c.taskId===old.id);
        assert.ok(change, `old task must not disappear: case ${seed}`);
        assert.equal(change.after.reduce((sum,b)=>sum+(Date.parse(b.endAt)-Date.parse(b.startAt))/minute,0),old.remainingMinutes);
        assert.ok(change.after.every(b=>Date.parse(b.endAt)<=Date.parse(old.deadlineAt)));
      }
      noOverlap(w,plan);
    }
  }
});
