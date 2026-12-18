# Claude Code skills

개인 Claude Code 스킬 묶음. Claude Code 플러그인(`jarvis-skills`)으로 설치한다.

## 설치

Claude Code 안에서:
```
/plugin marketplace add call1945-co/claude-skills
/plugin install jarvis-skills@jarvis
```
또는 터미널에서 `claude plugin marketplace add call1945-co/claude-skills` → `claude plugin install jarvis-skills@jarvis`.

- 비공개 저장소라 GitHub 자격증명(gh 로그인 등)이 있어야 받아진다.
- 업데이트: `/plugin marketplace update jarvis` 후 `/plugin` 에서 업데이트. 스킬을 고치면 `.claude-plugin/` 두 파일의 `version` 을 올린다.

## 스킬

| 스킬 | 하는 일 |
|:--|:--|
| `comment-check` | 코드 주석이 짧고 자연스러운 한국어인지, 코드에 없는 이유만 말하는지 검사하고 줄인 문장을 제안한다 |
| `feature-flow` | git worktree 로 feature 브랜치를 따로 떠서 개발하고, develop 따라가기·MR/PR·머지 후 정리·hotfix 까지 GitLab Flow 로 진행한다 |
| `hexagonal-architecture` | 헥사고날 멀티모듈 Java/Spring 백엔드의 의존 방향·Red Line·패키지·Port/UseCase 명명·층별 규칙 |
| `isms-compliance` | ISMS-P 기준 개인정보 암호화(봉투암호화·HMAC 검색 해시)·접속기록·계정/세션 통제·데이터 권한 범위 |
| `redline-audit` | 저장소 전체에서 Red Line 위반 후보를 스크립트로 찾고 하나씩 판정해 확정 목록을 만든다 |
| `dev-review` | MR 전 셀프 리뷰: 기계 점검(pre_mr_check) → 새 맥락 AI 리뷰 → 지적 검증 → MR 본문 요약 |
| `mr-review` | 리드가 남의 MR/PR 을 리뷰: worktree 재점검 → 영역 간 영향·보호 영역·보안 중심 리뷰 → 판정 제안 |

플러그인 스킬은 이름 앞에 플러그인 이름이 붙는다: `/jarvis-skills:comment-check`, `/jarvis-skills:feature-flow`. "주석 검사해줘", "브랜치 따서 개발해" 처럼 말해도 불러온다.
프로젝트에 같은 일을 하는 전용 스킬이 있으면 그쪽을 따른다(각 스킬 description 에 적혀 있다).

### comment-check

- 스크립트만 쓸 때(Python 3, 표준 라이브러리만):
  ```
  python skills/comment-check/scripts/check_comments.py <파일·폴더 ...>
  python skills/comment-check/scripts/check_comments.py --diff origin/main   # 바뀐 줄의 주석만
  ```
  사유: `LEN` 50자 초과 · `LINES` 4줄 이상 · `STACK` `—`·`( )` 겹침 · `HIST` MR 번호·날짜·결정자 · `TONE` 번역투

### feature-flow

- 기본값: `develop` → `staging` → `main`, 브랜치 `feature/{담당}-{기능}`, worktree `<루트>/.worktrees/`. 프로젝트 `CLAUDE.md` 에 다른 값이 있으면 그것을 따른다.

### redline-audit · dev-review · mr-review

- 프로젝트 값은 프로젝트 루트 `.claude/review-rules.json` 에 둔다(층 경로, 패키지, 금지 테이블, 프론트 규칙, 프로젝트 정규식 규칙, 빌드 명령). 키와 예시: `skills/redline-audit/references/review-rules.md`. 없으면 기본값으로 돈다.
- 스크립트만 쓸 때(Python 3, 표준 라이브러리만):
  ```
  python skills/redline-audit/scripts/redline_audit.py <백엔드> <프론트> [--diff origin/develop]
  python skills/dev-review/scripts/pre_mr_check.py <저장소> [--base origin/develop] [--test] [--no-build]
  ```
  `pre_mr_check.py` 는 `redline_audit.py` 를 불러 쓰므로 두 폴더를 함께 둔다.

## 상태줄 (J.A.R.V.I.S. Vitals)

플러그인과 따로 쓰는 Claude Code 상태줄 스크립트(`statusline/`, Node.js, 외부 패키지 없음).

```
JARVIS │ 모델 · 추론 강도 │ Turn · tok/s │ ctx 사용률 │ Cache 남은 시간 │ 5h/7d 한도 │ $비용 │ 폴더 ⎇ 브랜치 │ WT worktree ⎇ 브랜치 ●↑↓ │ MR 머지 대기
```

| 칸 | 뜻 |
|:--|:--|
| 모델 · 추론 강도 | xhigh 노랑, max 굵은 노랑, low·medium 흐림, 생각 끄면 `think off` |
| Turn · tok/s | 보낸 메시지 수, 마지막 응답 출력 속도(첫 토큰 대기 포함 근사치) |
| ctx | 컨텍스트 사용률과 전체 크기 |
| Cache | 프롬프트 캐시 만료까지 남은 시간. 20분 이하 노랑, 10분 이하 빨강. 1시간 캐시면 10분·5분 전에 Windows 알림(`notify.ps1`) |
| 5h / 7d | 사용 한도 사용률과 초기화까지 남은 시간 |
| 폴더 ⎇ 브랜치 | 세션 폴더의 브랜치. 환경 브랜치(`envBranches`)는 빨강 |
| WT | 최근 도구 호출에 나온 `.worktrees/<이름>`. ● 미커밋 파일, ↑ 미푸시 커밋(`↑?` upstream 없음), ↓ `origin/<baseBranch>` 보다 뒤처짐(마지막 fetch 기준) |
| MR | `mrRepos` 의 열린 GitLab MR 중 내 것은 번호, 팀원 것은 개수. `glab` 로그인 필요 |

설치:
1. `statusline/` 을 원하는 폴더에 복사한다(예: `~/.claude/jarvis-vitals/`).
2. `config.example.json` 을 `config.json` 으로 복사해 값을 고친다. 없으면 MR 칸만 빠지고 나머지는 기본값으로 돈다.
3. `~/.claude/settings.json`:
   ```json
   "statusLine": { "type": "command", "command": "node <설치 폴더>/statusline.js", "refreshInterval": 10 }
   ```
   `refreshInterval` 이 있어야 쉬는 동안에도 캐시 카운트다운이 줄고 알림이 나간다.

- `state/` 에 세션별 상태와 MR·worktree 캐시를 쓰고, 사흘 지난 파일은 지운다. git·glab 은 백그라운드로 갱신한다(worktree 1분, MR 5분).
- 알림은 Windows 전용이다. 다른 OS 에서는 알림을 건너뛰고 상태줄만 나온다.

## 구조

```
.claude-plugin/marketplace.json   마켓플레이스 jarvis
.claude-plugin/plugin.json        플러그인 jarvis-skills
skills/<스킬>/SKILL.md
statusline/                       상태줄 스크립트 (플러그인과 별개)
```
