# wecut

예전 이름은 **wenote video**(0.7.1까지)입니다. 0.8.0부터 wecut입니다.

**AI 연결:** Claude Desktop·Claude Code 터미널·ChatGPT Desktop·Codex 터미널을 지원합니다. 메뉴 **AI → Codex에 연결…**로 연결하고 **Codex 열기**로 지금 문서의 폴더에서 시작합니다. ChatGPT Desktop과 Codex는 같은 MCP 설정을 쓰므로 연결·해제가 함께 적용됩니다.

AI와 함께 다듬는 영상 편집기입니다. [wenote](https://github.com/weniv/wenote)(마크다운), [wepdf](https://github.com/weniv/wepdf), wedocs(HWPX)와 같은 짜임(Electron, 탭, Pretendard, Heroicons)으로 만들었습니다.

회사에서 자주 하는 일 — **컷 편집, 무음 구간 자르기, 소리 키우고 줄이기, 자막 넣기, 위니브 캐릭터 넣기** — 를 사람이 직접 하거나, Claude·ChatGPT에 부탁해 AI가 이 앱 화면에서 바로 하게 합니다. 원본 영상은 그대로 두고 편집 내용만 프로젝트 파일(`.wnv`)에 적으며, 다 되면 새 MP4로 내보냅니다.

## 할 수 있는 일

| 구분 | 기능 |
| --- | --- |
| 열기·저장 | 영상(mp4·mov·mkv·webm·avi…) 열기 = 새 프로젝트, 영상 이어 붙이기, 프로젝트 저장(`.wnv`, 원본은 상대 경로도 적어 폴더째 옮겨도 찾음), 탭, 최근 파일, 끌어다 놓기 |
| 컷 | 재생 위치에서 나누기(1 또는 S), 고른 블록 지우고 이어 붙이기(2), 구간 골라 잘라 내기(Delete, I·O로 시작·끝), 클립 끝 끌어 다듬기(재생 위치·경계에 달라붙기), 클립 순서 바꾸기(손잡이·Ctrl+Shift+←→), 복사·잘라내기·붙여넣기·복제(Ctrl+C·X·V·D), 오른쪽 클릭 메뉴, 옆으로 누운 영상 90°씩 돌려 세우기(돌리기 단추·편집 메뉴, 내보낸 영상에도 적용), 대본에서 말 골라 자르기, 문장 통째 자르기(앞뒤 쉼까지) |
| 재생 | Space, J·K·L(뒤로·멈춤·빨리 보기 1.5배·2배 — 미리 보기만), 배속 고르기(0.5~4배, Shift+< > — 미리 보기만), ←→ 한 장, Shift+←→ 1초, ↑↓ 편집점, 눈금 줄의 빨간 머리 끌기, 지금 장면을 그림(PNG)으로 저장. 전체 단축키는 도움말 → 단축키(Ctrl+/) |
| 무음 | 소리 크기로 무음 찾기(기준 자동), 최소 길이·말 앞뒤 틈 조절, 미리 보기 후 한 번에 자르기 |
| 멈춘 화면 | 음악만 깐 화면 녹화·게임 녹화: 화면이 한동안 움직이지 않는 곳 찾기(바뀐 점의 비율, 서서히 바뀌는 밝기는 무시), 화면이 소리보다 먼저 끝난 꼬리 찾기, 멈칫(짧은 움직임)도 함께, 끝 장면 남기고 자르기, 구간별 움직임·밝기 훑어보기, 대본이 있으면 말하는 곳은 남기고(강의 녹화), 말소리 같은데 대본이 없으면 먼저 알림 |
| 소리 | 구간·클립 음량(막대·숫자 dB), 소리 끄기, 내보낼 때 소리 고르게(loudnorm, 내보내기 창) |
| 자막 | 음성 인식(whisper.cpp, 이 컴퓨터에서), 대본으로 자막 만들기(문장 단위로 고르게 나눔), 자막 고치기·옮기기·나누기·합치기·찾아 바꾸기, 화면의 자막을 두 번 눌러 고치기, 모양 5가지, SRT 내보내기·가져오기 |
| 캐릭터·글자 | 그림 382장(투명 배경, 찾기·묶음: 위니브 프렌즈 28종의 이모티콘·얼굴, 화살표·강조, 빈 말풍선·판, 영상·컴퓨터·돈·효과·사물·제주), 내 PNG 그림(캐릭터 폴더), 제목 글자 상자, 자리·크기·움직임(서서히·올라오기·통통)·좌우 뒤집기 |
| 장표 | 말에 맞춰 넘어가는 발표 화면: AI가 대본을 읽고 HTML로 쓴 장표를 1920×1080 그림으로 그려, 그 주제를 말하기 시작할 때 나타나게 얹는다(화면 가득 또는 오른쪽에 크게). 원본 옆에 브라우저로 여는 발표 파일(.html)도 남는다 (AI 연결) |
| 내보내기 | MP4(H.264·AAC), 화질 3단계, 그래픽 카드 인코더 자동(NVIDIA·Intel·AMD·Apple), 진행률·그만두기 |
| AI 연결 | Claude Desktop·Claude Code·ChatGPT Desktop(MCP) — 아래 |

## AI 연결 (Claude Desktop · Claude Code · ChatGPT Desktop, MCP)

메뉴 **AI → Claude Desktop에 연결… / ChatGPT Desktop에 연결…**을 누르고 AI가 볼 영상 폴더를 고르면, 그 앱의 설정에 wecut MCP 서버를 더합니다
(wenote 가족과 같은 방식). AI 앱이 wecut 실행 파일을 Node 모드(`ELECTRON_RUN_AS_NODE=1`)로 `desktop/mcp/server.cjs`와 함께 띄우므로 Node를 따로 설치하지 않아도 됩니다.

**AI → Claude Code에 연결…**은 터미널의 Claude Code에 같은 서버를 사용자 범위로 등록합니다(`claude mcp add-json --scope user wecut …`, 이미 있으면 빼고 다시 넣음).
어느 폴더에서 Claude Code를 켜도 쓸 수 있고, Claude Code를 새로 열거나 `/mcp`를 치면 도구가 보입니다. **AI → Claude Code 연결 끊기**는 `claude mcp remove --scope user wecut`.
Windows에서는 `claude.exe`만 직접 부르고(`claude.cmd`는 따옴표, `claude.ps1`은 `--` 문제), 찾지 못하거나 실패하면 Claude Code 대화창에 붙여 넣을 **등록 요청**을 복사해 줍니다.
찾지 못했을 때는 **설치 안내 열기**도 함께 보여 줍니다.

**AI → Claude Code 열기**(AI 패널에도 단추)는 새 터미널 창(Windows 새 콘솔·Windows Terminal, Mac 터미널 앱)에 Claude Code를 지금 보는 프로젝트(없으면 원본 영상)의 폴더에서 엽니다.
연결하지 않았으면 먼저 연결하고, 첫 부탁으로 wecut에 열린 프로젝트를 확인합니다(`get_open_projects`). 그 창에서는 읽기 도구를 묻지 않고(`--allowedTools`), 고치는 도구는 Claude Code가 그대로 묻습니다.
연결 코드는 wenote 가족 다섯 앱이 같은 파일(`desktop/main/claudeCode.cjs`)을 씁니다. 고치는 절차와 출시 전 점검(`npm run check:claude-code -- --call`)은 wenote 저장소의 `docs/claude-code-연결.md`.

도구 결과 글은 24,000자를 넘기지 않습니다(Claude Code는 기본 25,000토큰을 넘는 결과를 통째로 버립니다). 긴 대본·자막은 줄 단위로 나눠 주고 이어 읽을 `from` 시각을 알려 줍니다.

AI가 볼 수 있는 폴더 밖의 영상은 열지 않습니다. 그럴 때 AI는 `request_folder_access`로 앱에 확인 창을 띄우고, 사용자가 **허락**해야 그 폴더가 더해집니다(기본 단추는 '거절').

```
Claude Desktop ──(MCP, 표준 입출력)──▶ MCP 서버 (desktop/mcp)
                                        │  AI 통로: 이름 있는 파이프 + 열쇠 (ai-session.json)
                                        ▼
                               wecut 앱 (desktop/main/aiBridge.cjs)
                                        │  ai:request
                                        ▼
                     편집 화면 (renderer/Editor.jsx) ─ desktop/video/commands.js 실행, 바뀐 곳을 타임라인에 칠하고 그리로 간다
```

- **편집하는 모습이 보인다**: 모든 도구는 켜져 있는 앱(꺼져 있으면 켠다)의 편집 화면이 실행합니다. 바뀐 곳은 타임라인에 잠시 파랗게 칠해지고, 위에 "AI가 무음 자르기 중" 알림이, AI 패널에는 한 일이 차례로 남습니다. 편집은 실행 취소 한 단계라 Ctrl+Z로 되돌립니다.
- **AI가 영상을 이해하는 길**: `transcribe`(음성 인식)로 문장·낱말 시간이 붙은 대본을 만들고 `read_transcript`로 읽습니다. 잘린 낱말은 `~~ ~~`로 보입니다. `get_frames`는 자막·캐릭터가 얹힌 장면 그림을 돌려주어 AI가 화면을 직접 봅니다. `audio_levels`는 구간별 말소리 크기를 알려 줍니다.
- **시간은 결과 영상 기준**: 자르면 뒤가 당겨지므로 AI는 고친 뒤 다시 읽습니다. 자막·캐릭터는 원본의 그 말·그 장면에 붙어 있어 컷을 해도 따라갑니다.
- **말에 맞춰 장표**: "말에 맞춰 장표 만들어 줘"라고 하면 AI가 대본을 주제별로 나눠 장마다 HTML(1920×1080)을 쓰고 `add_slides`로 넘깁니다. 앱이 보이지 않는 창(바깥 주소를 모두 막은 따로 둔 세션, `main/slides.cjs`)에서 그림으로 찍어
  사용자 데이터 폴더의 `slides/<묶음>/`에 두고, 편집 화면이 장표를 그 시각에 맞춰 캐릭터처럼 얹습니다(다음 장표가 나올 때까지, 자막·캐릭터 아래). 그래서 미리보기·내보내기·실행 취소·`update_overlay`가 캐릭터와 같습니다.
  장표 묶음은 원본 영상 옆에 `제목 장표.html`(←·→로 넘기는 발표 파일)로도 저장됩니다. 캐릭터 고르는 목록에는 장표가 보이지 않습니다.
- **저장·내보내기는 부탁할 때만**: `save_project`(원본 옆 `이름.wnv`), `export_video`(원본 옆 `이름 (편집).mp4`). 이미 있는 파일에는 쓰지 않습니다.
- **닿을 수 있는 곳**: 고른 영상 폴더(`settings.json`의 `aiFolders`) 안과 지금 앱에 열린 프로젝트. AI 통로는 켤 때마다 새로 만든 열쇠(token)가 맞아야 받습니다.
- **도구 (42개)**: `list_media`, `request_folder_access`, `get_open_projects`, `open_video`, `read_project`, `transcribe`, `read_transcript`, `find_silences`, `find_stills`, `screen_overview`, `find_scenes`, `audio_levels`, `get_frames`, `list_subtitles`, `list_characters`,
  `cut`, `remove_silence`, `remove_stills`, `set_volume`, `set_loudness`, `rotate_video`, `move_clip`, `insert_clips`, `make_subtitles`, `add_subtitles`, `edit_subtitles`, `replace_in_subtitles`, `split_subtitle`, `merge_subtitles`, `delete_subtitles`, `set_subtitle_style`,
  `add_character`, `add_text`, `add_slides`, `update_overlay`, `remove_overlays`, `add_video`, `seek`, `undo`, `save_project`, `export_video`, `export_status`
- **같은 원본이 여러 곳에 보이면**: 복제한 클립은 같은 원본을 가리키므로 자막·캐릭터·대본을 함께 쓴다. 하나를 고치거나 지우면(대본으로 말을 자르기도) 복제한 자리도 함께 바뀌고, 화면과 AI 답이 그 자리에서 한 줄로 알린다. AI 답(`read_transcript`·`list_subtitles`·`read_project`)은 그런 자막·문장·캐릭터의 시간을 "0:05.00–0:07.00, 0:25.00–0:27.00"처럼 자리마다 적는다.
- **손 편집과 같은 명령**: 화면에서 손으로 하는 편집(클립 순서·복제·붙여넣기·음량·자막 나누기·합치기·찾아 바꾸기·자막 모양·캐릭터 고치기)도 이 도구들과 같은 명령(`desktop/video/commands.js`)을 지난다. 그래서 사람이 할 수 있는 일은 AI도, AI가 할 수 있는 일은 사람도 할 수 있다(장표를 HTML로 쓰기와 장면 보기처럼 AI가 직접 읽고 써야 하는 것은 빼고).
- 설정 파일: Claude는 `claude_desktop_config.json`의 `mcpServers["wecut"]`, ChatGPT는 `~/.codex/config.toml`(`CODEX_HOME`)의 `[mcp_servers.wecut]`.
  다른 설정과 wenote 가족 항목은 그대로 두고, 고치기 전에 `.wecut-backup`을 남깁니다. 포터블판은 연결할 수 없습니다.

부탁 예: "지금 보는 영상의 무음 구간을 잘라 줘", "대본을 읽고 NG 난 부분과 말 더듬은 곳을 잘라 줘", "자막 만들고 맞춤법 고쳐 줘", "처음 5초 동안 오른쪽 아래에 라이캣 넣어 줘", "말에 맞춰 장표 만들어 줘", "목소리 작은 구간을 키워 줘", "다 됐으면 최종.mp4로 내보내 줘"

## 영상을 다루는 방법

- **편집 엔진**(`desktop/video`, 화면·메인·MCP 공용): 프로젝트는 클립 목록(원본의 in~out 구간을 차례로 이은 것)이고, 자막·캐릭터는 원본 시간에 붙습니다(`timeline.js`). 무음은 10ms마다 잰 소리 크기(`levels.js`)로 찾고, 대본은 whisper.cpp 결과의 DTW 낱말 시각을 소리 크기로 다듬어 만듭니다(`transcript.js`).
- **미리보기**: `<video>` 하나로 원본을 틀며 잘린 곳을 건너뛰고(`renderer/lib/player.js`), 음량은 WebAudio 배율로 바로 들립니다. 자막·캐릭터는 캔버스에 그리며, 내보내기와 같은 그리기 함수를 씁니다(`renderer/lib/draw.js`). 바로 틀 수 없는 형식(HEVC·ProRes 등)은 미리보기용 사본을 만들어 쓰고, 내보내기는 원본으로 합니다.
- **내보내기**(`exportPlan.js`): ffmpeg 한 번 실행. 원본에서 앞으로 이어지는 클립 묶음마다 그 부분만 읽고, 영상은 초당 장면 수를 맞춘 뒤 장면 번호로 고르고 소리는 장면 하나 길이(48000/fps 표본)씩 묶어 같은 번호를 골라 컷이 수백 개여도 소리와 화면이 어긋나지 않습니다. 자막은 화면이 그린 PNG를 시간표(ffconcat)로 한 겹 얹고, 캐릭터는 fade·overlay 식으로 움직입니다.
- **음성 인식**(`main/stt.cjs`): whisper.cpp `whisper-cli`(설치판에 포함)와 OpenAI Whisper 모델(처음 쓸 때 Hugging Face에서 받음, SHA-256 확인). 기본 `large-v3-turbo`(약 550MB, 한국어 정확), 빠른 `small`(약 180MB). 이 컴퓨터 CPU에서 32초 한국어 영상을 약 10~15초에 인식했습니다.

## 실행

```bash
npm install
node scripts/fetch-engines.mjs   # 음성 인식 엔진(whisper-cli)을 engines/에 받는다 (Mac은 소스로 만든다)
npm run dev        # 화면 개발 서버 + Electron
npm start          # 빌드한 화면으로 실행
```

## 점검

```bash
npm test           # 엔진(타임라인·무음·대본·자막·AI 명령·내보내기 계획), ffmpeg로 실제 내보내기(컷 수십 개 뒤 소리·화면 맞춤), MCP·AI 통로·설정 파일 (node:test)
npm run smoke      # 실제 Electron(소리 끔, -- --sound면 들림): 영상 열기 → 재생 → MCP로 무음 자르기·자막·캐릭터·음량·클립 옮기기 → 복사·붙여넣기·막대 실행 취소·J/K/L → 장면 보기 → 내보내기 → 저장
npm run smoke -- --packaged   # 설치판(release/win-unpacked)으로 같은 점검
```

## 설치 파일과 배포

```bash
npm run dist:win   # release/ 에 설치판(nsis)과 실행 파일 하나짜리(portable)
npm run dist:mac   # Mac(Apple 실리콘)에서 dmg
node scripts/publish-release.mjs [--draft]   # release/의 설치 파일을 weniv/wenote-releases 'wecut-v<버전>' 릴리스에 올린다
```

`v*` 태그를 올리면 GitHub Actions가 Windows 설치 파일과 Mac dmg를 만들어 Artifacts에 올리고, 이어서 배포 저장소 [weniv/wenote-releases](https://github.com/weniv/wenote-releases)의 `wecut-v<버전>` 릴리스에 올립니다(이 저장소 Secrets의 `RELEASES_TOKEN` 필요). 본문은 `release-notes/<버전>.md`(없으면 CHANGELOG의 그 판)입니다.
태그로 돈 빌드가 실패해 고쳤으면, 태그는 옮기지 않고 Actions 탭에서 `desktop`을 main에서 직접 실행하며 `tag`에 `v<버전>`을 넣습니다(main의 코드로 그 판을 만들어 올립니다).

### 서명

- **Windows**: CI가 Azure Artifact Signing으로 설치판·포터블과 앱 폴더의 실행 파일과 DLL(ffmpeg.exe·whisper-cli.exe·whisper·ggml DLL 포함)에 WENIV Corp. 코드 서명(타임스탬프 포함)을 하고,
  모두 서명됐는지 확인한 뒤에만 올립니다. Secrets `AZURE_TENANT_ID`·`AZURE_CLIENT_ID`·`AZURE_CLIENT_SECRET`이 필요합니다. 로컬 빌드(`npm run dist:win`)는 서명하지 않습니다.
- **Mac**: Secrets에 Apple 개발자 인증서(`MAC_CERTIFICATE_P12_BASE64`·`MAC_CERTIFICATE_PASSWORD`, 공증까지 하려면 `APPLE_ID`·`APPLE_APP_SPECIFIC_PASSWORD`·`APPLE_TEAM_ID`)가 있으면
  그것으로 서명·공증합니다(2026-10-17부터 Secrets가 들어 있어 배포판은 Developer ID 서명·Apple 공증판). 없으면(로컬 등) **ad-hoc 서명**을 합니다(앱 안의 ffmpeg·whisper-cli까지). CI는 dmg를 열어 `codesign --verify --deep --strict`로 앱 서명이 온전한지,
  앱 안의 ffmpeg·whisper-cli가 서명된 채로 실행되는지 확인합니다.
  서명이 아예 없으면 Mac이 "손상되었기 때문에 열 수 없습니다"라고만 하지만, ad-hoc 서명이면 확인되지 않은 개발자 경고가 나오고 이렇게 엽니다.
  1. dmg를 열어 wecut을 응용 프로그램 폴더로 끌어 놓고 한 번 엽니다 (경고 창이 뜨면 닫습니다).
  2. **시스템 설정 → 개인정보 보호 및 보안**에서 아래쪽 "wecut이(가) 차단되었습니다" 옆 **그래도 열기**를 누릅니다.
  3. 다시 열어 **열기**를 누릅니다. 다음부터는 묻지 않습니다.

## 짜임

```
desktop/
  video/       편집 엔진 (화면·메인·MCP 공용): time, timeline(컷), levels(무음·소리 크기), transcript(대본), subtitles, overlays, slides(장표 문서·발표 파일), project(.wnv), commands(AI 명령), exportPlan(ffmpeg)
  main/        Electron 메인: 창·탭·파일·영상 통로(main.cjs), media(ffmpeg), stt(음성 인식), exporter, characters, slides(장표 그리기), 메뉴, 설정, AI 통로(aiBridge), AI 앱 설정(claudeConfig·chatgptConfig)
  mcp/         AI 연결 MCP 서버(server.cjs), 도구(tools.mjs), 앱 통로 손님(bridge.mjs)
  characters/  위니브 프렌즈·사물 그림과 목록(catalog.js), 예전 프로젝트용 옛 그림 목록(retired.js)
  renderer/    화면 (React): Editor(편집 상태·AI 부탁), Preview, Timeline, Inspector, 대본·자막·캐릭터·AI 패널, 내보내기·무음 창
engines/       음성 인식 엔진 (scripts/fetch-engines.mjs, 저장소에는 넣지 않음)
```

## 웹 버전

브라우저에서 쓰는 웹 버전이 [web/](web/README.md)에 있습니다. 화면은 이 앱과 같은 코드이고, 영상 읽기·소리 크기·화면 분석·음성 인식·내보내기를
**모두 브라우저 안에서** 합니다(WebCodecs, mp4box.js, mp4-muxer, transformers.js). 영상·소리·대본은 서버로 가지 않고, 서버는 정적 파일만 내줍니다
(https://wecut.weniv.co.kr. 예전 주소 wenote-video.weniv.co.kr은 301로 넘긴다). AI 연결, 내 그림 캐릭터, MKV·WebM 등은 PC 설치형에만 있습니다.

```bash
npm run web:dev      # 정적 서버 + 개발 화면
npm run web:build    # dist-web/
npm run web:privacy  # 세 브라우저로 웹판을 끝까지 쓰며 모든 요청을 적어, 영상·대본이 서버로 가지 않는지 확인 (Playwright)
```

## 데이터는 어디로 가나

설치판은 영상을 위니브 서버로 보내지 않고, 사용 통계나 오류 보고도 보내지 않습니다. 인터넷을 쓰는 때는 다음뿐입니다.

- 음성 인식 모델을 처음 내려받을 때 (Hugging Face)
- 링크를 눌러 브라우저로 열 때

Claude나 ChatGPT 같은 AI를 연결하면, AI가 읽은 내용은 그 AI 회사로 전달됩니다. 연결하지 않으면 가지 않습니다.

웹판은 방문 수를 세려고 페이지 주소만 위니브로 보냅니다. 영상 내용과 파일 이름은 보내지 않습니다.

## 라이선스

[MIT](LICENSE)입니다. 개인과 회사 모두 무료로 쓰고, 고치고, 나눠 줄 수 있습니다.

`desktop/characters/`의 위니브 프렌즈 캐릭터 그림은 MIT가 아닙니다. 이 앱으로 만든 영상에 넣는 것은 자유롭지만, 그림을 따로 배포하거나 상품·로고로 쓸 수 없습니다([조건](desktop/characters/LICENSE.txt)).

함께 들어간 라이브러리·글꼴·프로그램에는 각자의 라이선스가 적용됩니다: [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt).
`wecut`·`WENIV` 이름과 로고는 MIT에 포함되지 않습니다. 고친 판을 나눠 줄 때는 다른 이름을 써 주세요.

whisper.cpp(MIT)와 FFmpeg 6.1.1(GPL-3.0)을 함께 배포합니다. FFmpeg는 별도 프로그램으로 실행할 뿐 앱과 함께 빌드(링크)하지 않으므로 앱 소스는 GPL을 따르지 않습니다.
배포하는 FFmpeg의 소스와 빌드 정보는 판마다 [wecut-ffmpeg-source](https://github.com/weniv/wenote-releases/releases/tag/wecut-ffmpeg-source)에 올립니다:

- Windows: gyan.dev의 정적 빌드(ffmpeg-static 패키지). `scripts/ffmpeg-source-windows.mjs`가 FFmpeg 원본·빌드 설명·라이브러리 목록을 묶는다.
- Mac: ffmpeg-static의 Mac 빌드는 `--enable-nonfree`(다시 배포할 수 없음)라 쓰지 않고, `scripts/build-ffmpeg-mac.sh`가 FFmpeg 6.1.1 + x264를 소스로 빌드하고 그 소스를 묶는다.
- `scripts/publish-release.mjs`는 소스 묶음이 없으면 배포하지 않는다.

위니브 프렌즈 캐릭터와 그림 © WENIV (만드는 방법: `scripts/build-characters.py`).
