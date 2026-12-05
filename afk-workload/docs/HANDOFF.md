# 다음 회차 3인 인계

모든 작업자는 먼저 SPEC.md, CONTRACT.md, DECISIONS.md, VERIFICATION.md를 읽는다. 원래 사용자의 디자인·라이팅 규칙이 우선한다. 별도 브랜치에서 작업하며 공통 파일 변경은 담당자에게 요청한다.

## 1번: UI·UX
- 소유: public/index.html, public/app.js, public/styles.css
- 우선: 실제 로컬 서버에서 데스크톱1440/모바일390·320 스크린샷과 3단계 조작 검증.
- 다음: 긴 제목·작업 다수·날짜 입력·키보드·복사 실패·재시도·동의 대기 표시 확인.
- API/공통 계산을 프런트에서 다시 작성하지 않는다.

## 2번: 계산·AI·검토 API
- 소유: src/domain/, src/server/ai.mjs, API의 analyze/preview/confirm 부분, tests/engine.test.mjs
- 우선: 실제 모델 키·모델명을 설정해 자연어 추출을 검증한다.
- 다음: 같은 자료로 수작업·일반 챗봇·제품의 검수 포함 완료 시간을 측정한다. 결과를 생성하지 않는다.
- 필수: 고정 일정·기존 마감·작업량이 유지돼야 한다. 제한된 탐색임을 숨기지 않는다.

## 3번: 저장·외부 연결·통합·배포
- 소유: src/server/store.mjs, calendar.mjs, 나머지 API, supabase/, server.mjs, api/, vercel.json
- 우선: 의도한 Supabase 프로젝트에만 schema.sql 적용 후 환경변수 설정. Google OAuth 클라이언트/콜백/암호키 설정.
- 다음: frontend 저장소 푸시·Vercel 배포 후 세션·DB CAS·실제 캘린더 재시도 검증.
- 외부 변경/배포 권한은 별도로 사용자에게 부여된 범위만 사용한다.

## 공통 파일 소유
- docs/CONTRACT.md: 2번이 변경안 작성, 3번 통합.
- package.json·배포 설정·공통 API: 3번 통합.
- 같은 src/server/api.mjs를 동시 편집하지 않는다. 2번은 패치로 3번에게 전달하거나 다음 회차 시작 시 핸들러를 모듈로 나눈다.

## 매20분 확인
1. 세 브랜치를 통합하고 npm test/check/build 실행.
2. 실제 URL에서 예시 → 영향 → 수락/협의 저장을 확인.
3. 최소3명의 팀 밖 당사자에게 최근 사건·작업 빈도와 실제 수행을 확인. 표본·순서·시간·수정 횟수 기록.
4. 확인된 기능과 측정 결과만 발표에 기재한다.
