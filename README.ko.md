# AGY → Codex (`agy-codex`)

<p>
  <a href="README.md">English</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.zh-TW.md">繁體中文</a> ·
  <a href="README.ja.md">日本語</a> ·
  <a href="README.ko.md"><strong>한국어</strong></a>
</p>

<p>
  <a href="#30초-빠른-시작-코딩-지식-불필요">30초 빠른 시작</a> ·
  <a href="#개발자용-아키텍처안전성비교">개발자 기술 문서</a> ·
  <a href="#cli-명령어-요약">CLI 요약</a> ·
  <a href="docs/INSTALL_FOR_AGENTS.md">에이전트 설치 가이드</a> ·
  <a href="LICENSE">MIT 라이선스</a>
</p>

**Antigravity(Gemini) 뒤에 보이지 않는 OpenAI Codex(GPT) 파트너를 붙여, 창을 옮기지 않고도 더 탄탄한 코드 작성·자동 교차 검증·버그 돌파를 한 번에 얻으세요.**

2인 1조 팀이라고 생각하시면 됩니다. **사용자는 평소처럼 Antigravity하고만 대화합니다.** 기획과 UI/디자인은 Antigravity가 맡고, 무거운 백엔드 구현·위험한 변경 사항의 감사·같은 버그로 막혔을 때의 원인 분석만 백그라운드에서 로컬 **OpenAI Codex**에 자동으로 맡긴 뒤 직접 검증해 쉬운 말로 보고합니다.

