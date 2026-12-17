# wecut 웹 버전

## 2026-10-16 웹 개선과 검증

- 파일을 연 뒤 다른 프로그램이 원본을 수정하거나 지웠으면 덮어쓰지 않고 다른 이름으로 저장하도록 알린다.
- 확인창을 순서대로 열고, 초점·Tab 이동·단축키를 창 안에 유지한다. 화면 준비가 늦게 끝나도 확인창 뒤 편집기로 초점을 빼앗지 않는다.
- `npm run web:check`: 세 브라우저에서 확인창 이름·초점·Tab 이동·배경 단축키 차단을 검증한다.
- 빌드 뒤 `WEB_PRIVACY_BASE=https://배포주소 node scripts/web-privacy.mjs`로 실제 웹판의 열기·편집·저장과 문서 유출 방지를 검증한다. 합성 문서만 사용하고 접속 통계는 시험 응답으로 바꾼다.
- `WEB_CHECK_BASE=https://배포주소 npm run web:check`로 운영 웹판의 키보드 동작을 확인한다.
- GitHub Actions의 `web` 작업은 웹 관련 변경마다 같은 검증을 자동 실행한다.

데스크톱 wecut을 브라우저에서 쓰는 버전입니다. 화면은 데스크톱과 **같은 코드**(`desktop/renderer`, React, 편집 엔진 `desktop/video`)를 쓰고,
통로(데스크톱의 `desktop/preload.cjs` → `window.wnv`)만 `web/client/doc/bridge.js`로 바꿨습니다.

## 영상은 브라우저 밖으로 나가지 않습니다

웹판은 **영상·소리·대본·파일 이름을 어떤 서버로도 보내지 않습니다.** 영상 읽기·분석·음성 인식·내보내기를 모두 사용자의 브라우저 안에서 합니다
(`web/client/local`). 서버(`web/server`)는 화면 파일·글꼴·캐릭터 그림을 내주는 **정적 서버**일 뿐이고, `/api`도 올리기(PUT·POST)도 없습니다(405·404).

| 하는 일 | 웹판에서 하는 곳 (브라우저 안) | 쓰는 것 |
| --- | --- | --- |
| 영상 정보 읽기 (길이·크기·초당 장면·회전·편집 목록) | `local/mp4.js` | mp4box.js (BSD-3-Clause) |
| 소리 크기(무음 찾기·파형) | `local/analysis.js` | WebCodecs AudioDecoder |
| 타임라인 그림, 화면 움직임(멈춘 화면 찾기), 장면 | `local/analysis.js` | WebCodecs VideoDecoder, 캔버스 |
| 음성 인식 | `local/stt.js`, `local/stt.worker.js` (Web Worker) | transformers.js (Apache-2.0) + ONNX Runtime Web (MIT), Whisper (MIT) |
| 내보내기 (컷·음량·캐릭터·글자·자막, MP4) | `local/exporter.js` | WebCodecs VideoEncoder·AudioEncoder, mp4-muxer (MIT) |
| 소리 고르게 (-14 LUFS) | `local/loudness.js` | ITU-R BS.1770-4 측정 + 이득 + -1.5 dBFS 리미터 |
| 미리보기 재생 | 내 컴퓨터의 파일 (`blob:`) | `<video>` |

밖으로 나가는 요청은 둘뿐입니다 (CSP `connect-src`로도 막습니다: 이 사이트, 아래 두 곳):

- **위니브 애널리틱스 페이지뷰** (`dev.wenivops.co.kr`): 페이지를 열 때 한 번, 본문은 `{"url": origin + pathname}`뿐 (쿼리·해시·파일 정보 없음)
- **음성 인식 모델 내려받기** (Hugging Face, `GET`만): 처음 인식할 때 한 번 받아 브라우저 저장소(Cache Storage)에 둡니다. 소리는 올리지 않습니다

`npm run web:privacy`가 이것을 실제 브라우저로 확인합니다(아래 점검).

### 왜 이렇게 골랐나

- **ffmpeg.wasm을 쓰지 않았습니다.** 내보내기에 쓸 만한 빌드(x264 포함)는 GPL이라 웹판 전체에 소스 공개·고지 의무가 생기고, 내려받는 크기(약 30MB)와
  속도(그래픽 카드를 쓰지 못하는 wasm, 1080p 실시간보다 느림)도 나쁩니다. 대신 브라우저에 들어 있는 WebCodecs(그래픽 카드 부호화)를 쓰고,
  묶기·읽기는 허용 라이선스(MIT·BSD) 라이브러리로 했습니다.
