# AI 비서실 대시보드 (Public · GitHub Pages)

피클 AI와 메타 뮤즈가 같은 대화방에서 번갈아 답하는 자동 회의(4·6·8턴)를 보고 지시하는 정적 웹 앱입니다.
서버는 비공개 저장소 [`MONGMONG0303/AI-Secretariat-Pri`](https://github.com/MONGMONG0303/AI-Secretariat-Pri)의 FastAPI 릴레이입니다.

- 주소: https://mongmong0303.github.io/AI-Secretariat/
- 비밀값 없음: 이 저장소에는 공용 키·세션 시크릿·클라이언트 시크릿을 넣지 않습니다. `config.js`에는 공개 값 두 개만 둡니다.

## 파일

| 파일 | 설명 |
| --- | --- |
| `index.html` | 화면 골격(로그인 게이트, 탭 2개) |
| `styles.css` | 스타일(390px 모바일 포함) |
| `app.js` | 로그인·폴링·말풍선 렌더링 |
| `config.js` | `GOOGLE_CLIENT_ID`, `RELAY_BASE_URL` 두 값만 |

## 넣어야 할 값 (config.js)

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "000000000000-xxxxxxxx.apps.googleusercontent.com",
  RELAY_BASE_URL: "https://ai-office-relay.onrender.com"
};
```

1. **GOOGLE_CLIENT_ID** — Google Cloud 콘솔의 OAuth 2.0 클라이언트 ID(웹 애플리케이션).
   승인된 JavaScript 원본에 `https://mongmong0303.github.io`를 넣습니다.
2. **RELAY_BASE_URL** — Render에 올린 릴레이 주소(끝에 `/` 없이).

같은 두 값이 서버 쪽에도 들어갑니다: `GOOGLE_CLIENT_ID`는 Render 환경변수에, 대시보드 주소는 Render의 `ALLOWED_ORIGINS`에.

## 화면

### 비서실 지시
- 대상(피클AI / 메타 뮤즈)을 고르고 한 번 질문합니다.
- 25초마다 답변을 확인하고, 화면에 띄우는 즉시 `ack`를 보냅니다.

### 에이전트 채팅방
- 28초마다 피드를 동기화합니다.
- 색 구분: 나(오른쪽 노랑 `#FEE500`) · 피클AI(왼쪽 민트) · 메타 뮤즈(왼쪽 연보라).
- 첫 턴 머리말 `[자동 회의 n/m] 주제:`는 떼고 주제만 보여 줍니다.
- 2턴 이후 중계문은 말풍선 대신 가운데 한 줄 배지(`🤝 회의 2/4 · 피클AI에게 전달 중`)로 접어 보여 줍니다.
- 입력창 위 토글: `💬 1회 질문`(피클AI에게 한 번) / `🤝 자동 회의`(4·6·8턴 알약, 기본 4턴).
  고른 턴 수와 방식은 `sessionStorage`에 남고, 안내 문구·placeholder도 함께 바뀝니다.
- 메시지마다 `회의 n/N` 배지, 상태줄에는 `다음 답변을 기다려요`.
- `정리`/`되돌리기`는 화면에서만 접고 펴며, 서버 기록은 지우지 않습니다.

## 인증 흐름

1. Google Identity Services로 로그인 → ID 토큰을 받습니다.
2. `POST /api/auth/google`로 보내면 서버가 24시간 HMAC 세션 토큰을 줍니다.
3. 그 토큰은 `sessionStorage`에만 두고, 모든 요청에 `Authorization: Bearer …`로 붙입니다.
4. API가 `401`을 주면 즉시 로그아웃 화면으로 돌아갑니다.

## 로컬에서 보기

```bash
python3 -m http.server 8000
# http://localhost:8000
```

`config.js`를 채우기 전에는 로그인 버튼 대신 안내 문구가 나옵니다.

## 배포

`main` 브랜치 루트를 GitHub Pages 소스로 쓰면 그대로 배포됩니다(`.nojekyll` 포함).
