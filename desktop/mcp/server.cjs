// wecut MCP 서버: Claude Desktop·Claude Code·ChatGPT Desktop이 영상을 편집하는 통로 (Model Context Protocol, 표준 입출력).
//
// AI 앱이 wecut 실행 파일을 Node 모드(ELECTRON_RUN_AS_NODE=1)로 이 파일과 함께 띄운다. 따로 Node를 설치하지 않아도 된다.
// 설정은 앱 메뉴 AI → Claude Desktop에 연결… / Claude Code에 연결… / ChatGPT Desktop에 연결…이 넣는다
// (main/claudeConfig.cjs, main/claudeCodeConfig.cjs, main/chatgptConfig.cjs). 앱은 TOOLS의 읽기 도구 이름을 Claude Code 창 허락에 쓴다.
//   wecut.exe <이 파일> --user-data <앱 사용자 데이터 폴더> [--app <개발 실행의 앱 폴더>]
// 표준 출력에는 프로토콜 메시지(한 줄에 JSON 하나)만 쓴다. 기록은 표준 오류로 남긴다.
//
// 편집은 모두 켜져 있는 앱(꺼져 있으면 켠다)의 편집 화면이 한다. 사용자는 AI가 편집하는 모습을 앱에서 보고 Ctrl+Z로 되돌린다.
// 설치판에서는 이 파일만 app.asar 밖(app.asar.unpacked)에 두고, 나머지는 app.asar 안에서 읽는다.
const path = require("node:path");
const { spawn } = require("node:child_process");
const readline = require("node:readline");
const { pathToFileURL } = require("node:url");

/** 앱 파일이 있는 곳 (설치판: resources/app.asar, 개발: 저장소 맨 위) */
const APP_ROOT = path.join(__dirname.replace(/app\.asar\.unpacked(?=[\\/]|$)/, "app.asar"), "../..");

const appVersion = () => {
  try {
    return require(path.join(APP_ROOT, "package.json")).version;
  } catch {
    return "0.0.0";
  }
};

const SERVER_INFO = { name: "wecut", title: "wecut", version: appVersion() };
const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

const INSTRUCTIONS = `wecut은 영상 편집기다. 이 연결로 사용자 컴퓨터의 영상을 컷 편집하고, 무음을 자르고, 음량을 맞추고, 자막과 위니브 캐릭터를 넣고, 말에 맞춰 장표를 얹는다.
- 편집은 사용자 화면의 wecut 앱에서 바로 일어난다 (앱이 꺼져 있으면 켠다). 사용자는 편집되는 모습을 보며 Ctrl+Z로 되돌린다. 원본 영상 파일은 절대 바뀌지 않는다.
- 저장(save_project)과 영상 내보내기(export_video)는 사용자가 부탁했을 때만 한다.
- project를 비우면 지금 보는 탭이다. 다른 영상은 open_video로 연다.
- 사용자가 준 영상이 AI가 볼 수 있는 폴더 밖이면 request_folder_access로 허락을 받는다 (앱의 설정 파일을 직접 고치지 않는다).
- 시간은 모두 "편집된 결과 영상" 기준 초(예: 62.5) 또는 분:초(예: "1:02.5")다. 자르면 뒤 시간이 당겨지므로 고친 뒤에는 다시 읽는다.
- 자막·캐릭터·대본은 원본 영상의 시간에 붙어 있다. 클립을 복제하거나(insert_clips) 순서를 바꾸면 같은 원본이 결과 영상 여러 곳에 보이고, 그 자막·캐릭터는 자리마다 함께 보인다: 하나를 고치거나 지우면(대본으로 자르기도) 다른 자리도 함께 바뀌고, 결과 글이 그 사실을 알린다. 한 자리만 따로 두려면 add_subtitles·add_character로 새로 넣는다.
- 내용을 알려면 transcribe(음성 인식)로 대본을 만들고 read_transcript로 읽는다. [번호]가 문장 번호다.
  영상에 나오는 이름·용어(게임·제품·사람 이름 등)를 알면 처음부터 transcribe의 vocabulary로 단어장을 준다. 대본에 낱말(?)로 보이는 것은 엔진이 자신 없어 한 낱말이니 앞뒤 뜻으로 고르고, 이름이 틀렸으면 vocabulary + from·to로 그 구간만 다시 인식한다.
- 컷 편집: NG·되풀이·말 더듬기·필요 없는 말은 cut의 segments(문장 번호)나 words({segment, text})로 자른다. 시간 구간은 ranges. 무음은 find_silences로 보고 remove_silence로 자른다.
- 말소리 없는 영상(음악만 깐 화면 녹화·게임 녹화): transcribe·find_silences·remove_silence는 쓰지 않는다 (음악 사이 틈을 무음으로 잘못 자른다). 이렇게 한다:
  1) 여러 파일이면 첫 파일을 open_video로 열고 나머지는 add_video의 paths로 한 번에 붙인다.
  2) screen_overview로 구간별 움직임·밝기·영상 이음매를 보고, get_frames(sheet: true, count 16~36)로 전체 장면을 한 장으로 본다.
  3) find_stills로 멈춘 곳을 보고 remove_stills로 자른다. 오래 멈춘 사이의 짧은 움직임(멈칫)도 함께 잘리고, 맨 끝 장면은 hold_end초(기본 2) 남는다.
     강의·설명 화면 녹화(말하는 영상)는 화면이 멈춰도 말을 한다: transcribe를 먼저 하면 find_stills·remove_stills가 말하는 곳은 남긴다.
  4) 자른 뒤 screen_overview를 다시 본다 (시간이 당겨진다). 장면이 바뀌는 정확한 시각은 find_scenes로 본다. 밤→낮처럼 밝기가 바뀌는 곳, 영상 이음매, 장면이 바뀌는 곳에 맞춰 add_subtitles로 짧은 자막을 넣고, 넣은 시각을 get_frames로 확인한다.
  5) 부탁받았으면 저장·내보내기 (quality는 normal이면 충분하다).
- 소리: audio_levels로 구간별 크기를 보고 set_volume(gain_db, + 크게 / - 작게, mute)으로 고친다. 전체를 고르게 하려면 set_loudness.
- 자막: 대본이 있으면 make_subtitles로 만든다 (되풀이된 문장·너무 짧은 조각·감탄사뿐인 자막은 저절로 걸러지고, 걸러 낸 것을 알려 준다). 고칠 때는 list_subtitles → edit_subtitles. 같은 낱말이 여러 자막에서 틀렸으면 replace_in_subtitles로 한 번에 바꾼다. 모양은 set_subtitle_style.
- 영상이 옆으로 누워 있으면 rotate_video로 세운다 (자막·캐릭터를 넣기 전에).
- 클립 순서는 move_clip, 클립 복제·다른 자리에 한 번 더·잘라 낸 곳 되살리기는 insert_clips(원본 시간). 자막을 나누고 합칠 때는 split_subtitle·merge_subtitles.
- 캐릭터·그림: list_characters로 이름을 보고 add_character. 위니브 프렌즈 이모티콘(예: 라이캣 엄지척, 베니 당황)과 화살표·강조, 빈 말풍선·판, 영상·컴퓨터·돈·효과 그림이 있다. 말의 뜻에 맞는 것을 골라 짧게(2~4초) 넣고, 너무 자주 넣지 않는다. 빈 말풍선·판 위에는 add_text로 글자를 얹는다. 자막이 아래 가운데에 있으니 캐릭터는 보통 오른쪽 아래·왼쪽 아래에 둔다. 제목·강조 글은 add_text.
- 장표(말에 맞춰 넘어가는 발표 화면): "말에 맞춰 장표 만들어 줘"라고 하면 이렇게 한다.
  1) transcribe → read_transcript로 무엇을 언제 말하는지 본다. 컷 편집을 할 거면 먼저 끝낸다 (자르면 시간이 당겨진다).
  2) 말의 흐름을 주제별로 나눠 장표 한 장씩 정한다 (보통 20~60초에 한 장, 제목 장 포함). 장표의 start는 그 주제를 말하기 시작하는 문장의 시작 시각이다.
  3) add_slides의 slides에 [{ start, html }]을 준다. html은 1920×1080 한 화면을 채우는 HTML이다 (body 안 조각이나 문서 전체). 공통 서식은 css에 한 번만.
     말을 그대로 옮기지 말고 핵심 낱말·짧은 문장·숫자·도식으로 요약한다. 글자는 크게(본문 44px 이상, 제목 72px 이상), 여백을 넉넉히.
     인터넷 주소(외부 글꼴·그림·스크립트)는 막혀 있다: 그림은 SVG를 html 안에 직접 그린다. 글꼴은 Pretendard가 들어 있다.
  4) layout: full(화면 가득, 말하는 사람은 소리만) 또는 side(장표를 오른쪽에 크게, 왼쪽에 원래 화면). 얼굴이 나오는 영상이면 side가 어울린다.
  5) get_frames로 몇 장면을 보고 글이 넘치거나 겹치면 add_slides로 다시 그린 뒤 remove_overlays로 앞의 장표를 지운다.
  넣은 장표는 브라우저로 여는 발표 파일(.html)로도 원본 영상 옆에 저장된다.
- get_frames로 장면 그림을 보며 확인할 수 있다 (자막·캐릭터·장표가 얹힌 모습).
- 할 일을 마치면 무엇을 바꿨는지 짧게 알려 준다.`;

