# Shared contract v1

Runtime: dependency-free Node 22+ ESM server and vanilla browser modules. No npm install required. Local-only source requested; no account mutations or publication. Browser UI is served from public/. API implementation is owned by root; engine owner writes src/domain/engine.mjs and tests/engine.test.mjs; UI owner writes public/index.html, public/app.js, public/styles.css only. Root owns all other files. No agents edit another owner's files.

## Workspace
`{ id, version:number, mode:'demo'|'personal', timeZone:'Asia/Seoul', referenceAt:ISO, anchorDate:'YYYY-MM-DD', workingHours:{start:'09:00',end:'18:00',days:[1,2,3,4,5,6,7]}, events:CalendarEvent[], tasks:Task[], requests:SavedRequest[] }`

TimeBlock: `{startAt:ISO,endAt:ISO}`. Durations in integer minutes. ISO values include offset or Z. UI renders Asia/Seoul. CalendarEvent `{id,title,startAt,endAt,source:'manual'|'google',appManaged:false}`. Task `{id,title,category:'study'|'freelance'|'personal',deadlineAt,remainingMinutes,movable:boolean,splittable:boolean,requiresAgreement:boolean,blocks:TimeBlock[]}`. Nonmovable task blocks are protected. Existing task deadlines never move. Existing blocks in the past stay unchanged; remainingMinutes represents remaining work only (scheduled in future).

RequestDraft `{id,title,message,deadlineAt,durationMinutes,splittable:boolean}`. Raw message never persisted, only processed in memory. SavedRequest `{id,title,deadlineAt,durationMinutes,status:'waiting'|'accepted'|'declined',selectedOption,replyDraft,planId,createdAt,updatedAt}` plus optional `pendingPlan` for agreement apply (do not include message).

Plan `{id,optionType:'accept'|'negotiate'|'reduce',label,description,feasible:boolean,proposedDeadlineAt,durationMinutes,shortageMinutes,requiresAgreement:boolean,blocks:TimeBlock[],changes:[{taskId,title,before:TimeBlock[],after:TimeBlock[]}],replyDraft}`. Preview `{id,scheduleVersion,request:RequestDraft,plans:Plan[],summary:{availableMinutes,existingMinutes,requestedMinutes,shortageMinutes},warnings:string[]}`. Infeasible options may be returned but cannot be confirmed. A plan's blocks are NEW task blocks; changes are existing task moves. requiresAgreement is true for negotiation, reduction or any move of a task flagged requiresAgreement.

## Engine exports (pure and testable)
- `createDemoWorkspace(nowISO = new Date().toISOString())`: workspace with explicit demo referenceAt at 09:00 on next future weekday, rich study/freelance sample, an immediately feasible request that shifts a flexible study task without moving hard deadlines. UI demo request may be `{title:'랜딩 페이지 문구 수정',durationMinutes:120,deadlineAt: demo anchorDate at 18:00 KST}`. Demo dates dynamic; seed output NOT hardcoded.
- `createEmptyWorkspace(nowISO = new Date().toISOString())`
- `parseRequestRules(message, nowISO, timeZone='Asia/Seoul')`: `{title,deadlineAt:null|ISO,durationMinutes:null|number,missingFields:string[],source:'rules',warnings:string[]}`; never invent unmentioned deadline or duration. Relative Korean dates may be parsed against referenceAt. No LLM claims.
- `previewPlans(workspace,draft,nowISO = new Date().toISOString())`: Preview above. Scheduling horizon 7 days from reference date. Personal mode uses nowISO as cutoff; demo mode uses workspace.referenceAt. Respect time windows, deadlines, fixed events, nonsplittable contiguity, existing protected blocks, movable task remaining work, and no double booking. New tasks are scheduled before movable tasks where needed, but do not declare feasible unless ALL remaining tasks can complete before unchanged deadlines. negotiate chooses a genuinely feasible later deadline within horizon; reduce proposes only positive duration that fits with all old deadlines. Shortage arithmetic must not treat total weekly availability as before-deadline availability.
- `applyPlan(workspace, preview, planId, {agreementConfirmed:false}={})`: returns updated workspace; throws Error with .code for stale version/infeasible. Waiting plans add a saved request and increment version but DO NOT change events/tasks. On agreementConfirmed true apply feasible waiting proposal. On accept apply changes + new task, saved request accepted and version++. Idempotency owned by API, not pure engine.

## API responses
All success wrapped `{data:...}`, errors `{error:{code,message,retryable:boolean}}`. Every request same-origin; HttpOnly random session cookie scopes server storage. Never expose credentials.

- GET `/api/workspace` -> `{data:{workspace,capabilities:{ai:boolean,calendar:boolean,storage:'local'|'supabase'},calendar:{connected:boolean,lastSyncedAt:null|ISO,syncError:null|string},notice:null|string}}`
- POST `/api/workspace/demo` -> same response, replaces session workspace with demo.
- POST `/api/workspace/reset` -> same response, empty PERSONAL workspace. UI explicitly warns about losing its current workspace; may use native confirm for this destructive action only.
- POST `/api/tasks` body Task without id/blocks (blocks optional for manual) -> workspace response
- PATCH `/api/tasks/:id` partial task -> workspace response
- DELETE `/api/tasks/:id` -> workspace response
- POST `/api/events` `{title,startAt,endAt}` -> workspace response
- DELETE `/api/events/:id` -> workspace response; only manual event deletable
- PATCH `/api/settings` `{workingHours}` -> workspace response
- POST `/api/requests/analyze` `{message}` -> `{data:{title,deadlineAt,durationMinutes,missingFields,source:'ai'|'rules',warnings}}`
- POST `/api/plans/preview` `{title,message,deadlineAt,durationMinutes,splittable}` -> `{data:Preview}`
- POST `/api/plans/confirm` `{previewId,planId,scheduleVersion,idempotencyKey}` -> `{data:{workspace,request,calendar:{...},notice:null|string}}`; no raw text stored
- PATCH `/api/requests/:id` `{action:'agree'|'decline',idempotencyKey}` -> workspace response; agree revalidates current schedule and can fail requiring new preview
- GET `/api/calendar/connect` -> browser redirect to actual Google consent if configured; else error page with back link. Frontend uses same-tab anchor.
- POST `/api/calendar/sync` -> workspace response
- POST `/api/calendar/disconnect` -> workspace response
- GET `/api/health` -> `{data:{ok:true}}`

Client must not make calculation/AI/network assumptions. Display rule-based extraction and missing AI key honestly, copy reply with clipboard fallback to selectable textarea. All controls semantic buttons/inputs, labels AND placeholders. No native select dependency, no contenteditable, no required upload or OAuth in demo path. Avoid browser permanent storage. The request, comparison, and weekly agenda share a centered column up to 560px with the main action at the bottom. Use the DevFest design system’s white background, blue #3182F6 accent, accessible dark blue for white-button text, Pretendard with system fallbacks, and dividers for section boundaries. Desktop 1440, mobile 390/320. Demo legend visible; all outputs recomputed from input and saved on server.
