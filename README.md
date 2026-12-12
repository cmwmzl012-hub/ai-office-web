# ai-office-web

AI 비서실의 웹 대시보드(Public, GitHub Pages 정적 사이트).
지안 님이 질문을 보내면 **피클 AI**와 **메타 뮤즈**가 같은 방에서 답하고,
`자동 회의`를 켜면 정해진 턴 수만큼 두 AI가 번갈아 답한다.

- 프레임워크 없음: `index.html` + `styles.css` + `app.js`
- 비밀값 없음: 이 저장소에는 공개 값(Google 클라이언트 ID, 릴레이 주소)만 둔다
- 세션 토큰은 `sessionStorage`에만 저장(탭을 닫으면 사라짐), 24시간 만료

## 설정 (2개 값)

`config.js`에서 두 값만 채우면 된다.

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "....apps.googleusercontent.com", // Google OAuth 웹 클라이언트
  RELAY_URL: "https://your-service.onrender.com",     // Render의 ai-office-relay
};
```

Google Cloud 콘솔 → 사용자 인증 정보 → OAuth 클라이언트(웹 애플리케이션)의
**승인된 JavaScript 원본**에 이 사이트의 주소를 넣어야 로그인 버튼이 동작한다.

```
https://<아이디>.github.io
http://localhost:8080
```

> `RELAY_SHARED_KEY` 같은 비밀값은 절대 이 저장소에 넣지 않는다. 웹은 Google
> 로그인으로 받은 세션 토큰만 쓴다.

## 화면

### 비서실 지시

- 대상 선택(🥒 피클 AI / 🎨 메타 뮤즈) → 한 번 질문
- 25초마다 `/api/muse-chat/replies`로 새 답변 확인
- 답변이 화면에 뜨면 즉시 `/api/muse-chat/ack`로 확인 처리

### 에이전트 채팅방

- 28초마다 `/api/agent-chat/feed` 동기화(대기 + 완료 시간순)
- 3인 구분
  - 나(지안): 오른쪽 노랑 `#FEE500`
  - 피클 AI: 왼쪽 민트
  - 메타 뮤즈: 왼쪽 연보라
- 1턴 머리말 `[자동 회의 n/m] 주제:`는 떼고 **주제 원문만** 노란 말풍선으로 보여 줌
- 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지
  `🤝 회의 2/4 · 피클 AI에게 전달 중` (펼치기 없음)
- 메시지마다 회의 `n/N` 배지, 상태줄에는 `다음 답변을 기다려요`
- `💬 1회 질문` / `🤝 자동 회의` 토글, 회의를 켜면 `4턴 / 6턴 / 8턴` 알약(기본 4턴)
  - 고른 값은 `meeting_turns`로 전송, 선택은 `sessionStorage`에 저장
  - 안내 문구와 입력창 placeholder도 턴 수에 맞춰 바뀜
- `정리` / `되돌리기`는 화면에서만 동작(서버 기록은 그대로)

## 반응형

- 760px까지 중앙 정렬, 430px 이하에서 여백·글자 크기·말풍선 폭을 줄임
- 360px 이하에서 이메일 숨김, 말풍선 최대 폭 92%
- 하단 입력창은 `env(safe-area-inset-bottom)`으로 아이폰 홈바를 피함
- `qa-390.html`: 390×844 아이프레임 3개(채팅방·지시·로그인)로 모바일 레이아웃을 점검하는 QA 페이지

## 배포 (GitHub Pages)

1. 저장소 → Settings → Pages → Source: **Deploy from a branch**
2. Branch: `main` / folder: `/ (root)` → Save
3. `https://<아이디>.github.io/ai-office-web/` 접속
4. `config.js`의 두 값을 채우고, Google OAuth의 승인된 JavaScript 원본에 주소 추가

## 로컬 확인

```bash
python3 -m http.server 8080
# http://localhost:8080
# 데이터 없이 화면만 보려면: http://localhost:8080/?preview=1&tab=room
```

## 보안 메모

- `config.js`에는 공개 값만. 비밀 키를 넣으면 공개 저장소에 그대로 노출된다.
- 401을 받으면 세션을 지우고 로그인 화면으로 돌아간다.
- 응답은 `textContent`로만 그려 HTML 주입 경로를 두지 않는다.