const pathProperty = (description) => ({ type: "string", description });
const PROJECT = pathProperty('어느 프로젝트인지 (선택, 비우면 지금 보는 탭). 영상 파일·.wnv 경로(절대 또는 AI가 볼 영상 폴더 기준), 또는 "tab:번호"');
const TIME = (description) => ({ type: ["number", "string"], description: `${description} (결과 영상 기준 초, 또는 "분:초")` });
const read = { readOnlyHint: true };
const edit = { destructiveHint: false, idempotentHint: false };
const RANGE_PROPS = { from: TIME("이 시각부터 (선택)"), to: TIME("이 시각까지 (선택)") };
const PLACEMENT = {
  position: { type: "string", enum: ["top-left", "top", "top-right", "left", "center", "right", "bottom-left", "bottom", "bottom-right"], description: "자리" },
  x: { type: "number", minimum: 0, maximum: 1, description: "가운데 x (화면 너비 비율 0~1, position 대신)" },
  y: { type: "number", minimum: 0, maximum: 1, description: "가운데 y (화면 높이 비율 0~1)" },
  size: { type: "number", description: "높이: 화면 높이의 % (예: 35)" },
  animation: { type: "string", enum: ["none", "fade", "slide", "bounce"], description: "나타나는 움직임: none 그대로, fade 서서히, slide 아래에서 올라오기, bounce 통통 튀기" },
};

