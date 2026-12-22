# 동맹 통계 (alliance-stats)

게임에서 받은 `동맹 통계….csv`를 여러 사람이 올리면, 기간별 공헌·전공·협공·기부 수급량과 갑자기 늘거나 준 사람을 찾아 주는 웹사이트입니다. Python과 [Streamlit](https://streamlit.io)으로 만들었습니다.

> **이 저장소는 공개를 전제로 합니다.** 실제 CSV, 닉네임, 비밀번호, 데이터베이스 주소를 커밋하지 마세요. `.gitignore`가 CSV·DB·`secrets.toml`을 막아 두었습니다.

## 무엇을 볼 수 있나

| 화면 | 내용 |
|---|---|
| 요약 | 최신 시각, 급증/급감/활동 중단 명단, 신규·이탈·문벌 변경·데이터 이상 |
| 기간별 분석 | 전원의 수급량·순위·판정과 이유, 묶음별 흐름, 활동 시간대 |
| 개인 상세 | 한 명 또는 여러 명의 그래프와 표, 동맹·문벌 중앙값 비교 |
| 작계 | 구간에 작계 꼬리표 달기, 작계별 참여율(꼬리표는 선택 사항) |
| 문벌별 | 문벌끼리 1인당 수급량과 추이 비교 |
| 업로드·관리 | 업로드, 삭제·휴지통·복구, 닉네임 연결, 설정 |

기간은 모든 분석 화면에서 같은 방식으로 고릅니다. 조회 범위(최근 N일, 날짜·시각 직접 지정, 스냅샷 두 개)와 묶음 단위(업로드 구간, N시간, N일, 주, 월)를 자유롭게 섞을 수 있습니다.

## 1. 내 컴퓨터에서 실행하기

[Python 3.12](https://www.python.org/downloads/)를 설치하고(설치 화면에서 **Add python.exe to PATH** 체크), 이 폴더에서 PowerShell을 열어 한 줄씩 실행합니다.

```powershell
python -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt
.venv\Scripts\python -m streamlit run app.py
```

브라우저가 열리면 `업로드·관리`에서 CSV를 올립니다. 데이터는 `data/alliance.db`에 저장됩니다.

가짜 데이터로 먼저 구경하려면:

```powershell
.venv\Scripts\python scripts/make_demo_data.py --db data/demo.db
$env:DATABASE_URL = "sqlite:///data/demo.db"
.venv\Scripts\python -m streamlit run app.py
```

구경을 마치면 `Remove-Item Env:DATABASE_URL`을 실행하거나 PowerShell 창을 새로 엽니다. 그러지 않으면 실제 자료가 데모 DB에 섞입니다.

## 2. GitHub에 올리기

1. [github.com/new](https://github.com/new)에서 빈 저장소를 만듭니다. README 추가 등은 선택하지 않습니다.
2. 만든 저장소의 주소를 넣어 실행합니다.

```powershell
git status                 # 실제 CSV나 secrets.toml이 목록에 없는지 먼저 확인
git remote add origin https://github.com/내아이디/저장소이름.git
git push -u origin HEAD:main
```

`origin`이 이미 있다는 오류가 나면 두 번째 줄을 건너뜁니다. 올릴 때마다 GitHub의 **Actions** 탭에서 자동 테스트가 돌아갑니다.

## 3. 데이터베이스 만들기 (꼭 필요)

데이터베이스를 연결하지 않으면 클라우드의 임시 디스크에 저장되어, **앱이 재시작할 때 올린 파일이 모두 사라질 수 있습니다.** 무료 PostgreSQL을 하나 연결하세요.

### Supabase를 쓰는 경우

1. [supabase.com](https://supabase.com)에서 새 프로젝트를 만들고, 데이터베이스 비밀번호를 따로 적어 둡니다.
2. 프로젝트 화면 위쪽의 **Connect**를 누르고 **Session pooler** 주소를 복사합니다. Direct connection은 무료 플랜에서 IPv6 전용이라 연결되지 않을 수 있습니다.
3. 주소 안의 `[YOUR-DATABASE-PASSWORD]`를 대괄호까지 지우고 비밀번호로 바꿉니다. 비밀번호에 `@ : / # %` 같은 글자가 있으면 주소가 깨지므로 영문과 숫자로만 만드는 것이 편합니다.

표는 앱이 처음 실행될 때 스스로 만듭니다. Supabase의 웹 API로 자료가 새지 않도록 행 단위 보안(RLS)도 함께 켭니다.

무료 플랜 조건(2026-12-22에 [요금 안내](https://supabase.com/pricing)에서 확인): 데이터베이스 500MB, 활성 프로젝트 2개, 1주일 동안 쓰지 않으면 일시정지, 자동 백업 없음. 일시정지되면 대시보드에서 다시 켭니다. 200명 파일 하나가 약 0.06MB를 차지하므로, 한 달에 600개를 올리면 약 35MB씩 늘어 1년 남짓 쓸 수 있습니다.

### Neon을 쓰는 경우

[neon.com](https://neon.com)에서 프로젝트를 만들고 연결 주소(`postgresql://…`)를 복사하면 됩니다. 무료 플랜은 프로젝트당 1GB이고 쓰지 않아도 프로젝트가 일시정지되지 않습니다(2026-12-22에 [요금 안내](https://neon.com/pricing)에서 확인). 이 앱에서 Neon은 직접 시험해 보지 않았습니다.

## 4. Streamlit Community Cloud에 배포하기

1. [share.streamlit.io](https://share.streamlit.io)에 GitHub 계정으로 로그인합니다.
2. 오른쪽 위 **Create app** → **Yup, I have an app**을 누릅니다.
3. 저장소, 브랜치(`main`), 파일 경로(`app.py`)를 고릅니다.
4. **Advanced settings**에서 Python **3.12**를 고르고, **Secrets** 칸에 아래처럼 3번에서 만든 주소를 넣은 뒤 **Save**를 누릅니다.

```toml
DATABASE_URL = "postgresql://postgres.xxxx:비밀번호@xxxx.pooler.supabase.com:5432/postgres"
```

5. 배포합니다. 화면 위에 "임시 저장소(SQLite)" 경고가 **없으면** 데이터베이스가 연결된 것입니다.

나중에 Secrets를 고치려면 앱 설정에서 바꿉니다. 12시간 동안 접속이 없으면 앱이 잠들며, 접속해서 **Yes, get this app back up!**을 누르면 깨어납니다. 데이터베이스를 연결했다면 자료는 남아 있습니다. 공식 문서: [배포](https://docs.streamlit.io/deploy/streamlit-community-cloud/deploy-your-app/deploy) · [Secrets](https://docs.streamlit.io/deploy/streamlit-community-cloud/deploy-your-app/secrets-management) · [앱 관리](https://docs.streamlit.io/deploy/streamlit-community-cloud/manage-your-app)

## 5. 비밀번호 (선택)

**기본 상태에서는 링크를 아는 사람 누구나 보기, 업로드, 삭제, 완전 삭제를 할 수 있습니다.** 공개 저장소에서 배포한 앱은 공개 앱이 되므로 링크가 퍼지지 않게 주의하세요. 제한하려면 Secrets에 필요한 줄만 추가합니다.

```toml
VIEW_PASSWORD = "보기용"
UPLOAD_PASSWORD = "업로드용"
ADMIN_PASSWORD = "관리용"
```

| 설정 | 막는 것 |
|---|---|
| `VIEW_PASSWORD` | 사이트 전체 |
| `UPLOAD_PASSWORD` | 업로드, 작계 꼬리표 |
| `ADMIN_PASSWORD` | 삭제·복구·완전 삭제, 닉네임 연결, 설정 |

위 표의 값은 예시입니다. 서로 다른, 12자 이상의 추측하기 어려운 값을 쓰세요. 내 컴퓨터에서는 `.streamlit/secrets.toml.example`을 `.streamlit/secrets.toml`로 복사해 고칩니다.

## 업로드할 때 알아둘 점

- 파일명 속 시각(`2026年01月31日18时00分55秒`)이 자료의 시각입니다. 한국 시간으로 읽습니다. 읽을 수 없으면 직접 입력하라고 나옵니다.
- 작계 전후가 아니어도 됩니다. 자주 올릴수록 정확해지고, 과거 파일을 나중에 올려도 됩니다.
- 열이 빠졌거나 숫자가 잘못됐거나 닉네임이 겹치면 몇 행 어느 열인지 알려주고 그 파일은 저장하지 않습니다.
- 같은 시각·같은 내용은 건너뜁니다. 같은 시각인데 내용이 다르면 덮어쓰지 않고 알립니다.
- 삭제한 파일은 휴지통으로 가고, 복구하거나 같은 파일을 다시 올리면 돌아옵니다.

## 숫자를 읽는 법

- **수급량**은 누적값(공헌총량 등)의 차이입니다. 주간 초기화의 영향을 받지 않습니다.
- **추정**: 묶음의 경계에 파일이 없어 앞뒤 파일 사이를 고르게 나눈 값입니다. 데이터 범위 밖은 계산하지 않습니다.
- **진행 중/일부**: 다 차지 않은 묶음입니다. 급증/급감을 판정하지 않습니다.
- **급증/급감**은 두 기준을 모두 넘고 최소 변화량도 넘어야 합니다.
  - 본인 기준: 본인의 지난 비슷한 묶음들의 중앙값에서 얼마나 벗어났는가(중앙값과 MAD를 쓰는 강건 z). 큰 값과 0을 고르게 다루려고 제곱근을 취해 계산합니다.
  - 동맹 기준: 같은 묶음에서 동맹 전체가 변한 정도와 비교해 얼마나 다른가. 전쟁처럼 모두가 함께 오르내린 경우를 걸러냅니다.
- 하나만 넘으면 `동맹 전체 증가/감소` 또는 `동맹 대비 증가/감소`로 따로 보여줍니다.
- 평소값은 종류(작계 꼬리표) → 길이 → 시간대가 비슷한 지난 묶음부터 고르고, 무엇과 비교했는지 화면에 적습니다. 지난 묶음이 4개 미만이면 `데이터 부족`입니다.
- 누적값이 줄어든 구간은 급감이 아니라 데이터 이상 또는 시즌 초기화로 보고 계산에서 뺍니다.

### 한계

- 통계는 "평소와 다르다"는 신호일 뿐입니다. 이유는 알 수 없으니 사람을 평가하기 전에 확인하세요. 하루에 여러 번, 200명씩 판정하면 우연히 잡히는 사람도 나옵니다.
- 긴 구간은 쉬는 시간이 섞여 시간당 값이 낮아집니다. 비슷한 길이의 기록이 모자라면 화면에 "참고용"이라고 나옵니다.
- 업로드 간격보다 잘게 나눈 시간대 값은 믿을 수 없습니다. 화면에 경고가 나옵니다.
- 고유 번호가 없어 닉네임이 바뀌면 다른 사람으로 보입니다. 후보를 확인해 연결해 주세요.
- 작계 미참여는 전공·공헌이 모두 0인 것으로 추정한 값입니다.

## 개발

```powershell
.venv\Scripts\python -m pip install -r requirements-dev.txt
.venv\Scripts\python -m pytest
```

PostgreSQL 시험은 `TEST_POSTGRES_URL`이 있을 때만 돕니다. **시험이 앱의 표를 지우고 새로 만드므로 반드시 시험용 데이터베이스를 쓰세요.**

```
app.py                  시작점
alliance/parsing.py     파일명·CSV 읽기
alliance/storage.py     데이터베이스(이 파일에만 있음)
alliance/analysis.py    수급량, 기간 묶음, 급증/급감 판정
alliance/events.py      특이사항, 닉네임 후보, 작계 추정과 참여율
alliance/ui/            화면
scripts/                합성 데모 데이터 생성
tests/                  자동 테스트(합성 데이터만 사용)
```
