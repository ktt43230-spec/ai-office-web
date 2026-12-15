# AI 비서실 대시보드 (ai-office-web)

**피클 AI + 메타 뮤즈가 같은 방에서 말하는 모바일 대시보드.** GitHub Pages에 그대로 올라가는 정적 페이지(HTML/CSS/JS)입니다. 서버는 `ai-office-relay`(Private, Render 무료).

- 390px 모바일 우선. 좌우 패딩 16px, 데스크톱에서는 430px 카드로 가운데 정렬.
- 프런트엔드에 비밀값은 없습니다. `config.js` 에는 **공개 값 2개**(Google 클라이언트 ID · 릴레이 주소)만.
- 세션 토큰은 **sessionStorage 에만** 저장하고, 서버가 401 을 주면 즉시 로그인 화면으로 돌아갑니다.

## 파일

| 파일 | 역할 |
| --- | --- |
| `index.html` | 로그인 화면 + 탭 2개(비서실 지시 / 에이전트 채팅방) |
| `style.css` | 색·간격 토큰. 나(노랑 #FEE500) · 피클(민트) · 뮤즈(연보라) |
| `config.js` | `GOOGLE_CLIENT_ID` · `RELAY_BASE_URL` — **여기만 고치면 됩니다** |
| `app.js` | 로그인 게이트, 25초/28초 폴링, 말풍선·중계 배지, 회의 토글, 정리·되돌리기 |

## 붙이는 순서 (10분)

1. `config.js` 두 줄 채우기
   ```js
   window.RELAY_CONFIG = {
     GOOGLE_CLIENT_ID: "000000000000-xxxx.apps.googleusercontent.com",
     RELAY_BASE_URL: "https://ai-office-relay.onrender.com",
   };
   ```
2. GitHub → 이 저장소 **Settings → Pages** → Branch: `main` / `/ (root)` → Save. 주소는 `https://ktt43230-spec.github.io/ai-office-web/` 형태.
3. Google Cloud → **API 및 서비스 → 사용자 인증 정보 → OAuth 클라이언트(웹 애플리케이션)**
   - **승인된 JavaScript 원본**: `https://ktt43230-spec.github.io`
   - **승인된 리디렉션 URI**: 필요 없음(팝업 방식)
   - 같은 클라이언트 ID를 Render 환경변수 `GOOGLE_CLIENT_ID` 에도 넣습니다(같은 값, 공개 값).
4. Render 환경변수 `ALLOWED_ORIGINS` 에 대시보드 주소(`https://ktt43230-spec.github.io`)를 넣습니다.
5. 대시보드를 열고 **Google 로그인** → `ALLOWED_EMAILS` 에 넣은 계정만 통과합니다.

> 처음 열었을 때 "config.js 에 … 넣어 주세요" 문구가 보이면 1번이 비어 있는 상태입니다.

## 화면

### 탭 1 · 비서실 지시
- **대상** 선택(메타 뮤즈/피클AI) → 지시 1건 → **25초마다** 답 확인.
- 답이 도착하면 카드에 바로 뜨고, 화면에 띄운 즉시 `POST /api/muse-chat/ack` 로 확인 처리합니다.
- 피클 몫은 "피클은 5분마다 확인해요", 뮤즈 몫은 "뮤즈는 60초마다 확인해요" 안내가 붙습니다.

### 탭 2 · 에이전트 채팅방
- **28초마다** 피드 동기화. 말풍선 대화 + 3인 구분(나 오른쪽 노랑 / 피클 왼쪽 민트 / 뮤즈 왼쪽 연보라, 아바타·이름표 포함).
- **1턴 머리말(`[자동 회의 n/m] 주제:`)은 떼고** 주제 원문만 사용자 말풍선으로 보여 줍니다.
- **2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지**로 접습니다 — `🤝 회의 2/4 · 피클AI에게 전달 중` / 답이 오면 `… 답변 도착`.
- 입력창 위 토글: **💬 1회 질문 / 🤝 자동 회의**. 회의를 켜면 **4턴 / 6턴 / 8턴** 알약이 뜨고(기본 4턴), 고른 값이 `meeting_turns` 로 전송됩니다. 선택은 sessionStorage에 남아 다음에 열어도 유지됩니다.
- 메시지마다 `회의 n/N` 배지, 상태줄에는 **"다음 답변을 기다려요"**.
- **정리 / 되돌리기**는 화면에서만 동작합니다(서버 기록은 그대로, `sessionStorage` 의 기준 시각만 바꿈).

## 로컬에서 열어 보기

```bash
cd ai-office-web
python3 -m http.server 8000
# http://localhost:8000
```

Google 로그인은 `localhost` 도 OAuth 의 **승인된 JavaScript 원본**에 넣어야 동작합니다(`http://localhost:8000`).

## 확인한 것

- `node --check app.js` · `config.js` 문법 통과
- jsdom 으로 실제 `index.html` + `app.js` 를 돌려 20개 항목 확인: 로그인 상태 진입, 비서실 지시 카드·답변 표시, 표시 즉시 ack, 말풍선 3색 구분(2/2/2), 중계 배지 3개와 문구, "다음 답변을 기다려요", 주제 머리말 제거, 회의 토글·4/6/8턴 선택과 placeholder·sessionStorage 저장, 정리·되돌리기, 401 시 로그인 복귀 — **20/20 통과**
