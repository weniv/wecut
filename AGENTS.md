# wecut 작업 지침

## 무엇을 위한 앱인가

강의·화면 녹화·회사 소개 영상을 다듬는 사람이 쓰는 영상 편집기다. 하는 일은 컷 편집, 무음 자르기, 음량, 자막, 캐릭터·제목 얹기. 위노트 가족(wenote·wedocs·wesheet·wepdf·wecut)의 하나로, 사용자가 이미 쓰는 AI(Claude Desktop·Claude Code·ChatGPT·Codex)를 MCP로 연결하면 AI가 열린 프로젝트를 그 자리에서 고치고, 사람은 그 모습을 보며 함께 다듬는다. 앱 안에 LLM은 없고, 영상은 사용자 컴퓨터를 떠나지 않으며(웹판도), 무료로 나눠 준다.

잘 만든 것의 기준:
- 편집 기능은 사람이 화면에서 손으로 할 수 있고 AI가 MCP 도구로도 할 수 있어야 끝난 것이다. 둘은 같은 명령(`desktop/video/commands.js`)을 지난다. 0.9.0은 "AI와 함께 쓰기는 좋은데 혼자 쓰기엔 편집 기능이 모자라다"는 피드백에서 나왔다. AI 연결은 덤이지 전제가 아니다. 새 도구를 MCP에만 넣으면 같은 구멍이 다시 생긴다.
- 영상 편집기에서 흔히 쓰는 조작(Space, J·K·L, I·O, ←→, Ctrl+휠, 오른쪽 클릭, Ctrl+C·V·D, 끌어서 달라붙기)이 통해야 한다. 전체 목록은 `desktop/renderer/lib/shortcuts.js`.
- 조작 하나(끌기 한 번 포함)가 실행 취소 한 단계다.
- 0.8.3에서 사용자가 고른 동작은 그대로 둔다: 블록을 눌러도 재생 위치는 움직이지 않는다, 1은 재생 위치에서 나누기, 2는 고른 블록 지우고 이어 붙이기, 영상 줄을 끌면 구간 고르기.

## 지켜야 할 것

- **원본 영상은 건드리지 않는다.** 편집은 `.wnv`(클립 = 원본의 in~out 목록, 자막·캐릭터는 원본 시간에 붙음)에만 적고, 내보내기는 새 MP4를 쓴다. 사용자의 촬영본은 되돌릴 수 없다.
- **화면에서 본 것과 내보낸 MP4가 같다.** 미리보기와 내보내기는 같은 그리기 함수(`renderer/lib/draw.js`)와 같은 시간 계산(`video/timeline.js`)을 쓴다. 클립 순서·복제처럼 원본 시간이 거꾸로 가는 편집을 더하면 `tests/export.test.mjs`처럼 ffmpeg로 실제로 만들어 장면을 확인한다. 미리 보기 빠르기(L)는 내보내기에 쓰지 않고, 화면에 "미리 보기만"으로 드러낸다.
- **손과 AI가 같은 문을 지난다.** 새 편집은 `commands.js`의 명령으로 만들고 화면은 `Editor.jsx`의 `runEdit(name, args, { merge })`로 부른다. MCP에 내보일 때는 `desktop/mcp/server.cjs`(정의)·`tools.mjs`(이름 목록)·README 도구 목록을 함께 고친다. 아직 옛 길(화면이 `timeline.js`를 바로 부름)로 남은 것: 나누기(1), 구간·클립 지우기, 클립 끝 다듬기, 대본으로 자르기, 자막 넣기(T), 캐릭터·글자 넣기, 자막 만들기·SRT 가져오기. 손댈 때 같은 문으로 옮긴다.
- **웹판은 아무것도 서버로 보내지 않는다.** 영상·소리·대본·파일 이름이 요청에 실리면 안 된다. 확인: `npm run web:privacy`.
- **사용자의 AI 앱 설정은 사용자가 메뉴로 연결할 때만 바뀐다.** 설정 옮기기·다시 넣기는 설치판(`app.isPackaged`)에서만 돈다. 개발 실행과 smoke는 자기 임시 userData와 `CODEX_HOME`을 쓴다.

## 구조에서 헷갈리기 쉬운 것

