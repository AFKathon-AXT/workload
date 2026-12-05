const $ = (selector, root = document) => root.querySelector(selector);
const app = $('#app');
const dialogRoot = $('#dialog-root');
const emptyDraft = () => ({ message: '', title: '', deadlineLocal: '', durationMinutes: '', splittable: true });
const state = {
  workspace: null, capabilities: {}, calendar: {}, loading: true, busy: '', error: '', notice: '',
  step: 'request', preview: null, selectedPlanId: null, result: null, extracted: null, replyRecovery: null,
  draft: emptyDraft(), autoFilled: {},
  confirmKeys: new Map(), copyStatus: '', dialog: null, dialogError: '', sequence: 0,
};
const paths = {
  check: '<path d="m5 12 4 4L19 6"/>', calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 11h18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>', close: '<path d="m6 6 12 12M18 6 6 18"/>',
  settings: '<path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="3" fill="white"/><circle cx="15" cy="17" r="3" fill="white"/>',
  book: '<path d="M4 3h7a3 3 0 0 1 3 3v15a4 4 0 0 0-4-2H4zM14 6a3 3 0 0 1 3-3h3v16h-2a4 4 0 0 0-4 2"/>',
  briefcase: '<rect x="3" y="7" width="18" height="14" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 12a21 21 0 0 0 18 0M12 11v3"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  pencil: '<path d="m16 3 5 5L8 21H3v-5zM14 5l5 5"/>',
  trash: '<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7"/>',
  back: '<path d="m14 5-7 7 7 7"/>',
  copy: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 8V3H3v13h5"/>',
  link: '<path d="m10 13 4-4M8 15l-2 2a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0M14 9l2-2a4 4 0 0 1 6 6l-4 4a4 4 0 0 1-6 0" transform="translate(1 -1) scale(.95)"/>',
  refresh: '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M6 7a7 7 0 0 1 12-1l2 3M4 15l2 3a7 7 0 0 0 12-1"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/>',
};
const icon = (name, cls = '') => `<svg class="icon ${cls}" viewBox="0 0 24 24" aria-hidden="true">${paths[name] || paths.clock}</svg>`;
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const disabled = () => state.busy ? ' disabled' : '';
const loadingLabel = (name, text) => state.busy === name ? `<span class="loading-inline"><span class="spinner" aria-hidden="true"></span>${esc(text)}</span>` : esc(text);
const categoryName = {study:'공부·과제',freelance:'프리랜서',personal:'개인 작업'};
const statusName = {waiting:'응답 대기',accepted:'수락',declined:'거절'};
const minutes = (value) => {
  const n = Math.max(0, Math.round(Number(value) || 0));
  if (!n) return '0분';
  return [Math.floor(n / 60) ? `${Math.floor(n / 60)}시간` : '', n % 60 ? `${n % 60}분` : ''].filter(Boolean).join(' ');
};
const dateParts = (value, options = {}) => {
  if (!value || Number.isNaN(Date.parse(value))) return '';
  return new Intl.DateTimeFormat('ko-KR', {timeZone:state.workspace?.timeZone || 'Asia/Seoul', ...options}).format(new Date(value));
};
const dayKey = (value) => {
  if (!value || Number.isNaN(Date.parse(value))) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(value));
  return `${parts.find(p=>p.type==='year').value}-${parts.find(p=>p.type==='month').value}-${parts.find(p=>p.type==='day').value}`;
};
const toLocal = (value) => value && !Number.isNaN(Date.parse(value)) ? `${dayKey(value)}T${new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Seoul',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(value))}` : '';
const toISO = (value) => {
  if (!value) return '';
  const date = new Date(`${value}${value.length===16?':00':''}+09:00`);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
};
const dateLabel = (value) => dateParts(value,{month:'numeric',day:'numeric',weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const timeLabel = (value) => dateParts(value,{hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const addDays = (key, n) => {const date=new Date(`${key}T12:00:00+09:00`);date.setUTCDate(date.getUTCDate()+n);return dayKey(date.toISOString());};
const weekKeys = () => Array.from({length:7},(_,i)=>addDays(state.workspace.anchorDate,i));
const blockLabel = (blocks) => (blocks || []).map(b=>`${dateParts(b.startAt,{month:'numeric',day:'numeric'})} ${timeLabel(b.startAt)}–${timeLabel(b.endAt)}`).join(', ') || '배치 전';
const selectedPlan = () => state.preview?.plans.find(p=>p.id===state.selectedPlanId);
const keyFor = (name) => {if(!state.confirmKeys.has(name))state.confirmKeys.set(name,crypto.randomUUID());return state.confirmKeys.get(name);};

async function api(path, {method='GET', body, signal} = {}) {
  const controller = new AbortController();
  const timer = setTimeout(()=>controller.abort(),30000);
  const cancel = () => controller.abort();
  signal?.addEventListener('abort',cancel,{once:true});
  try {
    const response = await fetch(path,{method,credentials:'same-origin',headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined,signal:controller.signal});
    const result = await response.json().catch(()=>null);
    if(!response.ok || result?.error) {
      const error = new Error(result?.error?.message || '요청을 처리하지 못했어요. 다시 시도해주세요.');
      error.code=result?.error?.code;throw error;
    }
    if(!result || !('data' in result))throw new Error('응답을 확인하지 못했어요. 다시 시도해주세요.');
    return result.data;
  } catch(error) {
    if(error.name==='AbortError')throw new Error('응답이 늦어지고 있어요. 입력은 유지했으니 다시 시도해주세요.');
    if(error instanceof TypeError)throw new Error('서버에 연결하지 못했어요. 연결 상태를 확인하고 다시 시도해주세요.');
    throw error;
  } finally {clearTimeout(timer);signal?.removeEventListener('abort',cancel);}
}
function updateWorkspace(data) {
  if(data?.workspace)state.workspace=data.workspace;
  if(data?.capabilities)state.capabilities=data.capabilities;
  if(data?.calendar)state.calendar=data.calendar;
  if(data?.notice)state.notice=data.notice;
}
async function run(name, task) {
  if(state.busy)return;
  state.error='';state.notice='';state.busy=name;render();
  try {await task();}
  catch(error){state.error=error.message || '처리하지 못했어요. 다시 시도해주세요.';}
  finally{state.busy='';render();}
}
function focusStep() {
  $('[data-step-heading]')?.focus();
}
function updatePreviewButton() {
  const form = $('#request-form');
  if (form) {
    form.querySelector('button[type=submit]').disabled =
      Boolean(state.busy) || !form.checkValidity() || !state.draft.title.trim();
  }
}
function setDraftFromForm(form, changedField) {
  if (!form) return;
  const fields = form.elements;
  if (state.draft.message !== fields.message.value) {
    for (const field of Object.keys(state.autoFilled)) fields[field].value = '';
    state.autoFilled = {};
    state.extracted = null;
    $('.extraction-note', form)?.remove();
  }
  delete state.autoFilled[changedField];
  state.draft = {
    message: fields.message.value,
    title: fields.title.value,
    deadlineLocal: fields.deadlineLocal.value,
    durationMinutes: fields.durationMinutes.value,
    splittable: fields.splittable.checked,
  };
  updatePreviewButton();
}
function feedback() {
  const content=state.error||state.notice;if(!content)return '';
  return `<div class="feedback ${state.error?'error':'success'}" tabindex="-1" role="${state.error?'alert':'status'}"><span>${esc(content)}</span><button class="icon-button" data-action="dismiss" aria-label="안내 닫기">${icon('close')}</button></div>`;
}
function render() {
  if(state.loading){app.innerHTML='<div class="initial-loading" role="status">일정을 불러오고 있어요.</div>';return;}
  if(!state.workspace){app.innerHTML=`<main class="page"><h1>일정을 불러오지 못했어요</h1><p class="description muted load-error-description">${esc(state.error||'서버 실행 상태를 확인하고 다시 시도해주세요.')}</p><button class="button primary" data-action="retry-load">다시 불러오기</button></main>`;return;}
  const workspace=state.workspace;
  const active = document.activeElement;
  const field = active.closest('#request-form') ? active.name : '';
  const selection = field && typeof active.selectionStart === 'number'
    ? [active.selectionStart, active.selectionEnd] : null;
  app.innerHTML=`<div class="header-border"><header class="app-header"><div class="header-left"><a class="brand" href="/" aria-label="받을까 홈">받을까</a></div><div class="header-actions"><a class="button quiet" href="#workspace">일정 보기</a><button class="button quiet" data-action="open-settings"${disabled()}>${icon('settings')}<span class="button-label">작업 시간</span></button><button class="button secondary" data-action="open-event"${disabled()}>${icon('calendar')}<span class="button-label">고정 일정 추가</span></button></div></header></div>
  <main class="page" id="main"><div class="page-title-row"><div><h1>새 일을 받기 전에 확인해요</h1><p class="description">기존 일정에 새 요청을 배치하고 가능한 조건을 확인해요.</p></div></div>
  ${workspace.mode==='demo'?`<div class="demo-banner"><div><strong>예시 일정</strong> <span class="demo-time">기준 시각 ${esc(dateLabel(workspace.referenceAt))}</span></div><button class="button quiet compact" data-action="reset"${disabled()}>내 일정으로 돌아가기</button></div>`:''}
  ${feedback()}<div class="main-grid"><section class="request-panel" aria-label="새 요청 검토">${state.step==='preview'?renderPreview():state.step==='result'?renderResult():renderRequest()}</section><section class="workspace-panel" id="workspace" tabindex="-1" aria-label="기존 일정과 할 일">${renderWorkspace()}</section></div>
  <footer class="workspace-footer"><span>한국 시간 기준 · ${esc(workspace.workingHours?.start||'09:00')}–${esc(workspace.workingHours?.end||'18:00')}에 작업을 배치해요.</span><span>${state.capabilities.storage==='supabase'?'서버에 저장해요':'이 기기의 서버에 저장해요'}</span></footer></main>`;
  updatePreviewButton();
  if (field) {
    const current = $('#request-form')?.elements[field];
    current?.focus({preventScroll:true});
    if (selection) current?.setSelectionRange(...selection);
  }
}
function renderRequest() {
  const d=state.draft;
  return `<div class="request-heading"><h2 data-step-heading tabindex="-1">새 요청</h2>${state.workspace.mode==='personal'?`<button class="button secondary compact demo-entry" data-action="demo"${disabled()}>${loadingLabel('demo','예시 일정으로 체험하기')}</button>`:''}</div><form id="request-form">
  <div class="message-field"><div class="field"><label for="request-message">받은 메시지</label><textarea id="request-message" name="message" placeholder="받은 메시지를 붙여넣으세요. 예: 내일 오후 6시까지 소개 문구를 수정해주세요." maxlength="6000">${esc(d.message)}</textarea></div></div>
  <div class="extract-row"><span class="small muted">${state.capabilities.ai?'메시지에서 작업과 마감을 읽어와요.':'AI 연결 전 · 직접 입력해도 검토할 수 있어요.'}</span><button class="button quiet compact" type="button" data-action="extract"${disabled()}>${loadingLabel('extract','정보 가져오기')}</button></div>
  ${state.extracted?`<p class="extraction-note" role="status" tabindex="-1">${state.extracted.source==='ai'?'AI가 읽은 내용이에요.':'날짜·시간 표현을 기준으로 읽었어요.'}${state.capabilities.ai && state.extracted.source==='rules'?' AI 분석을 완료하지 못했어요.':''}${!d.deadlineLocal||!d.durationMinutes?' 비어 있는 마감이나 시간을 입력해주세요.':' 마감과 시간을 확인해주세요.'}</p>`:''}
  <div class="field"><label for="request-title">작업 이름</label><input id="request-title" name="title" placeholder="예: 랜딩 페이지 문구 수정" value="${esc(d.title)}" required maxlength="120" autocomplete="off"></div>
  <div class="field-row deadline-row"><div class="field"><label for="request-deadline">요청받은 마감</label><input id="request-deadline" name="deadlineLocal" type="datetime-local" placeholder="YYYY-MM-DD HH:mm" value="${esc(d.deadlineLocal)}" required><span class="field-hint">한국 시간 기준</span></div><div class="field"><label for="request-duration">필요한 시간</label><input id="request-duration" name="durationMinutes" type="number" min="1" max="10080" step="1" placeholder="분" value="${esc(d.durationMinutes||'')}" required><span class="field-hint">분 단위</span></div></div>
  <label class="checkbox-row"><input name="splittable" type="checkbox" ${d.splittable?'checked':''}><span>작업 시간을 나누어 진행할 수 있어요</span></label>
  <div class="bottom-cta"><button class="button primary full" type="submit"${disabled()}>${loadingLabel('preview','수락 영향 확인하기')}</button></div></form>`;
}
function renderPreview() {
  const p=state.preview;if(!p)return renderRequest();const plan=selectedPlan();const anyFeasible=p.plans.some(o=>o.feasible);
  const accept=p.plans.find(o=>o.optionType==='accept');
  return `<button class="step-back" data-action="back-request"${disabled()}>${icon('back','small-icon')}요청 수정하기</button><h2 class="request-heading" data-step-heading tabindex="-1">수락 영향</h2><div class="request-summary"><h3>${esc(p.request.title)}</h3><p class="small">${esc(dateLabel(p.request.deadlineAt))}까지 · ${minutes(p.request.durationMinutes)}</p></div>
  <div class="impact-summary"><p class="verdict ${accept&&!accept.feasible?'warning':''}">${accept?.feasible?'기존 마감을 지키며 배치할 수 있어요':anyFeasible?'조건을 조율하면 진행할 수 있어요':'현재 조건으로는 배치하기 어려워요'}</p><p class="small muted">${accept?.feasible?'옮겨지는 작업과 답장을 확인하고 결정해주세요.':'가능한 대안을 선택하거나 요청 조건을 수정해주세요.'}</p><div class="impact-numbers"><div><span>새 요청에 필요한 시간</span><strong>${minutes(p.summary.requestedMinutes)}</strong></div><div><span>마감 전 배치 가능한 시간</span><strong>${minutes(p.summary.availableMinutes)}</strong></div>${p.summary.shortageMinutes>0?`<div><span>부족한 시간</span><strong>${minutes(p.summary.shortageMinutes)}</strong></div>`:''}</div></div>
  <h3 class="section-subtitle">어떤 조건으로 답할까요?</h3><div class="option-list" role="group" aria-label="요청 처리 선택지">${p.plans.map(option=>`<button type="button" class="option ${option.id===plan?.id?'selected':''} ${option.feasible?'':'unavailable'}" data-action="select-plan" data-id="${esc(option.id)}" aria-pressed="${option.id===plan?.id}" ${!option.feasible||state.busy?'disabled':''}><span class="radio-mark" aria-hidden="true"></span><span><strong>${esc(option.label)}</strong><span class="option-description">${esc(option.description)}</span>${option.requiresAgreement&&option.feasible?'<span class="agreement-label">상대방 확인이 필요해요</span>':''}</span></button>`).join('')}</div>
  ${p.warnings?.length?`<ul class="warning-list">${p.warnings.map(w=>`<li>${esc(w)}</li>`).join('')}</ul>`:''}
  ${plan?.feasible?`${renderChanges(plan)}${renderReply(plan.replyDraft,'preview-reply')}${plan.requiresAgreement?`<p class="agreement-note">${icon('info')}<span>협의안으로 저장해요. 동의받기 전에는 기존 일정을 바꾸지 않아요.</span></p>`:''}<div class="bottom-cta"><button class="button primary full" data-action="confirm-plan"${disabled()}>${loadingLabel('confirm',plan.requiresAgreement?'협의안 저장하기':'이 일정으로 수락하기')}</button></div>`:`<button class="button secondary full" data-action="back-request"${disabled()}>요청 조건 수정하기</button>`}`;
}
function renderChanges(plan) {
  return `<h3 class="section-subtitle">일정은 이렇게 바뀌어요</h3><ul class="change-list"><li class="change-item"><strong>${esc(state.preview.request.title)} <span class="small muted">· 새 작업</span></strong><div class="change-times"><span class="after">${esc(blockLabel(plan.blocks))}</span></div></li>${(plan.changes||[]).map(change=>`<li class="change-item"><strong>${esc(change.title)}</strong><div class="change-times"><span class="before"><b>기존</b>${esc(blockLabel(change.before))}</span><span class="after"><b>변경</b>${esc(blockLabel(change.after))}</span></div></li>`).join('')}</ul>${!plan.changes?.length?'<p class="no-change">기존 작업의 배치는 그대로 유지해요.</p>':''}`;
}
function renderReply(reply,id) {
  return `<div class="field reply-field"><div class="field-label-row"><label for="${id}">상대방에게 보낼 답장</label><button type="button" class="button quiet compact" data-action="copy-reply" data-target="${id}"${disabled()}>${icon('copy','small-icon')}복사</button></div><textarea id="${id}" placeholder="상대방에게 보낼 답장을 작성하세요." maxlength="3000" rows="5">${esc(reply)}</textarea>${state.copyStatus?`<p class="copy-status" role="status">${esc(state.copyStatus)}</p>`:''}<span class="field-hint">필요한 부분을 수정해서 직접 보내세요.</span></div>`;
}
function renderResult() {
  const r=state.result;if(!r)return renderRequest();const waiting=r.status==='waiting';
  return `<div class="result-heading"><span class="result-icon ${waiting?'waiting':''}">${icon(waiting?'clock':'check')}</span><h2 data-step-heading tabindex="-1">${waiting?'협의안을 저장했어요':r.status==='declined'?'요청을 거절로 기록했어요':'작업을 일정에 반영했어요'}</h2></div><p class="result-info">${waiting?'상대방의 답을 받은 뒤 합의한 조건을 일정에 반영하세요. 기존 일정은 그대로예요.':r.status==='declined'?'기존 일정은 그대로 유지해요.':'기존 마감을 유지하면서 작업을 배치했어요.'}</p>
  <div class="result-detail"><div class="detail-row"><span>작업</span><strong>${esc(r.title)}</strong></div><div class="detail-row"><span>${waiting?'제안한 마감':'마감'}</span><strong>${esc(dateLabel(r.deadlineAt))}</strong></div><div class="detail-row"><span>작업 시간</span><strong>${minutes(r.durationMinutes)}</strong></div><div class="detail-row"><span>상태</span><strong>${esc(statusName[r.status]||r.status)}</strong></div><div class="detail-row"><span>캘린더</span><strong>${waiting||r.status==='declined'?'기존 일정 유지':state.workspace.mode==='demo'?'예시 일정에 반영':state.calendar.connected?(state.calendar.syncError?'외부 반영 재시도 필요':'연결됨'):'앱 일정에 저장'}</strong></div></div>
  ${renderReply(r.replyDraft||'','result-reply')}${waiting?`<div class="result-actions"><button class="button secondary" data-action="request-agree" data-id="${esc(r.id)}"${disabled()}>동의받은 조건으로 반영하기</button><button class="button quiet danger" data-action="request-decline" data-id="${esc(r.id)}"${disabled()}>요청 거절하기</button></div>`:''}<div class="bottom-cta"><button class="button primary full" data-action="new-request"${disabled()}>다른 요청 검토하기</button></div>`;
}
function calendarEntries() {
  const ws=state.workspace;const plan=state.step==='preview'?selectedPlan():null;
  const changes=new Map((plan?.feasible?plan.changes:[]||[]).map(c=>[c.taskId,c]));
  const entries=(ws.events||[]).map(event=>({...event,fixed:true}));
  for(const task of ws.tasks||[]){const change=changes.get(task.id);for(const block of change?.after||task.blocks||[])entries.push({...block,id:task.id,title:task.title,fixed:!task.movable,changed:!!change});}
  if(plan?.feasible)for(const block of plan.blocks||[])entries.push({...block,id:'preview-new',title:state.preview.request.title,fixed:false,new:true});
  return entries.sort((a,b)=>Date.parse(a.startAt)-Date.parse(b.startAt));
}
function entriesForDay(entries,key){
  const from=Date.parse(`${key}T00:00:00+09:00`),to=from+86400000;
  return entries.filter(item=>Date.parse(item.startAt)<to&&Date.parse(item.endAt)>from).map(item=>({...item,displayStartLabel:Date.parse(item.startAt)<=from?'00:00':timeLabel(item.startAt),displayEndLabel:Date.parse(item.endAt)>=to?'24:00':timeLabel(item.endAt)}));
}
function eventHTML(item) {
  const start=item.displayStartLabel||timeLabel(item.startAt),end=item.displayEndLabel||timeLabel(item.endAt);
  return `<div class="calendar-item ${item.fixed?'':'flexible'} ${item.new?'new':''} ${item.changed?'changed':''}" title="${esc(`${item.title} · ${start}–${end}`)}"><span class="time">${esc(start)}–${esc(end)}</span><span class="item-title">${esc(item.title)}</span></div>`;
}
function renderWorkspace() {
  const ws=state.workspace;const keys=weekKeys();const entries=calendarEntries();const hasData=(ws.events?.length||ws.tasks?.length);const previewing=state.step==='preview'&&selectedPlan()?.feasible;
  const today=dayKey(ws.mode==='demo'?ws.referenceAt:new Date().toISOString());
  const range=`${dateParts(`${keys[0]}T12:00:00+09:00`,{month:'numeric',day:'numeric'})} – ${dateParts(`${keys[6]}T12:00:00+09:00`,{month:'numeric',day:'numeric'})}`;
  return `<div class="section-heading"><h2>${previewing?'변경 후 일정 미리보기':'일정과 할 일'}</h2><div class="inline-actions"><button class="button quiet compact" data-action="open-task"${disabled()}>${icon('plus','small-icon')}할 일 추가</button></div></div><div class="calendar-meta"><span class="small muted mono">${esc(range)}</span><div class="legend"><span class="legend-item"><i class="legend-swatch"></i>고정</span><span class="legend-item"><i class="legend-swatch flexible"></i>조정 가능</span>${previewing?'<span class="legend-item"><i class="legend-swatch new"></i>새 요청</span>':''}</div></div>
  ${!hasData?`<div class="empty-state"><h3>기존 약속부터 준비해요</h3><p>할 일이나 수업·미팅을 추가할 수 있어요.</p><div class="button-row"><button class="button secondary" data-action="open-task"${disabled()}>직접 추가하기</button></div></div>`:`<div class="agenda">${keys.map(key=>{const dayEntries=entriesForDay(entries,key);return `<div class="agenda-day"><div class="agenda-day-label ${key===today?'today':''}">${esc(dateParts(`${key}T12:00:00+09:00`,{weekday:'short'}))}<strong>${Number(key.slice(-2))}</strong></div><div class="agenda-events">${dayEntries.map(eventHTML).join('')||'<p class="calendar-empty">일정이 없어요</p>'}</div></div>`;}).join('')}</div>`}
  <div class="connection-row"><div class="connection-info">${icon('link')}<span>${ws.mode==='demo'?'예시 체험 · 실제 캘린더와 분리돼요':state.calendar.connected?`외부 캘린더 연결됨${state.calendar.lastSyncedAt?` · ${timeLabel(state.calendar.lastSyncedAt)} 동기화`:''}`:'외부 캘린더 미연결 · 직접 추가할 수 있어요'}</span></div>${ws.mode!=='demo'?(state.calendar.connected?`<button class="button quiet" data-action="calendar-sync"${disabled()}>${loadingLabel('sync','동기화하기')}</button>`:state.capabilities.calendar?'<a class="button quiet" href="/api/calendar/connect">연결하기</a>':''):''}</div>
  ${state.calendar.syncError?`<p class="warning-note">${icon('info')}<span>${esc(state.calendar.syncError)}</span></p>`:''}
  ${renderTasks()}${renderSavedRequests()}`;
}
function renderTasks() {
  const ws=state.workspace;
  return `<section class="tasks-section"><div class="section-heading"><h3>해야 할 일 <span class="muted small">${ws.tasks.length}</span></h3></div>${!ws.tasks.length?'<p class="empty-tasks">공부·과제·프리랜서 작업을 추가해보세요.</p>':`<ul class="task-list">${ws.tasks.map(task=>`<li class="task-item"><span class="task-symbol ${task.category==='study'?'study':''}">${icon(task.category==='study'?'book':task.category==='freelance'?'briefcase':'clock','small-icon')}</span><div class="task-content"><div class="task-title">${esc(task.title)}</div><div class="task-meta"><span>${minutes(task.remainingMinutes)}</span><span>${esc(dateLabel(task.deadlineAt))} 마감</span><span>${task.movable?'배치 조정 가능':'배치 고정'}${task.requiresAgreement?' · 이동 시 협의':''}</span></div></div><div class="task-actions"><button class="icon-button" data-action="edit-task" data-id="${esc(task.id)}" aria-label="${esc(task.title)} 수정"${disabled()}>${icon('pencil')}</button><button class="icon-button danger" data-action="delete-task" data-id="${esc(task.id)}" aria-label="${esc(task.title)} 삭제"${disabled()}>${icon('trash')}</button></div></li>`).join('')}</ul>`}${ws.events.some(e=>e.source==='manual')?`<details class="small fixed-event-details"><summary class="muted">직접 추가한 고정 일정 관리</summary><ul class="task-list">${ws.events.filter(e=>e.source==='manual').map(event=>`<li class="task-item"><div class="task-content"><div class="task-title">${esc(event.title)}</div><div class="task-meta">${esc(blockLabel([event]))}</div></div><button class="icon-button danger" data-action="delete-event" data-id="${esc(event.id)}" aria-label="${esc(event.title)} 삭제"${disabled()}>${icon('trash')}</button></li>`).join('')}</ul></details>`:''}</section>`;
}
function renderSavedRequests() {
  const records=[...(state.workspace.requests||[])].reverse();if(!records.length)return '';
  return `<section class="requests-section"><h3>검토한 요청</h3>${records.map(r=>`<article class="request-record"><div class="record-heading"><strong>${esc(r.title)}</strong><span class="record-status ${esc(r.status)}">${esc(statusName[r.status]||r.status)}</span></div><div class="record-meta">${esc(dateLabel(r.deadlineAt))} · ${minutes(r.durationMinutes)}</div><div class="record-actions"><button class="button quiet compact" data-action="view-request" data-id="${esc(r.id)}"${disabled()}>답장 확인하기</button>${r.status==='waiting'?`<button class="button secondary compact" data-action="request-agree" data-id="${esc(r.id)}"${disabled()}>동의받은 조건으로 반영</button><button class="button quiet compact danger" data-action="request-decline" data-id="${esc(r.id)}"${disabled()}>거절로 기록</button>`:''}</div></article>`).join('')}</section>`;
}

function openDialog(kind,id) {
  const task=kind==='task'&&id?state.workspace.tasks.find(t=>t.id===id):null;
  state.dialog={kind,id};state.dialogError='';
  let title='',body='';
  const defaultDate=`${state.workspace.anchorDate}T18:00`;
  if(kind==='task'){
    title=task?'할 일 수정':'할 일 추가';
    body=`<div class="field"><label for="task-title">작업 이름</label><input id="task-title" name="title" placeholder="예: 통계학 과제 작성" value="${esc(task?.title||'')}" required maxlength="120"></div><div class="field"><span class="field-label">작업 종류</span><div class="category-options">${Object.entries(categoryName).map(([key,value])=>`<label class="category-choice"><input type="radio" name="category" value="${key}" ${(task?.category||'study')===key?'checked':''}>${value}</label>`).join('')}</div></div><div class="field-row deadline-row"><div class="field"><label for="task-deadline">마감</label><input id="task-deadline" name="deadlineLocal" type="datetime-local" placeholder="YYYY-MM-DD HH:mm" value="${esc(task?toLocal(task.deadlineAt):defaultDate)}" required></div><div class="field"><label for="task-duration">남은 시간</label><input id="task-duration" name="remainingMinutes" type="number" min="1" max="10080" step="1" placeholder="분" value="${task?.remainingMinutes||60}" required><span class="field-hint">분 단위</span></div></div><label class="checkbox-row"><input name="movable" type="checkbox" ${task?.movable!==false?'checked':''}><span>작업하는 시간을 옮길 수 있어요</span></label><label class="checkbox-row"><input name="splittable" type="checkbox" ${task?.splittable!==false?'checked':''}><span>시간을 나누어 진행할 수 있어요</span></label><label class="checkbox-row"><input name="requiresAgreement" type="checkbox" ${task?.requiresAgreement?'checked':''}><span>배치를 옮기려면 다른 사람의 동의가 필요해요</span></label><p class="dialog-note">고정 수업·미팅은 ‘고정 일정 추가’에서 등록하세요.</p>`;
  }else if(kind==='event'){
    title='고정 일정 추가';body=`<div class="field"><label for="event-title">일정 이름</label><input id="event-title" name="title" placeholder="예: 수업 또는 고객 미팅" required maxlength="120"></div><div class="field"><label for="event-start">시작</label><input id="event-start" name="startLocal" type="datetime-local" placeholder="YYYY-MM-DD HH:mm" value="${state.workspace.anchorDate}T10:00" required></div><div class="field"><label for="event-end">종료</label><input id="event-end" name="endLocal" type="datetime-local" placeholder="YYYY-MM-DD HH:mm" value="${state.workspace.anchorDate}T11:00" required></div><p class="dialog-note">새 요청을 검토할 때 이 일정은 옮기지 않아요.</p>`;
  }else{
    title='작업 가능한 시간';const wh=state.workspace.workingHours;body=`<p class="dialog-note">고정 일정을 제외하고, 이 시간 안에서 작업을 배치해요.</p><div class="field-row"><div class="field"><label for="work-start">시작 시간</label><input id="work-start" name="start" type="time" placeholder="09:00" value="${esc(wh.start)}" required></div><div class="field"><label for="work-end">종료 시간</label><input id="work-end" name="end" type="time" placeholder="18:00" value="${esc(wh.end)}" required></div></div><span class="field-label">작업 가능한 요일</span><div class="day-toggles">${[[1,'월'],[2,'화'],[3,'수'],[4,'목'],[5,'금'],[6,'토'],[7,'일']].map(([day,label])=>`<label class="day-toggle"><input name="days" type="checkbox" value="${day}" ${wh.days.includes(day)?'checked':''}><span>${label}</span></label>`).join('')}</div>${state.calendar.connected?`<div class="disconnect-section"><p class="small muted">외부 캘린더 연결을 해제해도 앱에 저장한 작업은 유지해요.</p><button class="button quiet danger" type="button" data-action="calendar-disconnect">캘린더 연결 해제하기</button></div>`:''}`;
  }
  dialogRoot.innerHTML=`<dialog class="dialog" aria-labelledby="dialog-title"><form id="dialog-form"><div class="dialog-header"><h2 id="dialog-title">${title}</h2><button class="icon-button" type="button" data-action="close-dialog" aria-label="닫기">${icon('close')}</button></div><div class="dialog-body"><div id="dialog-error" class="dialog-error" role="alert"></div>${body}</div><div class="dialog-footer"><button class="button secondary" type="button" data-action="close-dialog">닫기</button><button class="button primary" id="dialog-save" type="submit">${kind==='settings'||task?'저장하기':'추가하기'}</button></div></form></dialog>`;
  const dialog=$('dialog',dialogRoot);dialog.showModal();dialog.addEventListener('cancel',(event)=>{if(state.busy==='dialog')event.preventDefault();});dialog.addEventListener('close',()=>{state.dialog=null;dialogRoot.innerHTML='';},{once:true});
}
function closeDialog(){const dialog=$('dialog',dialogRoot);if(dialog)dialog.close();}
function invalidatedWorkspace(data){updateWorkspace(data);state.preview=null;state.selectedPlanId=null;if(state.step==='preview')state.step='request';}

document.addEventListener('input',(event)=>{
  if(event.target.closest('#request-form')){setDraftFromForm($('#request-form'), event.target.name);state.sequence++;}
  if(event.target.id==='preview-reply'){const plan=selectedPlan();if(plan){plan.replyDraft=event.target.value;plan.replyEdited=true;}state.copyStatus='';}
  if(event.target.id==='result-reply'){if(state.result)state.result.replyDraft=event.target.value;state.copyStatus='';}
});
document.addEventListener('submit',async(event)=>{
  if(event.target.id==='request-form'){
    event.preventDefault();setDraftFromForm(event.target);const d=state.draft;
    if(!toISO(d.deadlineLocal)){state.error='마감 날짜와 시간을 확인해주세요.';render();return;}
    const sequence=++state.sequence;
    const draftKey = JSON.stringify(d);
    await run('preview',async()=>{
      const preview=await api('/api/plans/preview',{method:'POST',body:{title:d.title.trim(),message:d.message,deadlineAt:toISO(d.deadlineLocal),durationMinutes:Number(d.durationMinutes),splittable:d.splittable}});
      if(sequence!==state.sequence){state.notice='입력이 바뀌었어요. 다시 검토해주세요.';return;}
      if (state.replyRecovery?.draftKey === draftKey) {
        for (const plan of preview.plans) {
          const saved = state.replyRecovery.plans.get(plan.optionType);
          if (saved && plan.feasible && saved.proposedDeadlineAt === plan.proposedDeadlineAt &&
              saved.durationMinutes === plan.durationMinutes && saved.requiresAgreement === plan.requiresAgreement) {
            plan.replyDraft = saved.replyDraft;
            plan.replyEdited = true;
          }
        }
      }
      state.replyRecovery = null;
      state.preview=preview;state.selectedPlanId=preview.plans.find(p=>p.feasible)?.id||null;state.step='preview';state.copyStatus='';
    });
    if (state.step === 'preview') focusStep();
    else $('.feedback.error')?.focus();
  }else if(event.target.id==='dialog-form'){
    event.preventDefault();const form=event.target;const {kind,id}=state.dialog||{};if(!kind||state.busy)return;
    const button=$('#dialog-save');state.busy='dialog';button.disabled=true;button.innerHTML=loadingLabel('dialog','저장하고 있어요');$('#dialog-error').textContent='';for(const el of form.querySelectorAll('[data-action=close-dialog]'))el.disabled=true;
    try{
      let data;
      if(kind==='task'){
        const body={title:form.elements.title.value.trim(),category:form.elements.category.value,deadlineAt:toISO(form.elements.deadlineLocal.value),remainingMinutes:Number(form.elements.remainingMinutes.value),movable:form.elements.movable.checked,splittable:form.elements.splittable.checked,requiresAgreement:form.elements.requiresAgreement.checked};
        data=await api(id?`/api/tasks/${encodeURIComponent(id)}`:'/api/tasks',{method:id?'PATCH':'POST',body});
      }else if(kind==='event'){
        const body={title:form.elements.title.value.trim(),startAt:toISO(form.elements.startLocal.value),endAt:toISO(form.elements.endLocal.value)};
        if(!body.startAt||!body.endAt||Date.parse(body.endAt)<=Date.parse(body.startAt))throw new Error('종료 시간을 시작 시간보다 늦게 설정해주세요.');
        data=await api('/api/events',{method:'POST',body});
      }else{
        const wh={start:form.elements.start.value,end:form.elements.end.value,days:[...form.querySelectorAll('input[name=days]:checked')].map(el=>Number(el.value))};
        if(!wh.days.length)throw new Error('작업 가능한 요일을 하나 이상 선택해주세요.');
        if(wh.end<=wh.start)throw new Error('종료 시간을 시작 시간보다 늦게 설정해주세요.');
        data=await api('/api/settings',{method:'PATCH',body:{workingHours:wh}});
      }
      invalidatedWorkspace(data);state.notice='저장했어요.';state.busy='';closeDialog();render();document.querySelector(`[data-action="${kind==='settings'?'open-settings':kind==='event'?'open-event':'open-task'}"]`)?.focus();
    }catch(error){state.busy='';const errorArea=$('#dialog-error');if(errorArea)errorArea.textContent=error.message;button.disabled=false;button.textContent=kind==='settings'||id?'저장하기':'추가하기';for(const el of form.querySelectorAll('[data-action=close-dialog]'))el.disabled=false;}
  }
});
document.addEventListener('click',async(event)=>{
  const button=event.target.closest('[data-action]');if(!button||button.disabled)return;const action=button.dataset.action;const id=button.dataset.id;
  if(action==='dismiss'){state.error='';state.notice='';render();return;}
  if(action==='open-task'||action==='edit-task'){openDialog('task',id);return;}
  if(action==='open-event'){openDialog('event');return;}
  if(action==='open-settings'){openDialog('settings');return;}
  if(action==='close-dialog'){closeDialog();return;}
  if(action==='back-request'){state.step='request';state.preview=null;state.selectedPlanId=null;state.copyStatus='';render();focusStep();return;}
  if(action==='select-plan'){state.selectedPlanId=id;state.copyStatus='';render();$('.option.selected')?.focus({preventScroll:true});return;}
  if(action==='new-request'){state.step='request';state.preview=null;state.result=null;state.extracted=null;state.draft=emptyDraft();state.autoFilled={};state.replyRecovery=null;state.copyStatus='';render();$('#request-message')?.focus();return;}
  if(action==='view-request'){state.result=structuredClone(state.workspace.requests.find(r=>r.id===id));state.step='result';state.copyStatus='';render();focusStep();return;}
  if(action==='copy-reply'){
    const textarea=document.getElementById(button.dataset.target);if(!textarea)return;
    try{await navigator.clipboard.writeText(textarea.value);state.copyStatus='답장을 복사했어요.';const parent=textarea.closest('.field');let status=$('.copy-status',parent);if(!status){status=document.createElement('p');status.className='copy-status';status.setAttribute('role','status');textarea.after(status);}status.textContent=state.copyStatus;}
    catch{textarea.focus();textarea.select();state.copyStatus='답장을 선택했어요. 복사해서 사용해주세요.';let status=$('.copy-status',textarea.parentElement);if(!status){status=document.createElement('p');status.className='copy-status';textarea.after(status);}status.textContent=state.copyStatus;}return;
  }
  if(action==='retry-load'){await load();return;}
  if(action==='demo'){
    if((state.workspace.tasks.length||state.workspace.events.length||state.workspace.requests.length)&&state.workspace.mode!=='demo'&&!confirm('현재 앱 일정 대신 예시 일정을 불러올까요? 외부 캘린더의 원본 일정은 변경하지 않아요.'))return;
    await run('demo',async()=>{const data=await api('/api/workspace/demo',{method:'POST',body:{}});updateWorkspace(data);state.notice='';state.replyRecovery=null;state.step='request';state.preview=null;state.result=null;state.extracted=null;state.draft={message:`${state.workspace.anchorDate} 오후 6시까지 랜딩 페이지 문구를 수정해주세요. 작업에는 2시간이 필요해요.`,title:'랜딩 페이지 문구 수정',deadlineLocal:`${state.workspace.anchorDate}T18:00`,durationMinutes:120,splittable:true};state.autoFilled={title:true,deadlineLocal:true,durationMinutes:true};});
    if (state.workspace.mode === 'demo') focusStep();
    return;
  }
  if(action==='reset'){
    if(!confirm('예시 체험을 마치고 내 일정으로 돌아갈까요? 예시에서 수정한 내용은 사라져요.'))return;
    await run('reset',async()=>{updateWorkspace(await api('/api/workspace/reset',{method:'POST',body:{}}));state.step='request';state.preview=null;state.result=null;state.extracted=null;state.draft=emptyDraft();state.autoFilled={};state.replyRecovery=null;});return;
  }
  if(action==='extract'){
    setDraftFromForm($('#request-form'));
    if(!state.draft.message.trim()){state.error='받은 메시지를 먼저 입력해주세요.';render();$('#request-message')?.focus();return;}
    const sequence=++state.sequence;
    await run('extract', async () => {
      const result = await api('/api/requests/analyze', {method:'POST', body:{message:state.draft.message}});
      if (sequence !== state.sequence) {
        state.notice = '입력이 바뀌었어요. 다시 읽어와주세요.';
        return;
      }
      state.extracted = result;
      const extractedFields = {
        title: result.title,
        deadlineLocal: toLocal(result.deadlineAt),
        durationMinutes: result.durationMinutes,
      };
      for (const [field, value] of Object.entries(extractedFields)) {
        if (value || state.autoFilled[field]) state.draft[field] = value || '';
        if (value) state.autoFilled[field] = true;
        else delete state.autoFilled[field];
      }
    });
    if (state.extracted) $('.extraction-note')?.focus();
    return;
  }
  if(action==='confirm-plan'){
    const plan=selectedPlan();if(!plan?.feasible)return;const preview=state.preview;
    await run('confirm', async () => {
      try {
        const data = await api('/api/plans/confirm', {method:'POST', body:{
          previewId:preview.id, planId:plan.id, scheduleVersion:preview.scheduleVersion,
          idempotencyKey:keyFor(preview.id + ':' + plan.id), replyDraft:plan.replyDraft,
        }});
        updateWorkspace(data);
        state.result = structuredClone(data.request);
        state.step = 'result';
        state.preview = null;
        state.selectedPlanId = null;
        state.copyStatus = '';
      } catch (error) {
        if (['SCHEDULE_CHANGED', 'PLAN_NOT_FOUND'].includes(error.code)) {
          state.replyRecovery = {
            draftKey: JSON.stringify(state.draft),
            plans: new Map(preview.plans.filter(option => option.replyEdited).map(option => [option.optionType, option])),
          };
          invalidatedWorkspace();
          try { updateWorkspace(await api('/api/workspace')); }
          catch { /* The preserved form still allows a new review. */ }
        }
        throw error;
      }
    });
    if (state.error) $('.feedback.error')?.focus();
    else if (state.step === 'result') focusStep();
    return;
  }
  if(action==='delete-task'||action==='delete-event'){
    const item=(action==='delete-task'?state.workspace.tasks:state.workspace.events).find(t=>t.id===id);if(!item)return;
    if(!confirm(`‘${item.title}’을 앱에서 삭제할까요?`))return;
    await run('delete',async()=>{invalidatedWorkspace(await api(`/api/${action==='delete-task'?'tasks':'events'}/${encodeURIComponent(id)}`,{method:'DELETE'}));state.notice='삭제했어요.';});return;
  }
  if(action==='request-agree'||action==='request-decline'){
    const request=state.workspace.requests.find(r=>r.id===id);if(!request)return;
    if(action==='request-agree'&&!confirm('상대방이 이 조건에 동의했나요? 확인하면 현재 일정에 배치해요.'))return;
    await run('request-update',async()=>{const data=await api(`/api/requests/${encodeURIComponent(id)}`,{method:'PATCH',body:{action:action==='request-agree'?'agree':'decline',idempotencyKey:keyFor(`${id}:${action}`)}});invalidatedWorkspace(data);state.result=structuredClone(state.workspace.requests.find(r=>r.id===id));state.step='result';});
    if (state.error) $('.feedback.error')?.focus();
    else focusStep();
    return;
  }
  if(action==='calendar-sync'){await run('sync',async()=>{invalidatedWorkspace(await api('/api/calendar/sync',{method:'POST',body:{}}));state.notice=state.calendar.syncError?'일정은 저장돼 있어요. 외부 반영 상태를 확인해주세요.':'캘린더를 동기화했어요.';});return;}
  if(action==='calendar-disconnect'){
    if(!confirm('외부 캘린더 연결을 해제할까요? 앱에 저장한 작업은 유지해요.'))return;
    closeDialog();await run('disconnect',async()=>{invalidatedWorkspace(await api('/api/calendar/disconnect',{method:'POST',body:{}}));state.notice='캘린더 연결을 해제했어요.';});return;
  }
});
async function load(){state.loading=true;render();try{updateWorkspace(await api('/api/workspace'));state.error='';}catch(error){state.error=error.message;}finally{state.loading=false;render();}}
load();