- **MP4 계열(mp4·mov·m4v)만 엽니다.** 회사 영상 폴더(6,838개)의 99%가 mp4·mov입니다(mkv 4개). MKV·WebM·AVI는 "PC 설치형에서 돼요"로 안내합니다.
- **WebCodecs가 없는 브라우저**(오래된 Safari 등)는 열기·자막·캐릭터 편집·프로젝트 저장만 되고, 소리 분석·내보내기는 안내 글이 나옵니다(아무것도 올리지 않음).
- **H.264를 만들지 못하는 브라우저**는 VP9·AV1로, **AAC를 만들지 못하는 브라우저**(Firefox)는 Opus로 MP4에 담고 알려 줍니다.
- 부호화기가 B 장면을 쓰면(Windows Firefox) 디코딩 시간(DTS)을 매기고 ctts를 부호 있는 판(version 1)으로 고쳐, 영상이 늦게 시작하지 않게 합니다.
- Chromium(Edge)의 AudioDecoder는 음수 시간을 0으로 바꿔 버려서(편집 목록으로 앞을 건너뛰는 맥 화면 기록에서 소리가 0.87초 늦어짐), 디코더에는
  늘 1000초를 더한 시간을 넣고 나온 뒤 뺍니다.
- 음성 인식: WebGPU가 있으면 `정확하게`(Whisper large-v3-turbo, 약 760MB)와 `빠르게`(small, 약 250MB), 없으면 `빠르게`를 wasm으로(여러 스레드).
  교차 출처 격리(COOP·COEP 머리)로 wasm이 여러 스레드를 씁니다. ONNX Runtime의 wasm 파일은 이 사이트에서 내주고 CDN에서 받지 않습니다.

## 짜임

```
web/
  client/                 브라우저 화면 (Vite)
    index.html, host/     탭 틀: 메뉴 줄, 탭 줄(desktop/renderer/tabs 그대로), 탭마다 편집 화면 iframe
    doc.html, doc/        편집 화면: bridge.js(window.wnv 웹판)를 놓고 desktop/renderer/main.jsx를 띄운다
    shared/               영상 목록(media.js: 연 파일·분석 결과, 탭들이 함께), 파일 고르기·저장(files.js), 최근 파일·설정(store.js), 단축키(keys.js)
    local/                브라우저 안 영상 처리: mp4.js(읽기), decode.js(풀기), pcm.js(표본), analysis.js, loudness.js, exporter.js, stt.js·stt.worker.js
  server/server.mjs       정적 서버 (의존성 없이 node:http): 화면·글꼴(/app-fonts/)·캐릭터 그림(/characters/)·고지 글, GET·HEAD만
  Dockerfile, docker-compose.yml
```

| 데스크톱이 하던 일 | 웹에서 하는 곳 |
| --- | --- |
| 창·탭·창 제목, 닫을 때 저장할지 묻기 | 탭 틀 (`client/host`) |
| 앱 메뉴·메뉴 단축키 | 메뉴 줄 (`host/main.js`), 단축키 (`shared/keys.js`) |
| 영상·프로젝트 열기, 프로젝트·SRT 저장 | 브라우저 파일 접근 API (Chrome·Edge). 그 밖의 브라우저는 열기 창 + 내려받기 |
| 소리 크기·그림·화면 움직임·음성 인식·내보내기 (ffmpeg·whisper.cpp) | 이 브라우저 안 (`client/local`) |
| 최근 파일, 음성 인식 모델·화질 설정 | 이 브라우저의 IndexedDB·localStorage, 모델은 Cache Storage |
| 캐릭터 폴더(내 PNG), AI 연결 (Claude·ChatGPT, MCP), MKV·HEVC 등 | PC 설치형에만 있다. 메뉴는 같게 두고, 누르면 다운로드 페이지(위니버시티)를 알린다 |

### 영상과 프로젝트

- 영상 경로는 `web:<id>/<이름>`이고, id는 파일의 앞·가운데·뒤 2MB와 크기로 **이 컴퓨터에서** 만든 지문이라 같은 영상을 알아봅니다.
- 브라우저는 사용자가 고른 파일만 읽을 수 있어, 프로젝트(.wnv)를 다시 열면 원본 영상을 한 번 골라 달라고 묻습니다(같은 이름으로 짝짓기).
- 프로젝트에는 `web:` 경로와 함께 상대 경로를 영상 이름으로 적습니다. 그래서 프로젝트 옆에 같은 이름의 영상을 두면 PC 설치형에서도 열립니다.
- 내보낸 영상은 메모리에서 만들어 바로 저장합니다(파일 접근 API가 있으면 고른 파일에, 없으면 내려받기).