- **두 문이 만나는 자리**: AI 부탁은 메인(`aiBridge.cjs`)을 거쳐 편집 화면의 `aiHandler`가 `runCommand`로 실행하고, 손 조작은 `runEdit`가 같은 `runCommand`를 부른다. 둘 다 `commit`으로 같은 실행 취소 기록에 쌓인다. 막대·색 고르기는 `lib/gesture.js`의 merge 열쇠로 한 단계가 된다. 웹판에서는 `window.__wnvRun(command, args)`가 AI 길을 흉내 낸다(점검용).
- **데스크톱과 웹이 화면을 나눠 쓴다**: `desktop/renderer`가 두 판의 화면이고, 차이는 `window.wnv` 통로(데스크톱 `preload.cjs` ↔ 웹 `web/client/doc/bridge.js`)와 메뉴(데스크톱 `main/menu.cjs` ↔ 웹 `web/client/host/main.js`)에만 있다. 통로에 기능을 더하면 두 곳 다, 메뉴 항목도 두 곳 다 고친다.
- **내보내기는 둘이다**: 데스크톱은 ffmpeg(`video/exportPlan.js`, `main/exporter.cjs`), 웹은 브라우저 안 WebCodecs(`web/client/local/exporter.js`). 내보내기에 영향이 가는 것(새 효과·속도 등)은 두 경로 모두 만들고 `npm test`와 `web:privacy`로 확인한다. 화면 돌리기는 원본(media)의 `turn` 하나를 미리보기·타임라인 그림·`media.frame`·두 내보내기가 모두 `turnOf`로 읽는다. 속도·crop·배경 음악·소리 서서히는 아직 없다.
- **가족 공통 파일은 여기서 고치지 않는다**: `desktop/main/claudeCode.cjs`·`terminal.cjs`·`aiConfig.cjs`·`codex.cjs`·`codexConnection.cjs`, `tests/claude-code.test.mjs`·`ai-connection.test.mjs`, `scripts/claude-code-check.mjs`·`ai-smoke.cjs`·`ai-connection-check.mjs`·`smoke-errors.cjs`는 wenote가 원본이고 wenote의 `npm run sync:claude-code`가 덮어쓴다. 고칠 일이 있으면 wenote 담당에게 넘긴다.
- **그림 목록** `desktop/characters/catalog.js`는 `scripts/build-characters.py`가 만든다(손으로 고치지 않는다). 고르고 찾는 규칙은 `desktop/video/characters.js` 하나를 화면·명령·MCP가 함께 쓴다. `retired.js`의 옛 그림과 이미 나간 그림의 id는 사용자의 `.wnv`가 가리키므로 지우거나 바꾸지 않는다. 그림은 수백 장이라 쓰는 것만 읽으니, 장면을 그림으로 만드는 새 길을 더하면 먼저 `ensureImages`를 기다린다.
- **엔진 묶음** `desktop/video/`는 화면·메인·MCP가 함께 쓰는 순수 계산이라 DOM·Node API를 쓰지 않는다. 시험(`tests/`)은 여기를 직접 부른다.

## 확인하는 법

| 바꾼 것 | 돌릴 것 | 이 컴퓨터에서 걸린 시간 |
| --- | --- | --- |
| 엔진·명령·MCP | `node --test tests/*.test.mjs` (171개) | 10~14초 |
| 화면 | `npm run build` 뒤 `npm run smoke` (실제 Electron, MCP·복사·붙여넣기·막대 실행 취소·J/K/L·내보내기) | 5~13초 + 17~20초 |
| 웹판 | `npm run web:build` 뒤 `npm run web:privacy` | 16~23초 + 32초(Edge 하나) |
| 의존성 | `npm ci`, `npm audit --omit=dev` | 57초 |

- 손 동작은 웹판을 headless로 띄워 직접 눌러 본다: `npm run web:build`, `PORT=5352 HOST=127.0.0.1 node web/server/server.mjs`, Playwright `chromium.launch({ channel: "msedge" })`(소리는 Playwright가 끈다)로 `http://127.0.0.1:5352/`를 열고 Ctrl+O의 filechooser로 영상을 넣는다. 편집 화면은 iframe이고 `window.__wnv`(project·time·player)가 있는 프레임이다. 실행 취소 기록은 밖에 없으니 Ctrl+Z를 눌러 가며 센다. 짧은 시험 영상은 `node_modules/ffmpeg-static/ffmpeg.exe -f lavfi`로 만든다.
- 끝났다는 기준: 시험 전부, `npm run build`, `npm run smoke`, `npm run web:privacy`, `web:check`가 통과하고 작업 트리에 의도한 변경만 남는다.
- **Node**: Electron 44와 그 내려받기 도구는 Node 22.12 이상이 필요하고 CI도 22를 쓴다. Node 20에서는 `npm ci`가 경고만 내고 성공하지만 Electron 실행 파일이 깔리지 않고, `npm test`는 `tests/*.test.mjs`를 펼치지 못해 떨어진다(위의 `node --test`를 bash에서 쓰면 된다).

## 일하는 관례

- 브랜치는 `종류/내용-YYMMDD`(예: `feat/hand-editing-261110`). main에 바로 커밋하지 않는다.
- 커밋 메시지는 한국어로 무엇이 어떻게 되는지 쓴다. 판을 올리는 커밋은 `0.9.0: 요약`.
- 사용자가 보는 변화가 있으면 `package.json`·`package-lock.json` 버전(`node scripts/verify-version.mjs`로 확인), `CHANGELOG.md`, `release-notes/<버전>.md`(사용자에게 하는 말투 "~해요"), README를 한 번에 고친다.
- 화면 글은 쉬운 우리말로 짧게("고른 블록 지우고 이어 붙이기", "미리 보기만"). 영어 기술 낱말 대신 하는 일을 쓴다. 새 동작에는 메뉴 항목·말풍선·`shortcuts.js` 안내를 함께 단다.
- 파일을 고칠 때 줄바꿈은 LF(`.gitattributes`). Windows에서 스크립트로 파일을 다시 쓰면 CRLF가 되기 쉽다.
- 임시 작업물(점검 스크립트·로그·시험 영상)은 `claude/`(gitignore)에 둔다. `scratch/`는 옛 작업물이다.
- 새 의존성은 꼭 필요할 때만, MIT 계열만. 배포물에 들어가는 것은 `THIRD-PARTY-NOTICES.txt`가 빌드 때 다시 만들어진다.