- **비개발자 / 결과물 품질만 바로 높이고 싶다면?** → 아래 [30초 빠른 시작](#30초-빠른-시작-코딩-지식-불필요)에서 문장 하나만 Antigravity에 붙여 넣으세요.
- **바퀴를 재발명하고 싶지 않은 엔지니어라면?** → [개발자용: 아키텍처·안전성·비교](#개발자용-아키텍처안전성비교)와 [CLI 명령어 요약](#cli-명령어-요약)으로 바로 이동하세요.

> **[keli-wen/cospan](https://github.com/keli-wen/cospan)(MIT) 기반으로 제작되었습니다.**
>
> Cospan의 비동기 오케스트레이션 엔진과 사이드바 UI에 최소한의 변경만 유지하면서 **Antigravity → Codex 단일 창구 워크플로**에 맞춰 다듬은 배포판입니다.

---

## 30초 빠른 시작 (코딩 지식 불필요)

### 미리 준비할 3가지

1. **Antigravity (`agy`)** — 데스크톱 앱 권장(실시간 진행 사이드바는 데스크톱 앱에서 동작하며, 터미널 CLI 단독 환경에서도 핵심 기능은 정상 작동합니다).
2. **OpenAI Codex CLI (`codex`)** — **ChatGPT Plus / Pro 구독**(`codex login`) 또는 **OpenAI API 키 / 사내 프록시** 모두 지원합니다. 아직 설치하지 않았다면 `npm install -g @openai/codex`(macOS는 `brew install --cask codex`)로 설치하거나, 아래 문장을 그대로 붙여 넣으면 빠진 항목을 Antigravity가 안내해 줍니다.
3. **Node.js `>= 20.6` 및 `git`** — 추가 외부 런타임 의존성 없음.

### 1단계: 아래 문장을 복사해 Antigravity에 그대로 보내기

터미널 명령어를 외울 필요 없이 Antigravity 채팅창에 보내면 환경 점검·안전 설치·검증까지 자동으로 진행합니다:

```text
https://raw.githubusercontent.com/Alhabor/agy-codex/main/docs/INSTALL_FOR_AGENTS.md 원문을 읽어
(macOS/Linux는 curl -fsSL, Windows PowerShell은 curl.exe -fsSL 사용. raw.githubusercontent.com 접속이 안 되면
git clone https://github.com/Alhabor/agy-codex.git 후 로컬 docs/INSTALL_FOR_AGENTS.md를 참조)
안내에 따라 Antigravity용 agy-codex를 설치하고 검증한 뒤 한국어로 결과를 알려주세요.
```

> [!NOTE]
> **이 GitHub URL을 Antigravity 기본 플러그인 설치 창에 직접 붙여 넣지 마세요.** 위 프롬프트(또는 아래 수동 설치 명령)를 사용해야 Codex 전용 스킬, 자동 협업 규칙, 사이드바 설정이 올바르게 생성됩니다.

### 2단계: Antigravity 새로고침 또는 재시작

한 번 재시작하면 새 협업 규칙과 데스크톱 앱의 **Cospan** 실시간 진행 사이드바가 활성화됩니다.

### 3단계: 평소처럼 대화하기 (명령어 불필요)

평소처럼 작업을 요청하면 필요한 순간에 Antigravity가 백그라운드에서 Codex를 자동 호출합니다(데스크톱 앱의 **Cospan** 사이드바에서 진행 상태를 볼 수 있습니다).

설정 변경도 Antigravity에 자연어로 말하면 됩니다:

- **「agy-codex를 eco 프로필로 바꿔줘」** — 할당량 절약(ChatGPT Plus 사용자 추천)
- 「Codex 할당량이 얼마나 남았고 언제 초기화돼? 초기화 크레딧은 몇 개야?」— `agy-codex quota` 실행
- **「최근 7일간 agy-codex 사용 통계 보여줘」** — Codex 호출 횟수와 모델/할당량 사용 현황 확인
- **「agy-codex 업데이트해줘」** — `agy-codex upgrade`를 실행하고 저장된 설정을 유지
- **「agy-codex 삭제해줘」** — 언제든 깔끔하게 제거

자동 선택되는 GPT 모델과 사용 가능한 추론 수준은 설정을 직접 바꾸지 않아도 Codex의 로컬 `models_cache.json`에 맞춰 갱신됩니다. 직접 고정한 모델은 계속 적용됩니다.

<details>
<summary><strong>터미널에서 직접 설치하기 (macOS / Linux / Windows, 재실행 시 자동 업데이트)</strong></summary>

**macOS / Linux (bash / zsh):**

```bash
REPO="$HOME/.agy-codex/repo"
if [ -d "$REPO/.git" ]; then git -C "$REPO" pull --ff-only; else git clone https://github.com/Alhabor/agy-codex.git "$REPO"; fi && \
  node "$REPO/bin/agy-codex.mjs" install
```

**Windows (PowerShell):**

```powershell
$Repo = "$HOME\.agy-codex\repo"
if (Test-Path "$Repo\.git") { git -C $Repo pull --ff-only } else { git clone https://github.com/Alhabor/agy-codex.git $Repo }
if ($LASTEXITCODE -eq 0) { node "$Repo\bin\agy-codex.mjs" install }
```

언제든 0토큰으로 상태 점검:

```bash
# macOS / Linux (~/.local/bin이 PATH에 포함된 경우)
agy-codex doctor --check --offline

# Windows (PowerShell) 또는 PATH 심링크가 없는 환경
node "$HOME/.agy-codex/repo/bin/agy-codex.mjs" doctor --check --offline
```

</details>

---

## 설치 후 무엇이 달라지나요?

| 상황                                        | 설치 전 (Antigravity 단독) | 설치 후 (`agy-codex` 협업)                                                                                               |
| ------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| **간단한 수정·문서·UI/디자인**              | 빠르고 깔끔함              | 시각 디자인은 Antigravity가 맡습니다. Codex는 기존 디자인을 유지하면서 범위가 명확한 상호작용 로직을 구현할 수 있습니다. |
| **복잡한 백엔드 로직·스크립트·테스트**      | 반복 수정에 시간 소요      | Antigravity가 작업 범위를 정해 Codex에 구현을 맡긴 뒤 변경 사항과 테스트 결과를 확인합니다                               |
| **위험도가 큰 설계·변경(DB·권한·동시성)**   | 단일 모델의 사각지대       | Antigravity가 읽기 전용 샌드박스 Codex 감사를 자동 실행해 배포 전 결함을 잡습니다                                        |
| **같은 버그로 2번 연속 막혔을 때**          | 잘못된 가설에 갇히기 쉬움  | 2회 실패 시 자동 중단하고 Codex에 새로운 근본 원인 진단을 요청합니다                                                     |
| **서로 충돌하지 않는 두 작업(UI + 백엔드)** | 순차 처리                  | Antigravity가 UI를 다듬는 동안 백그라운드에서 Codex가 백엔드 구현·감사를 병렬 수행합니다                                 |

<a id="3가지-프로필-재설치-없이-즉시-전환"></a>

### 5가지 프로필 (재설치 없이 즉시 전환)

| 프로필                | 추천 대상                                                                                                                                    | 빠른 질문 (`ask`)  | 읽기 전용 감사 (`--readonly --restricted`)               | 일반 구현 / 테스트                                         | 복잡한 동시성 / 리팩토링               |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ | -------------------------------------------------------- | ---------------------------------------------------------- | -------------------------------------- |
| **`auto`** _(기본값)_ | **자동 균형 모드** (여유 시 최신 플래그십을 추론 단계별로 사용, 부족 시 `workhorse`로 자동 하향; Plus 사용자는 최초 설치 시 `eco` 선택 권장) | `flagship` / `low` | `flagship` / `high` (`tight` 시 `workhorse` / `medium`)  | 기계적인 변경은 AGY, 까다로운 로직은 `flagship` / `medium` | `flagship` / `high` (여유 시 `max`)    |
| **`eco`**             | **ChatGPT Plus / 할당량 절약 / `astra` 미지원**                                                                                              | `sol` / `low`      | `sol` / `medium` (핵심 보안/데이터는 `sol` / `high`)     | `sol` / `low` 또는 `medium`                                | `sol` / `high`                         |
| **`balanced`**        | **일상 개발** (정적 Sol 중심 균형 모드)                                                                                                      | `sol` / `low`      | `sol` / `high` (핵심 아키텍처/동시성은 `astra` / `high`) | `sol` / `medium`                                           | `sol` / `high` (또는 `astra` / `high`) |
| **`thorough`**        | **ChatGPT Pro / 높은 안정성 중시**                                                                                                           | `sol` / `low`      | `astra` / `high`                                         | `astra` / `medium`                                         | `astra` / `high`                       |
| **`astra`**           | 모든 위임 작업에 Astra 사용                                                                                                                  | `astra` / `low`    | `astra` / `high`                                         | 한정된 범위 `medium` / 여러 파일 `high`                    | `astra` / `max`                        |

`auto`는 위험도, 판단의 난이도, 작업의 복잡성을 우선합니다. 파일 수나 줄 수에는 기준을 두지 않습니다. 시각 디자인, 레이아웃, 문구, 문서, 2분 이내에 끝나는 사소한 수정과 요구사항 조율은 AGY가 맡습니다. 기계적인 변경이나 기존 패턴을 따르는 작업은 여러 파일에 걸쳐 있어도 AGY가 처리합니다. 독립적으로 구현할 수 있는 까다로운 로직이나 원인을 모르는 버그 수정은 파일 하나만 다루더라도 `flagship` / `medium`에 위임합니다. `conserve` 또는 `tight`에서는 `workhorse`를 사용합니다.

작업 배분은 `autopilot.balance`를 따릅니다. 할당량에 따른 일시 중지가 최우선입니다. 중지할 필요가 없고 `codex_only`이면 평소 AGY가 맡는 작업도 위임 가능한 범위에서 Codex에 맡깁니다. 독립 모듈이나 별도의 작업 트리에서 처리할 규모가 큰 비시각적 정형 작업은 `autopilot.offload_routine`이 참일 때만 위임합니다.

양쪽의 주간 할당량 갱신 주기에서 경과한 시간의 비율과 할당량 사용률의 차이(경과율 − 사용률)를 비교합니다. 5시간 한도가 빠듯하면 이를 우선하고 양쪽 모두 여유가 없으면 작업을 멈추고 사용자에게 확인합니다. `posture`와 `recommended`는 계속 Codex에만 적용됩니다.

기본 **`auto`** 모드는 Codex 할당량 소진 속도(`surplus` / `balanced` / `conserve` / `tight` / `exhausted`)와 `models_cache.json`의 의미 역할(`flagship` / `workhorse` / `light`)에 따라 모델을 선택하며, 새 모델 계열 출시나 모델 종료 등 구조적 변경 시에만 한 번 확인합니다(`agy-codex quota --ack <id>`로 확인 완료 처리). 설치할 때는 `agy-codex install --profile astra`를, 설치 후 전환할 때는 `agy-codex profile astra`를 사용하세요. `astra` 별칭은 `models_cache.json`을 따르며 `--model-map astra=corp/astra`로 고정할 수 있습니다. 별도 지정이 없으면 `astra`의 `send`는 `astra` / `high`, `ask`는 `astra` / `low`를 사용합니다. 캐시에 없는 추론 단계는 설치 시 모델이 지원하는 단계로 조정됩니다. 대규모 읽기 전용 감사와 복잡한 아키텍처 설계에는 사용자가 명시적으로 요청한 경우에만 `ultra`를 사용합니다.

### 한 턴만 Codex 속도 변경하기

사용자가 명시적으로 요청한 턴에만 속도를 지정하세요. Codex의 `send`, `ask`, `continue`, `fork`, `restart`에서 `--service-tier fast|standard|inherit`(MCP의 `service_tier`)를 사용할 수 있습니다. 예를 들어 `cospan send --to codex --service-tier fast --prompt "…"`로 빠른 모드를 요청합니다. 이 설정은 다음 턴에 이어지지 않으며 모델, 추론 수준, 저장된 기본값도 바꾸지 않습니다.

옵션을 생략하거나 `inherit`를 지정하면 Codex 자체 설정을 따릅니다. `--service-tier standard`는 `service_tier="default"`를 전달하므로 Codex CLI가 `"default"`를 지원해야 합니다. `fast`와 `flex`만 허용하는 이전 버전에서는 옵션을 생략하거나 `inherit`를 지정하세요. 빠른 모드의 사용 가능 여부와 사용량은 모델과 요금제에 따라 다릅니다.

---

## 개발자용: 아키텍처·안전성·비교

프런티어 모델은 단순 API 프록시가 아니라 네이티브 하네스(`Model × Harness`) 안에서 최고 성능을 냅니다.

| 방식                          |                비동기 백그라운드                |       기본 샌드박스 + 알림 억제       |  규칙 기반 자동 트리거   |         비용 / 모델 가드레일          | 세션 이어가기 (`continue`) |    패널 + 통계 점검    |
| ----------------------------- | :---------------------------------------------: | :-----------------------------------: | :----------------------: | :-----------------------------------: | :------------------------: | :--------------------: |
| 셸에서 직접 `codex exec`      |                  수동 스크립트                  |                 없음                  |           없음           |       고비용 기본값 오남용 위험       |     `--last` 충돌 위험     |          없음          |
| 동기 MCP 래퍼                 |               긴 작업 시 타임아웃               |             구현마다 다름             |           없음           |                 수동                  |           제한적           |          없음          |
| 업스트림 `cospan` (5×5 범용)  |                지원 (최대 120분)                |      선택 (기본 `unrestricted`)       |   수동 `/cospan-codex`   |               매번 지정               |            지원            |       사이드바만       |
| **`agy-codex` (AGY → Codex)** | **일반 작업 최대 120분, 장기 탐색 최대 12시간** | **지원 (`restricted` + `notify=[]`)** | **지원 (5-시그널 규칙)** | **지원 (프로필 4개 + `--model-map`)** | **지원 (정확한 `job-id`)** | **사이드바 + `stats`** |

### 아키텍처 개요

```text
  사용자 ──(자연스러운 대화)──▶ Antigravity (Gemini)
                                  │  요구사항, UI/UX 목표, 합격 기준 정리
                                  │  사용자와 설계안 비교 후 합의한 내용 구현
                                  │
                                  │  rules/AGENTS.md의 5가지 고ROI 신호로 자동 위임
                                  │  (비동기 cospan send / wait / continue / fork)
                                  ▼
                         로컬 OpenAI Codex CLI
                                  │  복잡한 설계는 먼저 Astra가 읽기 전용으로 검토
                                  │  샌드박스: 감사 read-only / 구현 workspace-write
                                  │  무소음 실행: -c notify=[] (~/.codex/config.toml 무변경)
                                  │  로컬 로그 격리: ~/.cospan/trajectories/ (0700)
                                  ▼
          Antigravity가 변경 사항, 테스트, 렌더링 결과 확인
                                  │
                                  ▼
        사용자에게 핵심 이미지, 설계별 장단점, 검증 결과 제시
```

<a id="4-시그널-자동-트리거-및-안전호환성-보장"></a>

### 5-시그널 자동 트리거 및 안전·호환성 보장

1. **고위험 검토** — 영속성, 동시성, 인증과 권한, 결제, 외부 API, 공통 핵심 모듈의 설계와 변경 사항은 `send --readonly --restricted`로 검토합니다.
2. **검증 가능한 구현** — `auto`에서는 앞서 설명한 위험도와 복잡성에 따라 작업을 나눕니다. 할당량이 충분할 때 여러 파일에 걸치거나 40줄 이상이라는 기준은 정적 프로필에만 적용합니다. 위임할 때는 대상 파일과 검증 명령을 명시합니다.
3. **원인 진단** — 같은 문제를 두 번 고치지 못하면 재현 명령과 실패한 두 가설을 첨부해 읽기 전용 진단을 요청합니다.
4. **병렬 실행** — `auto`에서는 담당 파일이 겹치지 않고 `autopilot.fanout`이 허용할 때만 병렬로 실행합니다.
5. **실험 검증** — `send --readonly --restricted`로 메모리 내 실험이나 퍼즈 테스트를 백그라운드에서 실행하고 재현 가능한 결과를 보고합니다. `auto`에서는 `flagship` / `high`를 사용합니다.

- **위임 한도** — 재작업이나 상호 검토는 최대 두 차례만 진행합니다. `auto`는 한 번의 쓰기 작업으로 구현과 자체 검증을 마칩니다. 일반 변경에는 읽기 전용 검토를 생략하며, 위험도가 높은 변경도 병합 전 P0/P1 문제만 최대 한 번 검토합니다. `--effort ultra`는 자동으로 실행하지 않으며 사용자가 명시적으로 요청할 때만 사용합니다. AGY는 위임 전에 소스 파일 전체를 미리 읽지 않고 `--stat`과 검증 요약으로 결과를 확인합니다.
- 긴 보고서는 `--readonly --restricted` 모드에서 요약에 이어 전문을 반환합니다. Cospan이 응답을 `<id>.result.md`에 저장합니다. 쓰기가 허용되면 지정된 임시 파일에 전문을 저장하고 요약과 파일 경로만 반환합니다.
- **정직한 한계 안내**: 트리거·프로필·2라운드 제한은 `rules/AGENTS.md`의 모델 유도 규칙이며 강제 과금 차단기가 아닙니다(종량제 API 사용자는 공급자 대시보드에서 예산 한도를 별도 설정하세요).
- **운영 안전 및 공존 보장**: `defaults.codex.permissions: "restricted"`와 `defaults.codex.effort`를 설정해 다른 Cospan 하네스에 영향을 주지 않음; 감사는 항상 `--readonly --restricted`; 규칙에 `node "<repo>/bin/cospan.mjs"`를 직접 내장해 `cospan` PATH 설정 불필요; Windows 단일 명령 `--wait` 및 PowerShell 5.1 UTF-16LE `--prompt-file` 자동 디코딩 지원; 미관리 업스트림 Cospan 플러그인과 공유 설정 보호; POSIX 로그 디렉터리 `0700` 권한 적용(이슈 제보 시 민감 경로/프롬프트 마스킹 권장).

---

## CLI 명령어 요약

_(Windows PowerShell 또는 `~/.local/bin`이 `PATH`에 없는 환경에서는 `agy-codex` 대신 `node "$HOME/.agy-codex/repo/bin/agy-codex.mjs"`를 사용하세요.)_

| 명령어                                                               | 설명                                                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `agy-codex install [옵션]`                                           | 슬림 AGY 플러그인, 규칙, Codex 전용 샌드박스/무소음 기본값, 모델 매핑, POSIX 심링크 설치 (`--profile`, `--model-map`, `--with-flow`, `--no-flow`, `--unrestricted`, `--restricted`, `--keep-notify`, `--silent-notify`, `--force`, `--no-bin-link`, `--bin-link`, `--json`)                                                                                                                                              |
| `agy-codex profile [auto\|eco\|balanced\|thorough\|astra]`           | 프로필 조회 및 전환 (관리형 `rules/AGENTS.md`와 Codex 기본 모델 및 추론 수준 동기화)                                                                                                                                                                                                                                                                                                                                     |
| `agy-codex doctor [--check] [--ping] [--quota] [--offline] [--json]` | Node, `codex` 호환성, 플러그인과 규칙 준비 상태, 로컬 `models_cache.json`, `config.toml`(`model_provider`·`OPENAI_API_KEY` 여부), 충돌 라우터를 확인하고 플러그인 업데이트 상태를 표시합니다. `--check`는 호환성 또는 준비 상태 확인에 실패하면 0이 아닌 종료 코드를 반환합니다. `--offline`으로 네트워크 확인과 ping을 건너뜁니다. `--quota`를 추가하면 할당량 요약이 표시되며 `--check` 결과에는 영향을 주지 않습니다. |
| `agy-codex quota [--offline] [--json] [--ack <id>]`                  | AGY와 Codex의 남은 할당량, 초기화 시각, 소진 속도, 모델 역할과 배분 권장 사항을 표시합니다. 오프라인이거나 Codex 조회가 실패하면 세션 기록을 사용합니다. 초기화 크레딧은 실시간 조회 시에만 표시됩니다. `--ack <id>`로 일회성 알림을 확인 처리합니다.                                                                                                                                                                    |
| `agy-codex stats [--days N] [--workspace 경로]`                      | `~/.cospan/trajectories/`에 보관된 Codex 백그라운드 작업(워크스페이스당 최근 50건) 오프라인 0토큰 집계                                                                                                                                                                                                                                                                                                                   |
| `agy-codex upgrade`                                                  | “agy-codex 업데이트해줘”라고 요청하면 변경 사항이 없는 Git 작업 트리에서 `git pull --ff-only`를 실행하고 저장된 프로필과 설정으로 다시 설치합니다.                                                                                                                                                                                                                                                                       |
| `agy-codex uninstall [--purge-config]`                               | `agy-codex` 관리 플러그인과 심링크만 안전 삭제 (업스트림 설치·공유 설정·`trajectories/` 보호)                                                                                                                                                                                                                                                                                                                            |

```text
agy-codex quota [--refresh] [--codex-only] [--agy-group gemini|3p] [--offline] [--json] [--ack <id>]
```

`quota`와 `doctor --quota`는 `agy usage --json`을 사용합니다. 모델 토큰을 쓰지 않으며 콜드 스타트에 약 13초가 걸립니다. 기본 양방향 밸런싱은 로컬 **Codex(ChatGPT 구독)**와 Antigravity의 **Gemini** 할당량만 비교합니다. `--agy-group 3p`는 로컬 Codex와 별개인 Antigravity 내부 Claude/3P 할당량을 읽기 전용으로 확인하는 옵션이며, `agy-codex`는 로컬 `codex` CLI만 호출하고 사용자의 명시적 지시 없이는 AGY 내부 Claude 할당량을 자동으로 호출하거나 전환하지 않습니다. 민감한 정보를 제거한 데이터는 로컬 `$COSPAN_HOME/agy-quota-cache.json`에 10분간 캐시되며 각 한도가 초기화될 때 해당 데이터가 만료됩니다. 만료된 주간 데이터는 비교에서 제외합니다. 갱신에 실패하거나 오프라인일 때도 캐시 저장 후 10분 이내에 다른 한도의 `tight` 또는 `exhausted` 상태가 여전히 유효하면 해당 쪽에 배정하는 작업량을 계속 제한합니다. `--refresh`로 다시 조회하거나 `--codex-only`로 AGY를 건너뜁니다. 오프라인 모드와 하트비트는 AGY 캐시만 사용합니다. AGY 데이터를 얻지 못하면 Codex 소진 속도만으로 판단합니다.

런타임 명령(`send`, `ask`, `wait`, `continue`, `fork`, `observe`, `result`, `cancel`, `restart`, `status`, `config`, `flow`)도 동일하게 사용할 수 있으며, `cospan-flow` 워크플로가 필요하면 설치 시 `--with-flow`를 추가하세요.

**Codex 작업과 대화형 세션 인계**

- **설계 비교**. 복잡한 아키텍처, 동시성, 알고리즘, 3D·물리 시뮬레이션, 대규모 리팩토링에서는 AGY가 설계를 확정하기 전에 Astra에 `send --readonly --restricted --to codex --model astra`로 코드 조사와 설계안별 장단점 비교를 맡깁니다. `eco`에서는 Sol을 사용합니다. 사용자와 합의하면 `continue --id <job-id> --writable --restricted`로 같은 세션에서 구현합니다. `--writable`을 생략하면 읽기 전용 상태가 유지됩니다.
- **여러 설계안 병렬 비교(Best-of-N)**. 완료된 동일한 Codex 검토 작업에서 각 설계안에 대해 `cospan fork --id <job-id> --writable --restricted --worktree --prompt "<설계안>"`을 실행합니다. 각 스레드는 기존 맥락을 이어받으며 독립된 ID를 갖습니다. 캐시 적중률은 달라질 수 있습니다. 후속 작업에는 각 하위 작업 ID를 사용하고 순차 실행 시에만 `--last --to codex`를 사용하세요.
- **변경 사항 격리**. Git 저장소에서 쓰기 가능한 `send`, `continue`, `fork`에 `--worktree`를 추가하면 Codex가 관리하는 Git 작업 트리에 변경 사항이 저장됩니다. 해당 위치에서 차이를 검토하고 테스트하세요. `restart`는 원래 옵션을 재사용하며 분기 작업은 같은 상위 세션에서 다시 분기합니다.
- **참조 이미지**. `send`, `continue`, `fork`, `ask`에서 원본마다 `--image <path>`를 한 번씩 지정합니다. 예를 들어 `--image front.png --image side.png`로 두 장을 첨부합니다. `continue`는 이번에 지정한 파일만 첨부하고 `restart`는 원래 경로와 권한을 재사용합니다.
- **창의적 탐색**. 새 작업은 `send --restricted --creative`(별칭 `--goal-only`, `--raw`와 함께 사용 불가)로 시작합니다. 읽기 전용 검토에서 제안한 설계를 사용자가 승인하면 `cospan fork --id <job-id> --writable --restricted --creative --prompt "<사용자 요청 원문>"` 명령으로 검토 세션에서 분기해 구현하거나 렌더링합니다. 사용자의 요청을 원문 그대로 전달합니다. 원본 이미지, 사용자가 제시한 합격 기준, 객관적인 환경 정보만 추가합니다. 설계와 파일 구조는 Astra에 맡기고 렌더링과 비교, 수정을 반복하도록 합니다. AGY는 `read_file` 등으로 실제 렌더링 결과, 스크린샷, 차트, UI 미리 보기와 설계 비교 자료를 직접 확인한 후 핵심 이미지와 Astra가 제시한 장단점을 사용자에게 보여 줍니다.
- **샌드박스**. `--restricted`를 유지하세요. Codex의 `ask`는 항상 읽기 전용이며 `--image`를 지원하지만 `--add-dir`와 `--allow-network`는 허용하지 않습니다. 작업 공간 밖에 쓰도록 승인받은 경우 쓰기 가능한 `send`에서 디렉터리마다 `--add-dir <dir>`를 지정하세요. 나중에 디렉터리를 추가하려면 `send`로 새 작업을 시작하세요. 네트워크가 필요할 때만 쓰기 가능한 `send`, `continue` 또는 `fork`에 `--allow-network`를 지정하세요. 두 권한 모두 `--readonly`와 함께 쓸 수 없습니다.
- **Guardian 자동 심사**. `approval_policy="never"`가 Blender, GPU 도구, Playwright 사용을 막는 경우 쓰기 가능한 최초 Codex `send`에 `--approve-for-me`를 추가하세요. Guardian은 `workspace-write`에서 요청을 자동 심사하며 거절할 수도 있습니다. 기본값이 무제한이어도 제한 모드가 적용되며 `--readonly`, `--unrestricted`와 함께 쓸 수 없습니다. `restart`만 이 옵션을 재사용합니다.
- **시간 제한**. 일반 작업은 기본 60m, 최대 120m입니다. 사용자가 장기 탐색을 명시적으로 요청하고 모델이 지원하는 경우에만 매번 `send`, `continue` 또는 `fork`에 `--effort persistent --timeout 4h`를 지정합니다. 기본 4h, 최대 12h입니다.
- **인계 시점**. 여러 생태계와 개인 도구 연동, 병렬 작업, 상호 반론 검토, 할당량과 통계 관리에는 Antigravity + Cospan을 사용합니다. 단일 시각 디자인·3D·게임 프로젝트에서 실행 도중 실시간 방향 조정, 네이티브 `computer_use` 또는 GPU GUI 조작이 필요하거나 `persistent` 작업이 여러 시간 이어질 때는 AGY가 먼저 네이티브 Codex App이나 `codex` TUI를 권합니다. 세션에 배경 정보와 자료를 준비한 다음 인계할 수도 있습니다.
- **직접 인계**. 세션 ID가 발급되면 작업 중에도 사이드바의 ‘Copy codex resume’를 눌러 명령을 복사할 수 있습니다. 동시 쓰기를 피하려면 작업이 끝나거나 일시 중지될 때까지 기다리거나 `cospan cancel <job-id>`로 취소한 뒤 작업이 멈췄는지 확인하세요. 그런 다음 터미널에서 `codex resume <id>`를 실행하세요. `cospan status <job-id> --json`과 `observe`의 `resume_command`에서도 같은 명령을 확인할 수 있습니다.

`agy-codex stats --days 7 --include-codex-sessions`는 `$CODEX_HOME/sessions`도 검사합니다. 기본 경로는 `~/.codex/sessions`이며 `--codex-sessions-dir <경로>`로 변경할 수 있습니다. 일치하는 Cospan 스레드가 없는 `codex exec`는 직접 실행으로 의심되는 항목입니다. 작업 기록을 삭제한 경우에도 표시될 수 있습니다. 하위 에이전트는 기타 세션으로 각각 집계합니다. 이어서 실행한 작업은 세션 누적값과 대조하고 카운터가 초기화되기 전의 사용량도 합산합니다. 세션 기록이 없으면 이어서 실행할 때 감소하지 않은 카운터를 누적값으로 간주합니다. 기간은 시작 시각을 기준으로 정합니다. `--json`의 `codex_sessions`에서 건너뛴 압축 파일 수와 스레드 ID가 없는 사용량도 확인할 수 있습니다.

`doctor`는 모델 지원 종료, 같은 등급의 새 모델, 하위 에이전트의 버전 차이, 패키지 업데이트와 설치된 플러그인의 버전 불일치를 알려 줍니다. `--offline`은 네트워크 확인을 건너뜁니다. 고정하지 않은 별칭은 `models_cache.json`에서 사용 가능한 같은 계열의 최신 모델을 따릅니다. 매핑이나 기본값을 `auto`로 지정하면 자동 선택으로 돌아갑니다. 고정 표시가 없는 이전 전역 기본값은 자동으로 이전됩니다. 이전 모델을 고정하려면 `agy-codex install --model-map astra=<slug>`를 실행하세요. 추론 수준도 캐시에 맞춰 갱신됩니다. 일반 `send` 작업에는 `--model astra --effort persistent`를 사용하지 마세요.

---

## 자주 묻는 질문 (FAQ)

- **ChatGPT Plus, OpenAI API 키, 사내 프록시(`model_provider`)에서도 쓸 수 있나요?**
  네. `astra`가 없는 Plus 계정은 `agy-codex profile eco`를 권장하며, API/프록시 커스텀 모델은 `agy-codex install --model-map sol=<빠른모델>,astra=<상위모델>`로 한 번에 매핑할 수 있습니다.
- **`~/.codex/config.toml`을 수정하나요?**
  절대 수정하지 않습니다.
- **이미 업스트림 `cospan`을 Claude Code나 DSH와 함께 쓰고 있다면?**
  `agy-codex install`이 미관리 업스트림 플러그인을 감지해 안전하게 중단합니다. Codex 전용 번들로 교체할 때만 `--force`를 사용하거나, 다른 스킬을 유지하려면 `node "<repo>/bin/cospan.mjs" install --host agy --restricted --with-agy-rule`을 실행하세요.

---

## 크레딧 및 라이선스

- Keli Wen의 **[keli-wen/cospan](https://github.com/keli-wen/cospan)**(MIT)을 기반으로 구축되었습니다.
- [MIT License](LICENSE)로 배포됩니다. 최소 차이 아키텍처와 업스트림 동기화 방법은 [CUSTOMIZATIONS.md](CUSTOMIZATIONS.md)를 참고하세요.