const TOOLS = [
  {
    name: "list_media",
    title: "영상 목록",
    description: "AI가 볼 수 있는 영상 폴더의 영상·프로젝트(.wnv) 파일과 지금 wecut에 열린 프로젝트.",
    inputSchema: { type: "object", properties: { folder: pathProperty("이 폴더만 (선택, 영상 폴더 안)") } },
    annotations: read,
  },
  {
    name: "request_folder_access",
    title: "폴더 보기 허락 받기",
    description:
      "AI가 볼 수 있는 폴더 밖의 영상을 다뤄야 할 때 쓴다. wecut 앱에 '이 폴더를 보게 할까요?' 확인 창을 띄우고, 사용자가 허락하면 그 폴더를 AI가 볼 영상 폴더에 더한다 (앱이 꺼져 있으면 켠다). 파일 경로를 주면 그 파일이 든 폴더. 사용자가 거절하면 그 폴더는 다루지 않는다.",
    inputSchema: {
      type: "object",
      properties: { path: pathProperty("볼 폴더 또는 그 안의 파일 (절대 경로)"), reason: { type: "string", description: "왜 필요한지 한 줄 (확인 창에 보인다)" } },
      required: ["path"],
    },
    annotations: { destructiveHint: false, idempotentHint: true },
  },
  {
    name: "get_open_projects",
    title: "열린 프로젝트",
    description: "지금 wecut 탭에 열린 프로젝트들 (지금 보는 탭, 원본 영상, 저장 안 한 편집).",
    inputSchema: { type: "object", properties: {} },
    annotations: read,
  },
  {
    name: "open_video",
    title: "영상 열기",
    description: "영상 파일이나 .wnv 프로젝트를 wecut 탭으로 연다 (앱이 꺼져 있으면 켠다). 영상은 새 프로젝트가 된다.",
    inputSchema: { type: "object", properties: { path: pathProperty("영상(.mp4 .mov …) 또는 .wnv 경로") }, required: ["path"] },
    annotations: { destructiveHint: false, idempotentHint: true }, // 파일은 안 바꾸지만 화면(탭·재생 위치)을 바꾸므로 묻지 않는 읽기 도구에 넣지 않는다
  },
  {
    name: "read_project",
    title: "프로젝트 보기",
    description: "결과 영상 길이, 원본 영상, 클립(결과 시간 ← 원본 시간, 음량), 자막 수·모양, 캐릭터·글자 목록, 소리 설정.",
    inputSchema: { type: "object", properties: { project: PROJECT } },
    annotations: read,
  },
  {
    name: "transcribe",
    title: "음성 인식 (대본 만들기)",
    description:
      "영상의 말을 글로 바꿔 대본(문장·낱말 시간)을 만든다. 이 컴퓨터에서 인식한다 (그래픽 카드가 있으면 16분 영상에 1분 안팎, 처음엔 모델 내려받기). 오래 걸리면 진행률·남은 시간만 돌려주니 잠시 뒤 다시 부르면 이어서 기다린다. 끝나면 read_transcript로 읽는다. " +
      "고유명사·용어(사람·게임·제품 이름)를 잘못 알아들으면 vocabulary로 단어장을 준다: 대본 전체를 다시 만들거나, from·to를 함께 주면 그 구간만 다시 인식해 대본의 그 부분을 바꾼다.",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT,
        model: { type: "string", enum: ["large-v3-turbo", "small"], description: "large-v3-turbo(정확, 기본) 또는 small(빠름)" },
        vocabulary: { type: ["string", "array"], items: { type: "string" }, description: '단어장: 영상에 나오는 이름·용어 (예: "한칸, 헐크, 에임, 징검다리" 또는 배열). 프로젝트에 저장되어 다음 인식에도 쓴다. 빈 글이면 단어장을 지운다.' },
        ...RANGE_PROPS,
        redo: { type: "boolean", description: "대본이 있어도 처음부터 다시 인식한다" },
        wait_seconds: { type: "integer", minimum: 0, maximum: 600, description: "기다릴 최대 초 (기본 80). AI 앱이 오래 기다릴 수 있으면(Claude Code 등) 크게 준다" },
      },
    },
    annotations: read,
  },
  {
    name: "read_transcript",
    title: "대본 읽기",
    description: "[문장 번호] 결과 영상 시간  글. 같은 원본이 여러 곳에 보이면(클립 복제·순서 바꾸기) 시간을 \"0:05.00–0:07.00, 0:25.00–0:27.00\"처럼 자리마다 적는다. 이미 잘린 낱말은 ~~ ~~로 보인다. 긴 영상은 from·to로 나눠 읽는다.",
    inputSchema: { type: "object", properties: { project: PROJECT, ...RANGE_PROPS } },
    annotations: read,
  },
  {
    name: "find_silences",
    title: "무음 찾기",
    description: "말이 없는 구간을 찾는다 (바꾸지 않는다). 기준 소리 크기는 영상에 맞춰 저절로 정한다.",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT,
        min_silence: { type: "number", description: "이보다 긴 무음만 (초, 기본 0.6)" },
        padding: { type: "number", description: "말 앞뒤에 남길 틈 (초, 기본 0.15)" },
        threshold_db: { type: "number", description: "이보다 작은 소리를 무음으로 (dBFS, 예: -40. 비우면 자동)" },
        ...RANGE_PROPS,
      },
    },
    annotations: read,
  },
  {
    name: "find_stills",
    title: "멈춘 화면 찾기",
    description:
      "화면이 한동안 움직이지 않는 구간을 찾는다 (바꾸지 않는다). 말소리 없이 음악만 깐 화면 녹화·게임 녹화처럼 무음 자르기를 쓸 수 없는 영상용. 화면이 소리보다 먼저 끝나는 녹화의 꼬리도 찾는다. 처음엔 화면 분석에 영상 1분당 몇 초 걸린다.",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT,
        min_still: { type: "number", description: "이보다 오래 멈춘 화면만 (초, 기본 1.5)" },
        min_motion: { type: "number", description: "오래 멈춘 곳 사이(또는 영상 처음·끝)에서 이보다 짧게 움직인 곳은 멈칫으로 보고 함께 자른다 (초, 기본 2, 0이면 안 함)" },
        hold_end: { type: "number", description: "결과 영상 맨 끝의 멈춘 화면은 이만큼 남긴다 (끝 장면, 초, 기본 2)" },
        hold_start: { type: "number", description: "결과 영상 맨 처음의 멈춘 화면은 이만큼 남긴다 (여는 장면, 초, 기본 0)" },
        keep: { type: "number", description: "멈춘 구간 앞뒤에 남길 틈 (초, 기본 0.3). 멈췄다 다시 움직이는 숨 고르기" },
        threshold_percent: { type: "number", description: "바뀐 점이 화면의 이 %보다 적으면 멈춘 것으로 (기본 0.3. 마우스 포인터만 움직이는 곳까지 자르려면 1~2)" },
        keep_speech: { type: "boolean", description: "말하는 곳은 화면이 멈춰도 남긴다 (기본 true. 대본이 있으면 낱말 자리로 남기고, 대본 없이 말소리처럼 끊기는 소리가 있으면 remove_stills가 멈춘다. 음악·효과음뿐이면 false)" },
        ...RANGE_PROPS,
      },
    },
    annotations: read,
  },
  {
    name: "screen_overview",
    title: "화면 훑어보기",
    description:
      "결과 영상을 구간(기본 10초)으로 나눠 화면 움직임 %, 밝기(0~100, 밤·낮), 멈춤·화면 없음, 원본 위치, 영상 이음매를 보여 준다. 말소리 없는 영상에서 장면이 바뀌는 곳을 알아 자막 자리를 정할 때 쓴다.",
    inputSchema: { type: "object", properties: { project: PROJECT, section: { type: "number", description: "구간 길이 초 (선택)" }, ...RANGE_PROPS } },
    annotations: read,
  },
  {
    name: "find_scenes",
    title: "장면 바뀌는 곳 찾기",
    description:
      "화면이 실제로 바뀌는 시각을 0.1초 단위로 돌려준다: 장면 바뀜(화면 대부분이 한순간에 바뀜 — 메뉴·지도 화면 들어가기·나오기, 장면 넘김), 밝기 바뀜(암전·밤낮), 멈춤 시작·다시 움직임, 영상 이음매. 말과 화면이 바뀌는 때는 몇 초씩 다르니 구간 제목·자막은 이 시각에 맞춘다. 처음엔 화면 분석에 영상 1분당 몇 초 걸린다.",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT,
        sensitivity: { type: "string", enum: ["low", "normal", "high"], description: "high면 작은 장면 바뀜도 (기본 normal)" },
        ...RANGE_PROPS,
      },
    },
    annotations: read,
  },
  {
    name: "audio_levels",
    title: "소리 크기",
    description: "구간마다 말소리 크기와 가장 큰 소리 (dBFS). 음량을 맞출 때 본다.",
    inputSchema: { type: "object", properties: { project: PROJECT, section: { type: "number", description: "구간 길이 초 (선택)" } } },
    annotations: read,
  },
  {
    name: "get_frames",
    title: "장면 보기",
    description:
      "결과 영상의 장면 그림을 본다 (자막·캐릭터가 얹힌 모습). times를 주거나 count장을 고르게 뽑는다 (최대 8장). sheet: true면 최대 36장을 시각을 적은 바둑판 한 장으로 모아 긴 영상 전체를 훑어본다. 작은 글자가 안 읽히면 region으로 그 부분만 크게 본다.",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT,
        times: { type: "array", items: { type: ["number", "string"] }, maxItems: 36, description: "볼 시각들 (sheet가 아니면 8개까지)" },
        count: { type: "integer", minimum: 1, maximum: 36, description: "times 대신 고르게 몇 장 (기본 4, sheet면 16. sheet가 아니면 8장까지)" },
        sheet: { type: "boolean", description: "여러 장면을 바둑판 한 장으로 모은다" },
        region: {
          type: ["string", "object"],
          description:
            '화면 일부만 원본 해상도로 크게 본다 (게임 안 글자·메뉴·작은 글씨 읽기, 최대 8장): "top-left" "top" "top-right" "left" "center" "right" "bottom-left" "bottom" "bottom-right"(각각 화면의 1/4 넓이) 또는 { x, y, width, height } (화면 비율 0~1)',
          properties: { x: { type: "number" }, y: { type: "number" }, width: { type: "number" }, height: { type: "number" } },
        },
        ...RANGE_PROPS,
        width: { type: "integer", minimum: 160, maximum: 1280, description: "그림 너비 px (기본 640, sheet면 칸 너비 기본 320)" },
      },
    },
    annotations: read,
  },
  {
    name: "list_subtitles",
    title: "자막 보기",
    description: "자막 [번호] 결과 영상 시간  글. 같은 자막이 여러 곳에 보이면(클립 복제·순서 바꾸기) 시간을 자리마다 쉼표로 적는다.",
    inputSchema: { type: "object", properties: { project: PROJECT, ...RANGE_PROPS } },
    annotations: read,
  },
  {
    name: "list_characters",
    title: "캐릭터 목록",
    description: "넣을 수 있는 그림 이름: 위니브 프렌즈 이모티콘, 화살표·강조, 빈 말풍선·판, 영상·컴퓨터·돈·효과·제주 그림, 사용자가 넣은 그림. 자리·움직임 이름도 알려 준다.",
    inputSchema: { type: "object", properties: { query: { type: "string", description: "찾을 낱말 (선택, 예: 라이캣, 놀람, 화살표, 클릭)" } } },
    annotations: read,
  },
  {
    name: "cut",
    title: "자르기",
    description:
      "결과 영상에서 잘라 낸다 (뒤가 당겨진다). ranges: 시간 구간, segments: 대본 문장 번호(문장과 앞뒤 쉼을 함께 잘라 이음매가 자연스럽다), words: 문장 속 낱말 [{ segment, text }] (예: '어', '그러니까'). 여러 가지를 함께 줄 수 있다.",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT,
        ranges: { type: "array", items: { type: "object", properties: { start: TIME("시작"), end: TIME("끝") }, required: ["start", "end"] } },
        segments: { type: "array", items: { type: ["integer", "string"] }, description: "자를 대본 문장 번호 (영상이 여럿이면 'm2:12')" },
        words: { type: "array", items: { type: "object", properties: { segment: { type: ["integer", "string"] }, text: { type: "string" } }, required: ["segment", "text"] }, description: "자를 낱말 (대본에 적힌 그대로)" },
      },
    },
    annotations: { destructiveHint: true },
  },
  {
    name: "remove_silence",
    title: "무음 자르기",
    description: "말이 없는 구간을 잘라 낸다 (말 앞뒤에 padding만큼 남긴다). find_silences와 같은 값을 쓴다.",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT,
        min_silence: { type: "number", description: "이보다 긴 무음만 자른다 (초, 기본 0.6)" },
        padding: { type: "number", description: "말 앞뒤에 남길 틈 (초, 기본 0.15)" },
        threshold_db: { type: "number", description: "무음 기준 (dBFS, 비우면 자동)" },
        ...RANGE_PROPS,
      },
    },
    annotations: { destructiveHint: true },
  },
  {
    name: "remove_stills",
    title: "멈춘 화면 자르기",
    description: "화면이 한동안 움직이지 않는 구간을 잘라 낸다 (앞뒤에 keep만큼 남긴다). find_stills와 같은 값을 쓴다. 맨 끝 장면은 hold_end초(기본 2) 남는다. 더 남기고 싶은 곳은 from·to로 빼거나 cut의 ranges로 직접 자른다.",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT,
        min_still: { type: "number", description: "이보다 오래 멈춘 화면만 (초, 기본 1.5)" },
        min_motion: { type: "number", description: "오래 멈춘 곳 사이(또는 영상 처음·끝)에서 이보다 짧게 움직인 곳은 멈칫으로 보고 함께 자른다 (초, 기본 2, 0이면 안 함)" },
        hold_end: { type: "number", description: "결과 영상 맨 끝의 멈춘 화면은 이만큼 남긴다 (끝 장면, 초, 기본 2)" },
        hold_start: { type: "number", description: "결과 영상 맨 처음의 멈춘 화면은 이만큼 남긴다 (여는 장면, 초, 기본 0)" },
        keep: { type: "number", description: "멈춘 구간 앞뒤에 남길 틈 (초, 기본 0.3). 멈췄다 다시 움직이는 숨 고르기" },
        threshold_percent: { type: "number", description: "바뀐 점이 화면의 이 %보다 적으면 멈춘 것으로 (기본 0.3. 마우스 포인터만 움직이는 곳까지 자르려면 1~2)" },
        keep_speech: { type: "boolean", description: "말하는 곳은 화면이 멈춰도 남긴다 (기본 true. 대본이 있으면 낱말 자리로 남기고, 대본 없이 말소리처럼 끊기는 소리가 있으면 remove_stills가 멈춘다. 음악·효과음뿐이면 false)" },
        ...RANGE_PROPS,
      },
    },
    annotations: { destructiveHint: true },
  },
  {
    name: "set_volume",
    title: "음량",
    description: "구간(start~end, 없으면 전체) 또는 클립 하나(clip)의 음량을 원래보다 gain_db만큼 키우거나(+) 줄인다(-). mute: true면 소리를 끈다.",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT,
        start: TIME("시작 (선택)"),
        end: TIME("끝 (선택)"),
        clip: { type: "integer", minimum: 1, description: "이 클립만 (read_project의 [번호], start·end 대신). 나눠 둔 클립을 이웃과 합치지 않는다" },
        gain_db: { type: "number", minimum: -30, maximum: 20, description: "dB (+6은 약 두 배 크게, -6은 절반)" },
        mute: { type: "boolean" },
      },
    },
    annotations: edit,
  },
  {
    name: "set_loudness",
    title: "소리 고르게",
    description: "내보낼 때 전체 소리 크기를 고르게 맞춘다 (라우드니스, 유튜브 기준 -14 LUFS).",
    inputSchema: { type: "object", properties: { project: PROJECT, normalize: { type: "boolean", description: "켜기(기본 true)" }, target_lufs: { type: "number", description: "목표 (기본 -14)" } } },
    annotations: edit,
  },
  {
    name: "rotate_video",
    title: "화면 돌리기",
    description:
      "옆으로 누워 보이는 영상을 세운다(가로로 보이는 것을 세로로). 원본 파일마다 적용되어 그 파일에서 나온 클립이 모두 함께 돌아가고, 첫 영상을 90° 돌리면 결과 화면의 가로·세로도 바뀐다. 내보낸 영상에도 적용된다. 돌린 뒤 get_frames로 사람·글자가 바로 섰는지 본다.",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT,
        degrees: { type: "integer", enum: [90, 180, -90], description: "지금 모습에서 시계 방향으로 더 돌릴 각도 (기본 90, -90은 반시계 방향)" },
        clip: { type: "integer", minimum: 1, description: "이 클립의 원본만 (read_project의 [번호]). 비우면 프로젝트의 모든 영상" },
      },
    },
    annotations: edit,
  },
  {
    name: "move_clip",
    title: "클립 순서 바꾸기",
    description: "클립(read_project의 [번호])을 to번째 자리로 옮긴다. 그 장면에 붙은 자막·캐릭터도 함께 옮겨진다. 사용자가 화면에서 하는 '앞으로/뒤로 옮기기'와 같다.",
    inputSchema: { type: "object", properties: { project: PROJECT, clip: { type: "integer", minimum: 1, description: "옮길 클립 번호" }, to: { type: "integer", minimum: 1, description: "옮긴 뒤 그 클립의 번호" } }, required: ["clip", "to"] },
    annotations: edit,
  },
  {
    name: "insert_clips",
    title: "원본 구간 넣기 (복제·되살리기)",
    description:
      "원본 영상의 구간을 클립으로 at(결과 영상 시각, 없으면 맨 끝)에 끼워 넣는다. 클립 복제, 다른 자리에 한 번 더 넣기, 잘라 낸 곳 되살리기에 쓴다. 시간은 원본 영상 기준(read_project의 '← 원본 시간'). at이 클립 가운데면 거기서 나눈다.",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT,
        items: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            properties: {
              media: { type: "string", description: "원본 영상 (read_project의 m1 등, 또는 파일 이름)" },
              start: { type: ["number", "string"], description: "원본 시간 시작 (초 또는 \"분:초\")" },
              end: { type: ["number", "string"], description: "원본 시간 끝" },
              gain_db: { type: "number", description: "음량 (선택)" },
              mute: { type: "boolean" },
            },
            required: ["media", "start", "end"],
          },
        },
        at: TIME("넣을 자리 (선택, 비우면 맨 끝)"),
      },
      required: ["items"],
    },
    annotations: edit,
  },
  {
    name: "make_subtitles",
    title: "자막 만들기",
    description: "대본으로 자막을 만든다. 결과 영상에 남은 말만 쓰고, 한 자막은 max_chars 글자 안에서 낱말 단위로 끊는다. replace(기본 true)면 그 범위의 있던 자막을 바꾼다.",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT,
        max_chars: { type: "integer", minimum: 6, maximum: 60, description: "한 자막 최대 글자 (기본 20)" },
        replace: { type: "boolean" },
        keep_punctuation: { type: "boolean", description: "마침표·쉼표를 남긴다 (기본 false)" },
        clean: { type: "boolean", description: "음성 인식이 지어낸 자막(15초 안에 되풀이된 문장, 말할 수 없을 만큼 짧은 조각, 감탄사·효과음뿐인 글)을 거르고 짧은 글이 6초 넘게 보이면 끝을 당긴다 (기본 true). 걸러 낸 것은 결과에 적힌다" },
        ...RANGE_PROPS,
      },
    },
    annotations: edit,
  },
  {
    name: "add_subtitles",
    title: "자막 넣기",
    description: "자막을 넣는다. 시간은 결과 영상 기준. 줄바꿈은 \\n.",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT,
        items: { type: "array", minItems: 1, items: { type: "object", properties: { start: TIME("시작"), end: TIME("끝"), text: { type: "string" } }, required: ["start", "end", "text"] } },
      },
      required: ["items"],
    },
    annotations: edit,
  },
  {
    name: "edit_subtitles",
    title: "자막 고치기",
    description: "자막의 글이나 시간을 고친다 (list_subtitles의 번호). start나 end 하나만 주면 다른 끝은 그 시각에 맞는 자리(여러 곳에 보이면 그중 가까운 자리)의 것을 쓴다.",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT,
        items: { type: "array", minItems: 1, items: { type: "object", properties: { id: { type: "integer" }, text: { type: "string" }, start: TIME("새 시작"), end: TIME("새 끝") }, required: ["id"] } },
      },
      required: ["items"],
    },
    annotations: edit,
  },
  {
    name: "replace_in_subtitles",
    title: "자막 찾아 바꾸기",
    description: "여러 자막에 같은 잘못(예: 헬크 → 헐크)이 있을 때 한 번에 바꾼다. 바뀐 자막 번호와 앞뒤 글을 돌려준다. ids나 from·to로 범위를 좁힐 수 있다.",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT,
        find: { type: "string", description: "찾을 글" },
        replace: { type: "string", description: "바꿀 글 (빈 글이면 지운다)" },
        whole_word: { type: "boolean", description: "낱말 전체가 같을 때만 (앞뒤에 글자가 붙지 않은 곳만, 기본 false: '헬크가'의 '헬크'도 바꾼다)" },
        ignore_case: { type: "boolean", description: "영문 대소문자를 가리지 않는다" },
        regex: { type: "boolean", description: "find를 정규식으로 (replace에서 $1 등을 쓸 수 있다)" },
        ids: { type: "array", items: { type: "integer" }, description: "이 자막들에서만" },
        ...RANGE_PROPS,
      },
      required: ["find", "replace"],
    },
    annotations: edit,
  },
  {
    name: "split_subtitle",
    title: "자막 나누기",
    description: "자막 하나를 둘로 나눈다. at(결과 영상 시각)에서 시간을, split_at(글자 번호, 0부터 센 그 자리 앞에서)에서 글을 나눈다. 하나만 주면 다른 쪽은 비율로 맞추고(글은 가까운 띄어쓰기), 둘 다 없으면 가운데에서.",
    inputSchema: { type: "object", properties: { project: PROJECT, id: { type: "integer" }, at: TIME("나눌 시각 (선택)"), split_at: { type: "integer", minimum: 1, description: "글을 나눌 글자 번호 (선택)" } }, required: ["id"] },
    annotations: edit,
  },
  {
    name: "merge_subtitles",
    title: "자막 합치기",
    description: "자막 여럿(같은 원본에 붙은 것)을 하나로 합친다. 글은 띄어 이어 붙이고 시간은 처음부터 끝까지. 번호는 가장 앞 자막의 것.",
    inputSchema: { type: "object", properties: { project: PROJECT, ids: { type: "array", minItems: 2, items: { type: "integer" } } }, required: ["ids"] },
    annotations: edit,
  },
  {
    name: "delete_subtitles",
    title: "자막 지우기",
    description: "자막을 지운다: ids, from~to 안의 자막, 또는 all.",
    inputSchema: { type: "object", properties: { project: PROJECT, ids: { type: "array", items: { type: "integer" } }, all: { type: "boolean" }, ...RANGE_PROPS } },
    annotations: { destructiveHint: true },
  },
  {
    name: "set_subtitle_style",
    title: "자막 모양",
    description: "자막 모양: preset(basic 흰 글자·검은 테두리, box 반투명 상자, yellow 노랑 예능, weniv 파란 상자, clean 그림자만), 크기(화면 높이 %), 색, 자리.",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT,
        preset: { type: "string", enum: ["basic", "box", "yellow", "weniv", "clean"] },
        size: { type: "number", description: "글자 크기: 화면 높이의 % (기본 5.8)" },
        position: { type: "string", enum: ["bottom", "top", "middle"] },
        margin: { type: "number", description: "가장자리에서 띄움: 화면 높이의 %" },
        color: { type: "string", description: '"#ffffff"' },
        outline_color: { type: "string" },
        box: { type: "boolean" },
        box_color: { type: "string" },
        bold: { type: "boolean" },
      },
    },
    annotations: edit,
  },
  {
    name: "add_character",
    title: "캐릭터 넣기",
    description: "위니브 캐릭터나 그림(화살표·말풍선 등)을 start부터 end(또는 duration초)까지 화면에 얹는다. 기본: 오른쪽 아래, 크기 38%, 통통 튀기.",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT,
        character: { type: "string", description: "그림 이름이나 id (list_characters, 예: 라이캣 엄지척, 화살표 오른쪽)" },
        start: TIME("나타나는 시각"),
        end: TIME("사라지는 시각 (선택)"),
        duration: { type: "number", description: "end 대신 보이는 시간 (초, 기본 4)" },
        ...PLACEMENT,
        flip: { type: "boolean", description: "좌우 뒤집기" },
      },
      required: ["character", "start"],
    },
    annotations: edit,
  },
  {
    name: "add_text",
    title: "글자 넣기",
    description: "제목·강조 글자 상자를 얹는다. 기본: 위 가운데, 파란 상자, 서서히.",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT,
        text: { type: "string" },
        start: TIME("나타나는 시각"),
        end: TIME("사라지는 시각 (선택)"),
        duration: { type: "number", description: "end 대신 보이는 시간 (초, 기본 3)" },
        ...PLACEMENT,
        size: { type: "number", description: "글자 크기: 화면 높이의 % (기본 7.5)" },
        color: { type: "string", description: '글자 색 "#ffffff"' },
        box: { type: "boolean", description: "바탕 상자 (기본 true)" },
        box_color: { type: "string", description: '상자 색 "#2e6ff2"' },
      },
      required: ["text", "start"],
    },
    annotations: edit,
  },
  {
    name: "add_slides",
    title: "장표 넣기",
    description:
      "AI가 HTML로 쓴 장표를 1920×1080 그림으로 그려 말에 맞춰 차례로 얹는다. 장표마다 start(그 주제를 말하기 시작하는 시각)를 주면 다음 장표가 나올 때까지 보인다. 원본 영상 옆에 발표 파일(.html)도 남긴다.",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT,
        title: { type: "string", description: "장표 묶음 제목 (발표 파일 이름에도 쓴다)" },
        slides: {
          type: "array",
          minItems: 1,
          maxItems: 60,
          description: "장표들 (시각 순서)",
          items: {
            type: "object",
            properties: {
              start: TIME("이 장표가 나타나는 시각"),
              end: TIME("사라지는 시각 (선택, 비우면 다음 장표까지·마지막은 끝까지)"),
              html: { type: "string", description: "1920×1080 한 화면 HTML (body 안 조각 또는 문서 전체). 외부 주소는 막혀 있으니 그림은 SVG로" },
            },
            required: ["start", "html"],
          },
        },
        css: { type: "string", description: "모든 장표에 함께 쓰는 CSS (선택)" },
        layout: { type: "string", enum: ["full", "side"], description: "full 화면 가득(기본), side 오른쪽에 크게(왼쪽에 원래 화면)" },
        ...PLACEMENT,
      },
      required: ["slides"],
    },
    annotations: edit,
  },
  {
    name: "update_overlay",
    title: "캐릭터·글자 고치기",
    description: "넣은 캐릭터·글자(read_project의 번호)의 시간·자리·크기·움직임·글을 고친다. start나 end 하나만 주면 다른 끝은 그 시각에 맞는 자리의 것을 쓴다.",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT,
        id: { type: "integer" },
        start: TIME("새 시작"),
        end: TIME("새 끝"),
        ...PLACEMENT,
        flip: { type: "boolean" },
        character: { type: "string", description: "다른 캐릭터로" },
        text: { type: "string" },
        color: { type: "string" },
        box: { type: "boolean" },
        box_color: { type: "string" },
      },
      required: ["id"],
    },
    annotations: edit,
  },
  {
    name: "remove_overlays",
    title: "캐릭터·글자 지우기",
    description: "넣은 캐릭터·글자를 지운다.",
    inputSchema: { type: "object", properties: { project: PROJECT, ids: { type: "array", items: { type: "integer" } }, all: { type: "boolean" } } },
    annotations: { destructiveHint: true },
  },
  {
    name: "add_video",
    title: "영상 이어 붙이기",
    description: "다른 영상을 프로젝트 끝(또는 처음)에 이어 붙인다. paths로 여러 영상을 차례대로 한 번에 붙인다.",
    inputSchema: {
      type: "object",
      properties: { project: PROJECT, path: pathProperty("붙일 영상 경로"), paths: { type: "array", items: { type: "string" }, maxItems: 50, description: "붙일 영상들 (이 차례로)" }, at: { type: "string", enum: ["end", "start"] } },
    },
    annotations: edit,
  },
  {
    name: "seek",
    title: "재생 위치",
    description: "사용자 화면의 재생 위치를 옮긴다 (보여 주고 싶은 곳). play: true면 재생한다.",
    inputSchema: { type: "object", properties: { project: PROJECT, time: TIME("옮길 시각"), play: { type: "boolean" } }, required: ["time"] },
    annotations: { destructiveHint: false, idempotentHint: true }, // 파일은 안 바꾸지만 화면(탭·재생 위치)을 바꾸므로 묻지 않는 읽기 도구에 넣지 않는다
  },
  {
    name: "undo",
    title: "되돌리기",
    description: "마지막 편집을 되돌린다 (Ctrl+Z와 같다).",
    inputSchema: { type: "object", properties: { project: PROJECT, steps: { type: "integer", minimum: 1, maximum: 50 } } },
    annotations: edit,
  },
  {
    name: "save_project",
    title: "프로젝트 저장",
    description: "편집 내용을 .wnv 프로젝트 파일로 저장한다 (사용자가 부탁했을 때만). path가 없으면 원래 자리, 처음이면 원본 영상 옆 '영상이름.wnv'.",
    inputSchema: { type: "object", properties: { project: PROJECT, path: pathProperty("저장할 .wnv 경로 (선택)") } },
    annotations: { destructiveHint: true },
  },
  {
    name: "export_video",
    title: "영상 내보내기",
    description: "편집한 영상을 MP4로 만든다 (사용자가 부탁했을 때만). 오래 걸리면 진행률만 돌려주니 export_status로 확인한다. 이미 있는 파일에는 쓰지 않는다.",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT,
        path: pathProperty("만들 .mp4 경로 (선택, 기본 원본 옆 '이름 (편집).mp4')"),
        quality: { type: "string", enum: ["high", "normal", "small"], description: "화질 (기본 normal)" },
        wait_seconds: { type: "integer", minimum: 0, maximum: 600, description: "기다릴 최대 초 (기본 80)" },
      },
    },
    annotations: { destructiveHint: false },
  },
  {
    name: "export_status",
    title: "내보내기 확인",
    description: "영상 내보내기 진행률·남은 시간 또는 결과.",
    inputSchema: { type: "object", properties: { project: PROJECT, wait_seconds: { type: "integer", minimum: 0, maximum: 600, description: "끝날 때까지 기다릴 최대 초 (기본 0)" } } },
    annotations: read,
  },
];