## 사람에게 먼저 물을 일

- push, PR, 태그, 릴리스(`npm run release`), 배포(웹 서버 Docker, 상위 폴더의 deploy 스크립트), 서명. 태그를 올리면 CI가 설치 파일을 만들어 공개 릴리스에 올린다.
- 사용자의 실제 AI 앱 설정을 바꾸는 실행: 앱 메뉴의 "AI → 연결/끊기", `npm run check:claude-code -- --call`, 설치판으로 돌리는 smoke(`--packaged`).
- 0.8.3의 블록 동작처럼 사용자가 정한 동작을 바꾸는 일, "화면 = MP4"에 걸리는 큰 기능(속도·crop·배경 음악·여러 블록 고르기·장표 손으로 만들기).
- Electron 메이저 판 올리기.

## 알려진 함정 (직접 겪은 것)

- Node 20에서 Electron이 안 깔렸을 때: `%LOCALAPPDATA%\electron\Cache\<해시>\electron-v<판>-win32-x64.zip`(없으면 github.com/electron/electron 릴리스에서 받아 SHASUMS256으로 확인)을 `node_modules/electron/dist`에 풀고 `node_modules/electron/path.txt`에 `electron.exe`라고 적으면 smoke가 돈다.
- `npm run build`가 `THIRD-PARTY-NOTICES.txt`를 CRLF로 다시 써서 내용이 같아도 바뀐 파일로 보인다. 내용이 그대로면 `git checkout -- THIRD-PARTY-NOTICES.txt`.
- 이 컴퓨터에는 Playwright 브라우저가 없다. `web:privacy`는 `WEB_PRIVACY_BROWSERS=msedge`로 깔린 Edge를 쓰고, `web:smoke`·`web:check`는 세 엔진을 박아 두어 Edge로 바꾼 사본(`claude/`)으로 돌렸다. `web:privacy` 기본 포트는 5536, `web:check`는 아무 포트(0)를 쓰니 다른 작업과 겹치지 않게 `WEB_PRIVACY_PORT`·`WEB_CHECK_BASE`(직접 띄운 서버)로 정한다.
- `player.seek()` 직후 바로 단축키를 누르면 시계가 아직 옛 시각이라 엉뚱한 자리에서 나뉜다. 점검 스크립트는 250ms쯤 기다린다.
- 빨간 재생 위치의 잡는 자리(`.tl-playhead-grip`)는 눈금 줄의 머리(24px)뿐이다. 영상 줄까지 덮었더니 편집점에 재생 위치가 있을 때(1로 나눈 직후, ↑·↓ 뒤) 클립 끝 다듬기와 그 자리에서 시작하는 구간 끌기가 막혔다.
- 자막·캐릭터는 원본 시간에 붙어 있다. 클립 순서 바꾸기·복제·붙여넣기가 있어서 "원본 순서 = 화면 순서", "원본 구간은 한 번만 보인다"가 성립하지 않는다. `visiblePieces`의 첫 조각~끝 조각으로 길이·범위를 재지 말고 조각마다 다룬다(`piecesOverlap`, `pieceNear`, `longestSource`). 시험은 `tests/commands.test.mjs`의 순서 바꾼·복제한 프로젝트 경우.
- 웹판은 바깥 틀의 메뉴를 누르는 순간 편집 화면 iframe의 글 칸에서 초점이 빠져 `document.activeElement`가 body가 된다. 메뉴 명령이 "지금 글을 고치는 중인가"를 볼 때는 편집 화면 안을 누르지 않았는데 초점이 빠진 칸(`Editor.jsx`의 `lastField`)도 본다. 시간으로 재지 않는다: 칸을 떠나 클립을 누른 뒤 곧바로 메뉴를 누르면 클립에 해야 한다.
- 점검 스크립트에서 타임라인 출력 시각 → 화면 x를 계산할 때 `.tl-content` 폭에는 끝 여백 40px가 들어 있다(`(scrollWidth - 40) / 길이`).
- Electron 메뉴의 복사·붙여넣기 역할(`role: "copy"` 등)은 편집 화면에 `copy`·`paste` 이벤트를 보낸다. 타임라인 복사·붙여넣기는 그 이벤트로 받으므로 단축키를 따로 달지 않는다. 글 칸이나 대본에서 글을 골라 둔 때는 보통 복사로 넘긴다.
