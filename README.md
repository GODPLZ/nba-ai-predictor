# 🏀 NBA AI Predictor (승패 · 점수 핸디캡 · 오버/언더)

매일 NBA 경기 시작 전 **승패(Moneyline)**, **점수 핸디캡(Point Spread)**, **오버/언더(Totals)**를 자동 예측하고, **텔레그램 푸시 알림**과 **모바일 웹 대시보드(GitHub Pages)**로 스마트폰에서 확인할 수 있는 프로그램입니다.

---

## 주요 기능
1. **3종 통합 AI 예측 모델**
   * **승패(Moneyline)**: Logistic Regression + HistGradientBoosting 앙상블 (확률 보정 + 마진 분포 결합)
   * **점수 핸디캡(Spread)**: Ridge + HistGradientBoosting 앙상블 → 북메이커 기준선 대비 **엣지(점수차) & 커버 확률** 계산
   * **오버/언더(Totals)**: 예상 페이스·공수효율·Four Factors 기반 총점 예측 → 기준점 대비 **오버/언더 확률 & 엣지** 계산
2. **핵심 NBA 피처**
   * Margin-of-Victory(MOV) 반영 **Elo 레이팅** (홈 어드밴티지 및 시즌 간 회귀 포함)
   * 최근 5 / 10 / 20경기 및 지수가중(EWM) **ORtg, DRtg, NetRtg, Pace**
   * **Four Factors** (`eFG%`, `TOV%`, `ORB%`, `FTr`) 공격 및 수비 허용 지표
   * 홈/원정 스플릿 성적, 휴식일 수, **백투백(B2B)**, 최근 4일/7일 경기 피로도
   * **당일 실시간 부상 리포트(ESPN)** + 선수별 시즌 기여도 기반 점수 보정
3. **자동 채점 & 누적 적중률 추적**
   * 다음 날 실행 시 전날 종료된 경기 결과를 자동 수집해 승패/핸디캡/오버언더 적중 여부(`WIN / LOSS / PUSH`)를 기록합니다.
4. **회사 PC 없이 매일 자동 구동 (무료)**
   * GitHub Actions가 매일 한국시간 오전 07:30(KST)에 자동 실행 → 텔레그램 전송 + GitHub Pages 모바일 대시보드 자동 갱신

---

## 로컬 실행 방법 (PC 테스트)

```powershell
# 1) 가상환경 활성화 후 초기 학습 및 백테스팅
.\.venv\Scripts\python.exe scripts\run_train.py

# 2) 오늘의 경기 예측 + 모바일 대시보드 생성 (+ 텔레그램 발송)
.\.venv\Scripts\python.exe scripts\run_daily.py
```

생성된 `docs/index.html`은 로컬에서 간단한 서버로 바로 미리볼 수 있습니다:
```powershell
.\.venv\Scripts\python.exe -m http.server 8000 --directory docs
# 브라우저에서 http://localhost:8000 접속
```

---

## 스마트폰 자동 수신 설정 (1회만 설정, 서버비 0원)

### 1단계: The Odds API 무료 키 발급 (1분)
1. [The Odds API](https://the-odds-api.com/) 가입 → **Get API Key (Free, 월 500건 무료)** 선택
2. 이메일로 받은 API 키 복사 (`ODDS_API_KEY`)
   * 하루 1~2회 실행 시 월 30~60건만 소모되므로 무료 플랜으로 충분합니다.

### 2단계: 텔레그램 봇 생성 & Chat ID 확인 (2분)
1. 텔레그램 앱에서 `@BotFather` 검색 → `/newbot` 입력 → 봇 이름/아이디 지정 → 발급된 **HTTP API Token** 복사 (`TELEGRAM_BOT_TOKEN`)
2. 방금 만든 본인 봇에게 아무 메시지나 1개 전송 (예: `hello`)
3. 브라우저에서 아래 주소 접속 (`<TOKEN>` 자리에 복사한 토큰 입력):
   ```
   https://api.telegram.org/bot<TOKEN>/getUpdates
   ```
4. 결과 JSON 안의 `"chat":{"id": 123456789}` 숫자를 복사 (`TELEGRAM_CHAT_ID`)

### 3단계: GitHub 업로드 + 매일 자동 실행 & 모바일 웹 활성화 (3분)
1. GitHub에 새 저장소(Repository) 생성 후 이 프로젝트 파일 전체 업로드
2. 저장소 **Settings → Secrets and variables → Actions → New repository secret**에서 아래 4개 등록:
   * `ODDS_API_KEY`
   * `TELEGRAM_BOT_TOKEN`
   * `TELEGRAM_CHAT_ID`
   * `DASHBOARD_URL`: `https://<본인GitHub아이디>.github.io/<저장소이름>/`
3. 저장소 **Settings → Pages**:
   * Source: **Deploy from a branch**
   * Branch: `main` / 폴더: `/docs` 선택 후 **Save**
4. 저장소 **Actions → Daily NBA AI Prediction → Run workflow** 클릭해 즉시 테스트!

이후부터는 **매일 한국시간 오전 07:30**에 자동으로 오늘의 NBA 예측이 텔레그램으로 도착하며, 링크를 누르면 모바일 웹 대시보드에서 상세 분석과 누적 적중률을 볼 수 있습니다.
