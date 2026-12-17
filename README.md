# usage-guard

Claude Code의 5시간·주간 사용량을 지켜보는 mod입니다.
- 사용량이 정한 비율에 닿으면 세션에 "정리하고 멈춰라"라고 알립니다.
- 작업 중에 멈췄다면, 사용량이 초기화된 뒤 작업을 다시 시작하게 합니다.

모델이 `get_usage`로 주기적으로 확인할 필요가 없습니다. 앱이 사용량이 바뀔 때마다(`session.measure`) 수치를 mod에 넘겨 주기 때문입니다. 그래서 확인하는 데 토큰이 들지 않습니다.

- 버전: 0.6.1 (바뀐 내용: [CHANGELOG.md](CHANGELOG.md))
- 필요한 것: Claude Code 2.1.335 이상(mod 기능), 구독 플랜(Pro·Max·Team 등). API 키로 쓰면 사용량 수치가 없어서 아무것도 하지 않습니다.

---

## 1. 무엇을 하나

| 상황 | 동작 |
| --- | --- |
| 경고 기준에 닿음 (기본: 5시간 90%, 주간 98%) | 화면 알림과 상태 표시줄에 `⚠ 사용량 경고 · 5시간 91% (기준 90%) · 큰 작업 막힘`처럼 띄우고, 세션에 `[usage-guard] … 정리한 뒤 멈춰라` 메모를 넣습니다. 새 에이전트·워크플로·새 세션은 막습니다. 이미 돌고 있는 에이전트·워크플로도 도구를 막아, 지금까지 한 것을 보고하고 끝내게 합니다(결과를 돌려주는 도구는 열어 둡니다). 워크플로 스크립트가 남은 단계에서 새 에이전트를 띄우는 것도 막습니다. |
| 추가 사용량 차단 기준에 닿음 (기본: 99%) | 진행 중인 턴을 끊고 모든 도구 호출을 막습니다. 유료 추가 사용량으로 넘어가지 않게 하는 안전장치입니다. 99%와 100% 중 고르는 법은 [3. 설정 바꾸기](#3-설정-바꾸기)에 있습니다. |
| 사용량 창이 초기화됨 | 작업 중에 멈췄던 경우에만, 초기화 시각 + 3분에 "재개 문서를 확인하고 남은 작업을 이어가라" 프롬프트를 보냅니다. 막았던 도구도 이때 풀립니다. |

명령:

- `/usage-guard`: 창마다 사용량 막대·비율, 경고/차단 기준, 초기화 시각(남은 시간)을 보여 주고(앱에서는 테마 색 초록·노랑·빨강 막대로, 그릴 수 없는 곳에서는 글 표로), 켜짐·경고·추가 사용량 차단·꺼짐 상태와 재시작 예약, 설정을 함께 보여 줍니다.
- `/usage-guard off`: 이 세션에서 감시와 재시작 예약을 모두 멈춥니다. "더 작업하라"고 할 때 씁니다.
- `/usage-guard on`: 감시를 다시 켭니다.
- `/usage-guard cancel`: 재시작 예약만 지웁니다.
- `/usage-guard block 99` / `/usage-guard block 100`: 추가 사용량 차단 기준을 고릅니다. 앱에서는 `/usage-guard` 화면의 "추가 사용량 차단" 카드에 있는 버튼으로도 고를 수 있습니다.
- `/usage-guard update`: GitHub에서 새 버전을 받습니다. 받은 뒤 `/reload-plugins`를 입력하면 적용됩니다. 설치된 폴더를 git으로 받았을 때만 됩니다(4장).

알아 둘 점:

- 사용량 수치는 1%p 단위로 들어옵니다. 그래서 기준을 조금 넘긴 뒤에 알릴 수 있습니다.
- 쉬고 있을 때 기준을 넘으면 재시작을 예약하지 않습니다. 다만 메인 세션은 쉬어도 백그라운드 에이전트·워크플로가 최근 2분 안에 일했으면 작업 중으로 보고 예약합니다.
- 세션에 넣는 메모는 그 세션의 다음 턴에 읽힙니다. 백그라운드 워크플로를 기다리며 쉬는 동안에는 워크플로가 끝나야 읽히므로, 경고 때 돌고 있는 에이전트를 막아 빨리 끝나게 합니다.
- 재시작은 앱이 켜져 있고 PC가 깨어 있을 때만 일어납니다. 꺼져 있었다면 다음에 그 세션이 다시 로드될 때 보냅니다.
- 여러 창이 함께 걸리면 가장 늦게 초기화되는 창에 맞춰 재시작합니다(예: 주간).

---

## 2. 다른 PC에 설치하기

### 2-1. 파일 받기

**방법 1: git으로 받기 (권장).** 나중에 `git pull` 한 줄로 업데이트할 수 있습니다(4장). 저장소가 공개라 GitHub 로그인은 필요 없습니다.

```powershell
git clone https://github.com/cys2516/claude-usage-guard.git "$env:USERPROFILE\.claude\local-plugins\usage-guard"
```

**방법 2: 폴더 옮기기.** git이 없으면 이 `usage-guard` 폴더 전체(또는 그 zip)를 새 PC로 옮깁니다. USB, 클라우드 드라이브, 메일 무엇이든 됩니다.

어느 방법이든 아래 위치에 둡니다. 다른 곳에 두어도 동작은 하지만, 이 위치를 권장합니다.

```
%USERPROFILE%\.claude\local-plugins\usage-guard\
    .claude-plugin\plugin.json
    .claude-plugin\marketplace.json
    hooks\register.ts
    install.ps1
    ...
```

> ⚠ 이 폴더 자체가 로컬 마켓플레이스로 등록됩니다. 설치한 뒤에 **지우거나 옮기지 마세요.**
> 옮겨야 한다면 제거(4장)하고 새 위치에서 다시 설치합니다.

zip으로 옮겼다면 PowerShell에서 이렇게 풉니다(zip 안에 `usage-guard` 폴더가 들어 있는 경우, 파일 이름은 받은 것에 맞춥니다).

```powershell
Expand-Archive -Path "$HOME\Downloads\usage-guard.zip" -DestinationPath "$env:USERPROFILE\.claude\local-plugins" -Force
```

### 2-2. 설치 (방법 A: 스크립트, 권장)

`claude` CLI가 PATH에 있어야 합니다. PowerShell에서 `claude --version`이 동작하는지 먼저 확인하세요.

```powershell
cd "$env:USERPROFILE\.claude\local-plugins\usage-guard"
```

```powershell
powershell -ExecutionPolicy Bypass -File .\install.ps1 -AddClaudeMd
```

스크립트가 하는 일:

1. 이 폴더를 로컬 마켓플레이스 `local-mods`로 등록합니다. 이미 있으면 갱신합니다.
2. `usage-guard@local-mods`를 사용자 범위로 설치합니다. 이미 있으면 업데이트합니다.
3. 설정값 중 비어 있는 것만 기본값으로 채웁니다. 이미 정한 값은 그대로 둡니다.
4. (`-AddClaudeMd`를 붙였을 때만) `%USERPROFILE%\.claude\CLAUDE.md`에 사용량 규칙(`claude-md-snippet.md`)을 덧붙입니다.
   - 기존 파일은 `CLAUDE.md.bak`으로 백업합니다.
   - 이미 usage-guard 규칙이 있으면 건너뜁니다.

`-AddClaudeMd`를 빼면 mod만 설치합니다. 그 PC의 CLAUDE.md를 직접 관리하고 싶을 때 쓰세요.

### 2-3. 설치 (방법 B: 명령을 직접)

```powershell
claude plugin marketplace add "$env:USERPROFILE\.claude\local-plugins\usage-guard"
```

```powershell
claude plugin install usage-guard@local-mods --scope user
```

설정값은 파일로 넘깁니다. Windows PowerShell 5.1에서 `'…' | claude …`처럼 파이프로 넘기면 claude가 JSON으로 읽지 못합니다.

```powershell
Set-Content "$env:TEMP\ug.json" '{"fiveHourPercent":"90","weeklyPercent":"98","hardStopPercent":"99","blockHeavyTools":"true","autoResume":"true","resumeDelayMinutes":"3"}' -Encoding ascii
```

```powershell
cmd /c "claude plugin configure usage-guard@local-mods --values-stdin < %TEMP%\ug.json"
```

그다음 `claude-md-snippet.md`의 내용을 `%USERPROFILE%\.claude\CLAUDE.md`에 붙여 넣습니다.

### 2-4. 설치 (방법 C: CLI 없이 데스크톱 앱만)

1. Claude 데스크톱 앱의 Code 탭에서 메시지 입력창 옆의 **+** 를 누르고 **Plugins**를 엽니다.
2. **Add marketplace**에 폴더 경로(`C:\Users\<사용자>\.claude\local-plugins\usage-guard`)를 넣습니다.
3. 목록에서 **usage-guard**를 **Add plugin** 합니다.
4. `claude-md-snippet.md`의 내용을 `%USERPROFILE%\.claude\CLAUDE.md`에 붙여 넣습니다.

### 2-5. 확인

1. Claude 앱(또는 `claude`)을 **다시 시작**합니다.
2. 새 세션에서 `/usage-guard`를 입력합니다. `usage-guard · 🟢 켜짐`과 5시간·주간 표가 나오면 설치된 것입니다.
3. 첫 응답을 받기 전에는 표에 `수치 없음`, 아래에 `아직 사용량 수치를 받지 못했습니다.`라고 나옵니다. 정상입니다.

```powershell
claude plugin list
```

목록에 `usage-guard@local-mods`, `Status: ✔ enabled`가 보여야 합니다.

---

## 3. 설정 바꾸기

| 키 | 기본값 | 뜻 |
| --- | --- | --- |
| `fiveHourPercent` | 90 | 5시간 사용량 경고 기준(%) |
| `weeklyPercent` | 98 | 주간 사용량 경고 기준(%). 모델별 주간 한도에도 같이 적용됩니다 |
| `hardStopPercent` | 99 | 추가 사용량 차단 기준(%). 99와 100 중 고르는 법은 아래에 있습니다. 0이면 끕니다 |
| `blockHeavyTools` | true | 경고 뒤 에이전트·워크플로·새 세션 막기 |
| `autoResume` | true | 초기화 뒤 자동 재시작 |
| `resumeDelayMinutes` | 3 | 초기화 시각에서 몇 분 뒤에 재시작할지 |

값을 바꾸는 방법은 둘 중 하나입니다. 바꾼 뒤에는 앱을 다시 시작해야 적용됩니다.

- Claude Code에서 `/plugin configure usage-guard@local-mods`를 실행합니다.
- 아래처럼 바꿀 키만 파일로 넘깁니다(넘기지 않은 키는 그대로 유지).

```powershell
Set-Content "$env:TEMP\ug.json" '{"fiveHourPercent":"85"}' -Encoding ascii
```

```powershell
cmd /c "claude plugin configure usage-guard@local-mods --values-stdin < %TEMP%\ug.json"
```

### 추가 사용량 차단: 99%와 100% 고르기

추가 사용량(extra usage)이 켜진 계정은 한도(100%)에 닿아도 멈추지 않고 유료로 계속 씁니다. `hardStopPercent`는 그 전에 턴을 끊고 모든 도구 호출을 막습니다.
다만 mod는 응답을 받은 뒤에야 사용량을 알 수 있습니다. 그래서 기준을 넘긴 마지막 응답 하나만큼 늦게 알아챕니다.

| 값 | 이럴 때 고릅니다 | 어떻게 되나 |
| --- | --- | --- |
| `99` (기본) | 추가 사용량이 조금도 나가면 안 될 때 | 1%를 남기고 막습니다. 마지막 응답 하나가 1%를 넘게 쓰지 않는 한 추가 사용량이 나가지 않습니다. |
| `100` | 한도를 끝까지 쓰고 싶을 때 | 한도에 닿는 순간 막습니다. 마지막 응답 하나만큼은 추가 사용량으로 나갈 수 있습니다(보통 적은 양). |
| `0` | 추가 사용량을 꺼 둔 계정 | 차단을 끕니다. 한도에 닿으면 Claude Code가 스스로 멈추므로 잃는 것이 거의 없습니다. |

경고 기준(5시간·주간)은 이 값보다 낮게 둡니다. 경고에서 차단까지의 차이가 "정리"(커밋, 재개 문서)에 쓸 여유입니다.

99와 100은 `/usage-guard` 화면의 "추가 사용량 차단" 카드에서 버튼으로 바로 고를 수 있습니다. 버튼을 그릴 수 없는 곳에서는 `/usage-guard block 99` 또는 `/usage-guard block 100`을 씁니다. 고른 값은 설정에 저장되어 다음 세션에도 남습니다. 0(끄기)은 위의 설정 방법으로 바꿉니다.

---

## 4. 업데이트와 제거

**업데이트 (쉬운 방법): `/usage-guard update`**

Claude Code에서 `/usage-guard update`를 입력합니다. 0.5.0부터 쓸 수 있습니다.

1. 설치된 폴더에서 `git pull --ff-only`로 새 버전을 받습니다.
2. 받은 결과를 보여 줍니다. 예: `usage-guard 업데이트: 0.4.1 → 0.5.0`과 받은 커밋 목록. 새것이 없으면 `이미 최신입니다`라고 나옵니다.
3. `/reload-plugins`를 입력하면 새 버전이 적용됩니다. 데스크톱 앱은 플러그인이 `/reload-plugins`를 대신 실행하는 것을 막기 때문에, 이 단계는 직접 합니다.

알아 둘 점:

- **git으로 받은 폴더에서만 됩니다.** 폴더에 `.git`이 없으면(zip으로 옮긴 경우) 아래 "손으로 업데이트"로 한 번 git으로 받아 두면, 그다음부터 이 명령을 쓸 수 있습니다.
- **0.4.x 이하에서는 처음 한 번은 손으로 받습니다.** 그 버전에는 이 명령이 없기 때문입니다.
- **폴더에 직접 고친 파일이 있으면 받지 않고 멈춥니다.** 고친 내용을 덮어쓰지 않으려는 것입니다. 고친 파일 목록이 나오니, 되돌리거나 커밋한 뒤 다시 실행합니다.
- **`/reload-plugins`로 다시 불러오면 이 세션의 `/usage-guard off` 상태가 풀립니다.** 재시작 예약은 남습니다.
- `install.ps1`은 다시 돌리지 않습니다. 플러그인을 폴더에서 바로 읽으므로 새 파일만 받으면 됩니다. 새 버전에 새 설정이 생겨도 값을 정하지 않은 동안은 기본값으로 동작합니다.

**업데이트 (손으로):**

1. 새 파일을 받습니다.
   - **git으로 받았다면**(폴더에 `.git`이 있으면):

     ```powershell
     git -C "$env:USERPROFILE\.claude\local-plugins\usage-guard" pull
     ```

   - **폴더를 옮겨 설치했다면:** 옛 폴더는 이름을 바꿔 백업으로 두고, 같은 위치에 git으로 새로 받습니다. 마켓플레이스가 이 경로로 등록되어 있어서 위치가 같아야 합니다. 다음부터는 `git pull`만 하면 됩니다.

     ```powershell
     Rename-Item "$env:USERPROFILE\.claude\local-plugins\usage-guard" usage-guard-old
     ```

     ```powershell
     git clone https://github.com/cys2516/claude-usage-guard.git "$env:USERPROFILE\.claude\local-plugins\usage-guard"
     ```

     git이 없으면 새 버전 파일로 폴더 내용을 덮어씁니다.

2. `install.ps1`을 다시 실행합니다. `-AddClaudeMd`는 붙이지 않아도 됩니다.

   ```powershell
   powershell -ExecutionPolicy Bypass -File "$env:USERPROFILE\.claude\local-plugins\usage-guard\install.ps1"
   ```

3. 앱을 다시 시작하고 `/usage-guard`로 확인합니다.

업데이트해도 그대로인 것:

- **설정값:** 스크립트는 비어 있는 값만 채웁니다. 기본값이 바뀌어도 이미 정한 값은 바뀌지 않습니다. 새 값을 쓰려면 3장처럼 직접 바꿉니다.
- **CLAUDE.md:** 이미 usage-guard 규칙이 있으면 건너뜁니다. 기준 %를 바꿨다면 CLAUDE.md의 사용량 관리 부분도 직접 고칩니다.

**제거:**

```powershell
claude plugin uninstall usage-guard@local-mods
```

```powershell
claude plugin marketplace remove local-mods
```

그다음 CLAUDE.md에서 usage-guard 관련 줄을 지웁니다. 지우지 않으면 Claude가 `[usage-guard]` 알림만 기다리고 사용량을 직접 확인하지 않습니다.

---

## 5. 문제 해결

| 증상 | 확인할 것 |
| --- | --- |
| `/usage-guard` 명령이 없음 | 앱을 다시 시작했는지 확인합니다. `claude plugin list`에서 enabled인지 봅니다. 세션 기록에 mod 로드 실패 줄이 있는지도 봅니다. |
| `claude`를 찾을 수 없음 | CLI를 설치하거나 방법 C(데스크톱 앱)로 설치합니다. |
| 스크립트 실행이 막힘 | `-ExecutionPolicy Bypass`로 실행했는지 확인합니다. 받은 zip이면 파일 속성에서 "차단 해제"를 하거나 `Unblock-File .\install.ps1`을 실행합니다. |
| 알림이 오지 않음 | API 키나 게이트웨이로 쓰고 있으면 사용량 수치가 없습니다. `/usage-guard` 표에 비율이 나오는지(`수치 없음`이 아닌지) 확인합니다. |
| 재시작이 오지 않음 | `/usage-guard`에서 재시작 예약을 확인합니다. 쉬고 있을 때 걸렸으면 예약하지 않습니다. 앱이 꺼져 있거나 PC가 절전 중이면 재시작이 늦어집니다. |

---

## 6. 파일 구성

| 파일 | 내용 |
| --- | --- |
| `.claude-plugin/plugin.json` | mod 정보와 설정 항목(userConfig) |
| `.claude-plugin/marketplace.json` | 이 폴더를 로컬 마켓플레이스 `local-mods`로 만듭니다 |
| `hooks/hooks.json`, `hooks/register.ts` | mod 본체 |
| `types/index.d.ts` | 재시작 예약을 담는 상태의 타입 |
| `tests/usage-guard.test.ts` | 동작 테스트. `claude plugin test .` 로 실행합니다 |
| `tests/ui.test.ts` | 화면(표·상태 표시줄·알림) 테스트. 출력 예시도 찍어 줍니다 |
| `tests/update.test.ts` | `/usage-guard update` 테스트. git은 흉내 내므로 진짜 폴더나 네트워크에 닿지 않습니다 |
| `install.ps1` | 설치/업데이트 스크립트 |
| `claude-md-snippet.md` | CLAUDE.md에 넣을 사용량 규칙 |
| `CHANGELOG.md` | 버전 히스토리 |