/**
 * 도구 결과 글의 상한 (desktop/video/commands.js의 TEXT_LIMIT와 같다). Claude Code는 기본 25,000토큰을 넘는 결과를 통째로 버린다.
 * 대본·자막은 명령이 이어 읽을 시각까지 알려 주며 나누고, 여기서는 나머지 도구를 위해 한 번 더 막는다.
 */
const TEXT_LIMIT = 24000;
/** 범위(from·to)가 없는 도구에서 결과를 줄이는 법 */
const NARROW = {
  list_media: "folder에 하위 폴더를 주어 나눠 보세요.",
  audio_levels: "section(구간 길이 초)을 늘려 다시 불러 주세요.",
};

/** 긴 결과는 줄 경계에서 자르고 범위를 좁히는 법을 알린다 */
const capText = (name, text) => {
  const value = String(text ?? "");
  if (value.length <= TEXT_LIMIT) return value;
  const tool = TOOLS.find((item) => item.name === name);
  const how = NARROW[name] || (tool?.inputSchema?.properties?.from ? "from·to로 범위를 좁혀 다시 불러 주세요." : "필요한 것만 골라 다시 물어봐 주세요.");
  const room = TEXT_LIMIT - 300;
  const cut = value.lastIndexOf("\n", room);
  const kept = value.slice(0, cut > 0 ? cut : room);
  return `${kept}\n… (결과가 ${value.length.toLocaleString("en-US")}자라 ${kept.length.toLocaleString("en-US")}자까지만 보여요. ${how})`;
};

