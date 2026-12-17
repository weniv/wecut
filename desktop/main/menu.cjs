// 앱 메뉴. 단축키는 Windows에서 Ctrl, Mac에서 Cmd다 (CmdOrCtrl).
// 편집 화면이 직접 받는 단축키(Space, S, Delete, 실행 취소 등)는 메뉴에 보이기만 하고(registerAccelerator: false) 화면에 맡긴다.
const { Menu, app } = require("electron");
const path = require("node:path");

const isMac = process.platform === "darwin";
const hint = (accelerator) => ({ accelerator, registerAccelerator: false });

/**
 * @param {{ recentFiles: string[], claudeConnected?: boolean, claudeCodeConnected?: boolean, chatgptConnected?: boolean, sttModel: string, sttModels: { id, label, ready }[], actions: object }} options
 */
const buildMenu = ({ recentFiles, claudeConnected = false, claudeCodeConnected = false, chatgptConnected = false, codexConnected = false, openaiConfigured = false, sttModel, sttModels = [], actions }) => {
  const send = (command) => () => actions.send(command);
  const recentItems = recentFiles.length
    ? [
        ...recentFiles.map((filePath) => ({ label: `${path.basename(filePath)}  —  ${path.dirname(filePath)}`, click: () => actions.openPaths([filePath]) })),
        { type: "separator" },
        { label: "목록 지우기", click: actions.clearRecent },
      ]
    : [{ label: "최근 파일 없음", enabled: false }];

  const template = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { label: "wecut 정보", click: actions.about },
              { type: "separator" },
              { role: "services", label: "서비스" },
              { type: "separator" },
              { role: "hide", label: "wecut 가리기" },
              { role: "hideOthers", label: "기타 가리기" },
              { role: "unhide", label: "모두 보기" },
              { type: "separator" },
              { role: "quit", label: "wecut 종료" },
            ],
          },
        ]
      : []),
    {
      label: "파일",
      submenu: [
        { label: "영상·프로젝트 열기…", accelerator: "CmdOrCtrl+O", click: actions.openDialog },
        { label: "새 창", accelerator: "CmdOrCtrl+Shift+N", click: actions.newWindow },
        { label: "최근 파일", submenu: recentItems },
        { type: "separator" },
        { label: "프로젝트 저장", accelerator: "CmdOrCtrl+S", click: send("save") },
        { label: "다른 이름으로 저장…", accelerator: "CmdOrCtrl+Shift+S", click: send("saveAs") },
        { type: "separator" },
        { label: "영상 이어 붙이기…", click: send("addVideo") },
        { type: "separator" },
        { label: "영상 내보내기 (MP4)…", accelerator: "CmdOrCtrl+E", click: send("export") },
        { label: "자막 파일로 내보내기 (SRT)…", click: send("subtitles:exportSrt") },
        { label: "자막 파일 가져오기 (SRT)…", click: send("subtitles:importSrt") },
        { label: "지금 장면을 그림으로 저장…", click: send("frame:save") },
        { type: "separator" },
        { label: isMac ? "Finder에서 보기" : "파일 위치 열기", click: actions.showInFolder },
        { type: "separator" },
        { label: "탭 닫기", accelerator: "CmdOrCtrl+W", click: actions.closeTab },
        { label: "창 닫기", accelerator: "CmdOrCtrl+Shift+W", click: actions.closeWindow },
        ...(isMac ? [] : [{ role: "quit", label: "끝내기" }]),
      ],
    },
    {
      label: "편집",
      submenu: [
        { label: "실행 취소", ...hint("CmdOrCtrl+Z"), click: send("edit:undo") },
        { label: "다시 실행", ...hint(isMac ? "Shift+CmdOrCtrl+Z" : "CmdOrCtrl+Y"), click: send("edit:redo") },
        { type: "separator" },
        // 글 칸에서는 글을, 타임라인에서는 고른 클립·구간·자막·캐릭터를 복사한다 (편집 화면이 copy·cut·paste 이벤트로 받는다)
        { role: "cut", label: "잘라내기" },
        { role: "copy", label: "복사" },
        { role: "paste", label: "붙여넣기 (재생 위치에)" },
        { label: "복제 (바로 뒤에)", ...hint("CmdOrCtrl+D"), click: send("edit:duplicate") },
        { type: "separator" },
        { label: "재생 위치에서 나누기", ...hint("1"), click: send("edit:split") },
        { label: "고른 블록 지우고 이어 붙이기", ...hint("2"), click: send("edit:rippleDelete") },
        { label: "고른 구간 잘라 내기", ...hint("Delete"), click: send("edit:delete") },
        { label: "구간 시작을 재생 위치로", ...hint("I"), click: send("mark:in") },
        { label: "구간 끝을 재생 위치로", ...hint("O"), click: send("mark:out") },
        { label: "고른 클립 앞으로 옮기기", ...hint("CmdOrCtrl+Shift+Left"), click: send("clip:earlier") },
        { label: "고른 클립 뒤로 옮기기", ...hint("CmdOrCtrl+Shift+Right"), click: send("clip:later") },
        { label: "화면을 오른쪽으로 90° 돌리기", click: send("clip:turnRight") },
        { label: "화면을 왼쪽으로 90° 돌리기", click: send("clip:turnLeft") },
        { type: "separator" },
        { label: "무음·멈춘 화면 자르기…", click: send("edit:silence") },
        { label: "고른 것 풀기", ...hint("Escape"), click: send("edit:deselect") },
      ],
    },
    {
      label: "자막",
      submenu: [
        { label: "대본 만들기 (음성 인식)", click: send("subtitles:transcribe") },
        { label: "대본으로 자막 만들기", click: send("subtitles:make") },
        { label: "재생 위치에 자막 넣기", ...hint("T"), click: send("subtitles:add") },
        { label: "고른 자막 나누기 (재생 위치에서)", click: send("subtitles:split") },
        { label: "고른 자막을 다음 자막과 합치기", click: send("subtitles:merge") },
        { label: "자막 찾아 바꾸기…", click: send("subtitles:find") },
        { type: "separator" },
        { label: "자막 모양…", click: send("subtitles:style") },
        { label: "자막 모두 지우기", click: send("subtitles:clear") },
      ],
    },
    {
      label: "넣기",
      submenu: [
        { label: "캐릭터…", click: send("panel:characters") },
        { label: "글자 상자", click: send("overlay:text") },
        { type: "separator" },
        { label: "캐릭터 폴더 열기 (내 그림 넣기)", click: actions.openCharacterFolder },
      ],
    },
    {
      label: "재생",
      submenu: [
        { label: "재생 / 멈춤", ...hint("Space"), click: send("player:toggle") },
        { label: "재생·빨리 보기 (1.5배·2배, 미리 보기만)", ...hint("L"), click: send("player:faster") },
        { label: "배속 빠르게 (4배까지, 미리 보기만)", ...hint("Shift+."), click: send("player:rateUp") },
        { label: "배속 느리게 (0.5배까지, 미리 보기만)", ...hint("Shift+,"), click: send("player:rateDown") },
        { label: "멈추고 1배로", ...hint("K"), click: send("player:stop") },
        { label: "1초 뒤로", ...hint("J"), click: send("player:rewind") },
        { type: "separator" },
        { label: "처음으로", ...hint("Home"), click: send("player:start") },
        { label: "끝으로", ...hint("End"), click: send("player:end") },
        { label: "이전 편집점", ...hint("Up"), click: send("player:prevEdit") },
        { label: "다음 편집점", ...hint("Down"), click: send("player:nextEdit") },
        { type: "separator" },
        { label: "한 장 앞으로", ...hint("Right"), click: send("player:nextFrame") },
        { label: "한 장 뒤로", ...hint("Left"), click: send("player:prevFrame") },
        { label: "1초 앞으로", ...hint("Shift+Right"), click: send("player:forward") },
        { label: "1초 뒤로", ...hint("Shift+Left"), click: send("player:back") },
      ],
    },
    {
      label: "보기",
      submenu: [
        { label: "타임라인 확대", accelerator: "CmdOrCtrl+=", click: send("timeline:zoomIn") },
        { label: "타임라인 축소", accelerator: "CmdOrCtrl+-", click: send("timeline:zoomOut") },
        { label: "타임라인 전체 보기", accelerator: "CmdOrCtrl+0", click: send("timeline:fit") },
        { type: "separator" },
        { label: "다음 탭", accelerator: "Ctrl+Tab", click: () => actions.nextTab(1) },
        { label: "이전 탭", accelerator: "Ctrl+Shift+Tab", click: () => actions.nextTab(-1) },
        { type: "separator" },
        { role: "togglefullscreen", label: "전체 화면" },
        ...(app.isPackaged ? [] : [{ label: "개발자 도구", accelerator: isMac ? "Alt+Cmd+I" : "Ctrl+Shift+I", click: actions.toggleDevTools }]),
        ...(process.env.WECUT_DEV_URL ? [{ label: "화면 다시 불러오기", accelerator: "CmdOrCtrl+R", click: actions.reload }] : []),
      ],
    },
    ...(isMac
      ? [
          {
            label: "윈도우",
            role: "window",
            submenu: [{ role: "minimize", label: "최소화" }, { role: "zoom", label: "확대/축소" }, { type: "separator" }, { role: "front", label: "모두 앞으로 가져오기" }],
          },
        ]
      : []),
    {
      label: "AI",
      submenu: [
        { label: claudeConnected ? "Claude Desktop에 연결됨 (다시 연결…)" : "Claude Desktop에 연결…", click: actions.connectClaude },
        { label: claudeCodeConnected ? "Claude Code에 연결됨 (다시 연결…)" : "Claude Code에 연결…", click: actions.connectClaudeCode },
        { label: "Claude Code 열기", click: actions.openClaudeCode },
        { label: chatgptConnected ? "ChatGPT Desktop 연결 설정됨 (다시 연결…)" : openaiConfigured ? "ChatGPT Desktop 연결 꺼짐 (다시 연결…)" : "ChatGPT Desktop에 연결…", click: actions.connectChatGPT },
        { label: codexConnected ? "Codex 연결 설정됨 (다시 연결…)" : openaiConfigured ? "Codex 연결 꺼짐 (다시 연결…)" : "Codex에 연결…", click: actions.connectCodex },
        { label: "Codex 열기", click: actions.openCodex },
        { label: "AI가 볼 영상 폴더…", click: actions.chooseAiFolders },
        { type: "separator" },
        { label: "AI 활동 기록", click: send("ai:log") },
        {
          label: "음성 인식 모델",
          submenu: sttModels.map((model) => ({
            label: `${model.label}${model.ready ? "" : " — 처음 쓸 때 내려받음"}`,
            type: "radio",
            checked: model.id === sttModel,
            click: () => actions.setSttModel(model.id),
          })),
        },
        { type: "separator" },
        { label: "Claude Desktop 연결 끊기", enabled: claudeConnected, click: actions.disconnectClaude },
        { label: "Claude Code 연결 끊기", enabled: claudeCodeConnected, click: actions.disconnectClaudeCode },
        { label: "ChatGPT Desktop 연결 끊기", enabled: openaiConfigured, click: actions.disconnectChatGPT },
        { label: "Codex 연결 끊기", enabled: openaiConfigured, click: actions.disconnectCodex },
      ],
    },
    {
      label: "도움말",
      role: "help",
      submenu: [
        { label: "단축키", accelerator: "CmdOrCtrl+/", click: send("help:shortcuts") },
        { label: "사용 라이선스", click: actions.showLicense },
        { label: "제3자 라이선스 고지", click: actions.showNotices },
        ...(isMac ? [] : [{ type: "separator" }, { label: "wecut 정보", click: actions.about }]),
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
};

module.exports = { buildMenu };