### 브라우저별

- **Chrome·Edge**: 모두 됩니다. H.264·AAC, 그래픽 카드 부호화, WebGPU 음성 인식. https에서는 연 파일에 그대로 저장(Ctrl+S)·최근 파일도.
- **Firefox**: 편집·내보내기·음성 인식 됩니다. 소리는 Opus로 담습니다(AAC 부호화가 없어요). 저장은 내려받기.
- **Safari 26 이상**: WebCodecs가 있어 같은 길로 돕니다. 그보다 오래된 Safari는 편집·프로젝트 저장만.
- 브라우저가 내주지 않는 단축키는 바꿨습니다: 새 탭 `Alt+N`, 탭 닫기 `Alt+W`.

## 개발

```bash
npm install
npm run web:dev      # 정적 서버(5199) + Vite 개발 서버(5198). 화면 코드는 고치면 바로 반영
npm run web:build    # dist-web/ 에 화면 빌드
npm run web:start    # 빌드한 화면 (PORT=8080)
npm test             # tests/web-local.test.mjs(브라우저 안 처리 중 Node에서 되는 것), tests/web-static.test.mjs(정적 서버) 포함
```

점검 (Playwright, `npx playwright install chromium firefox webkit`):

- `npm run web:privacy` (먼저 `npm run web:build`): **개인 정보 점검**. 정적 서버를 띄워 브라우저에는 `https://wecut.test`로 보이게 하고
  (애널리틱스도 실제처럼 나가게), Chromium·Firefox·WebKit(설치된 Edge가 있으면 Edge도)에서 시험 영상을 Ctrl+O로 열어 컷 여러 군데 → 무음 자르기 →
  자막 → 캐릭터 → 글자 → 소리 고르게 → Ctrl+E 내보내기 → 내려받기 → 프로젝트 저장까지 하면서 **모든 네트워크 요청을 적어**,
  우리 사이트로는 정적 GET뿐(`/api` 없음), 바깥은 애널리틱스 POST(본문 `{url}`뿐)와 모델 GET뿐이고, 어떤 요청에도 영상 바이트·파일 이름·자막 글이 없음을 단언합니다.
  내려받은 MP4는 장면 수·길이가 프로젝트와 같고, 번쩍임과 삐 소리가 반 장면(+12ms) 안이며, 자막·캐릭터가 보이고, -14 LUFS인지, 세로 영상의 방향이
  ffmpeg가 돌린 원본과 같은지 봅니다. Windows의 Playwright WebKit은 WebCodecs가 없어, 편집·저장과 "PC 설치형" 안내만 봅니다.
  `WEB_PRIVACY_STT=1`이면 음성 인식(모델을 받는다)까지, `WEB_PRIVACY_BROWSERS`로 브라우저를 고릅니다. 포트 `WEB_PRIVACY_PORT`(기본 5536).
- `npm run web:smoke`: 세 브라우저에서 OffscreenCanvas가 없는 경우까지 글자·자막·내보내기 PNG와 장면·장면 모음 JPEG를 실제로 만들고,
  글자가 실제로 그려졌는지(점 수·자리)와 대신 그린 그림이 기본 그림과 같은지 봅니다. 포트는 `WEB_SMOKE_PORT`(기본 아무 빈 포트).

## 웹판 올리기

`web/docker-compose.yml`로 띄웁니다. 앞단의 리버스 프록시(Traefik)가 https를 붙이는 것을 전제로 합니다. 주소와 네트워크 이름은 쓰는 환경에 맞게 바꿔 주세요.

```bash
cd web
docker compose up -d --build
```

컨테이너에는 사용자 파일이 남지 않습니다.

## 아직 하지 않는 것

- 로그인·접근 제한 (주소를 아는 사람은 누구나 쓸 수 있습니다. 필요하면 Traefik 미들웨어로 막습니다)
- 내 PNG 그림을 캐릭터로 넣기, AI 연결 (PC 설치형)
- MKV·WebM·AVI 열기, HEVC를 풀지 못하는 브라우저의 HEVC(아이폰) 영상 (PC 설치형)
- 아주 긴 영상(수 GB)의 내보내기: 결과를 메모리에서 만들므로 브라우저 메모리를 넘으면 실패할 수 있어요 (PC 설치형 권장)
- 브라우저를 닫았다 열 때 열려 있던 탭 다시 열기