const parseArgs = (argv) => {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--user-data") options.userDataDir = argv[(index += 1)];
    else if (argv[index] === "--app") options.appDir = argv[(index += 1)];
  }
  return options;
};

/** 앱을 켠다 (Node 모드 없이 같은 실행 파일로). 이미 켜져 있으면 켜진 앱이 받는다 (second-instance) */
const launchApp = ({ appDir }) => {
  if (!process.versions.electron) throw new Error("wecut 실행 파일로 띄운 연결에서만 앱을 켤 수 있어요.");
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(process.execPath, appDir ? [appDir, "--from-ai"] : ["--from-ai"], { detached: true, stdio: "ignore", env });
  child.on("error", () => {});
  child.unref();
};

const createServer = ({ userDataDir, appDir, write, launch }) => {
  // 도구 코드는 처음 쓸 때 읽는다 (initialize·tools/list는 바로 답한다)
  let loading = null;
  const load = () => {
    if (!loading) {
      loading = import(pathToFileURL(path.join(APP_ROOT, "desktop/mcp/tools.mjs")).href).then((module) => ({
        module,
        api: module.createTools({ userDataDir, launch: launch || (() => launchApp({ appDir })) }),
      }));
      loading.catch(() => {
        loading = null;
      });
    }
    return loading;
  };

  const callTool = async ({ name, arguments: args = {} } = {}) => {
    if (!TOOLS.some((tool) => tool.name === name)) return { content: [{ type: "text", text: `알 수 없는 도구: ${name}` }], isError: true };
    let module;
    try {
      const loaded = await load();
      module = loaded.module;
      const result = await loaded.api.tools[name](args || {});
      if (typeof result === "string") return { content: [{ type: "text", text: capText(name, result) }] };
      return { content: [{ type: "text", text: capText(name, result.text) }, ...(result.images || []).map((image) => ({ type: "image", data: image.data, mimeType: image.mimeType }))] };
    } catch (error) {
      // 사용자가 고칠 수 있는 문제(경로·번호·이미 있는 파일)는 AI에게 그대로 알린다
      const known = module && [module.ToolError, module.BridgeError].some((type) => error instanceof type);
      if (!known) process.stderr.write(`[wecut-mcp] ${name}: ${error.stack || error}\n`);
      return { content: [{ type: "text", text: known ? error.message : `처리하지 못했어요. ${error.message}` }], isError: true };
    }
  };

  const methods = {
    initialize: ({ protocolVersion } = {}) => ({
      protocolVersion: PROTOCOL_VERSIONS.includes(protocolVersion) ? protocolVersion : PROTOCOL_VERSIONS[0],
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO,
      instructions: INSTRUCTIONS,
    }),
    ping: () => ({}),
    "tools/list": () => ({ tools: TOOLS }),
    "tools/call": callTool,
  };

  /** 메시지 하나를 처리한다. 요청이면 답을 쓰고, 알림(id 없음)은 답하지 않는다. */
  const handle = async (message) => {
    if (!message || typeof message !== "object" || message.jsonrpc !== "2.0") {
      write({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } });
      return;
    }
    const { id, method, params } = message;
    const isRequest = id !== undefined && id !== null;
    if (!method) return;
    const run = Object.hasOwn(methods, method) ? methods[method] : null;
    if (!run) {
      if (isRequest) write({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
      return;
    }
    try {
      const result = await run(params);
      if (isRequest) write({ jsonrpc: "2.0", id, result });
    } catch (error) {
      if (isRequest) write({ jsonrpc: "2.0", id, error: { code: -32603, message: error.message } });
    }
  };

  return { handle };
};

const main = () => {
  const options = parseArgs(process.argv.slice(2));
  if (!options.userDataDir) {
    process.stderr.write("[wecut-mcp] --user-data <폴더>가 필요해요.\n");
    process.exit(2);
  }
  console.log = (...items) => process.stderr.write(`${items.join(" ")}\n`);
  console.warn = console.log;
  console.info = console.log;
  // AI 앱이 연결을 끊으면(표준 출력이 닫히면) 조용히 끝낸다
  process.stdout.on("error", (error) => {
    if (error.code === "EPIPE") process.exit(0);
  });
  const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
  const server = createServer({ ...options, userDataDir: path.resolve(options.userDataDir), write });
  // 같은 프로젝트를 연달아 고칠 때 순서가 섞이지 않게 차례로 처리한다
  let pending = Promise.resolve();
  const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  lines.on("line", (line) => {
    if (!line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      return;
    }
    for (const item of Array.isArray(message) ? message : [message]) pending = pending.then(() => server.handle(item));
  });
  lines.on("close", () =>
    pending.then(() => {
      process.exitCode = 0;
    })
  );
};

if (require.main === module) main();

module.exports = { TOOLS, TEXT_LIMIT, capText, createServer, INSTRUCTIONS };
