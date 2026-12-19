// wecut — Electron 메인 프로세스
//
// wenote·wepdf·wedocs와 같은 짜임이다: 창 하나에 탭 여러 개, 탭 하나가 영상 프로젝트 하나다. 탭마다 편집 화면
// (WebContentsView)을 따로 띄우고 창 위쪽에는 탭 줄 화면(renderer/tabs.html)을 둔다. 편집 상태(컷·자막·캐릭터)는 편집 화면이
// 가지고, 여기서는 파일과 무거운 일(ffmpeg: 정보·소리 크기·그림·내보내기, whisper.cpp: 음성 인식)을 맡는다.
//
// AI 연결(메뉴 AI): Claude Desktop·Claude Code·ChatGPT Desktop 설정에 이 앱의 MCP 서버(desktop/mcp/server.cjs)를 넣는다. MCP 서버는
// AI 통로(aiBridge.cjs)로 이 앱에 부탁하고, 앱은 그 탭의 편집 화면이 명령(desktop/video/commands.js)을 실행하게 해
// 사용자가 편집되는 모습을 보게 한다.
const { app, BrowserWindow, WebContentsView, clipboard, dialog, ipcMain, nativeTheme, net, protocol, screen, session, shell } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { Readable } = require("node:stream");
const { pathToFileURL } = require("node:url");
const { buildMenu } = require("./menu.cjs");
const { createSettings } = require("./settings.cjs");
const { startBridge } = require("./aiBridge.cjs");
const claudeConfig = require("./claudeConfig.cjs");
const chatgptConfig = require("./chatgptConfig.cjs");
const media = require("./media.cjs");
const { saveErrorMessage } = require("./fileErrors.cjs");
const { replaceFile } = require("./fileReplace.cjs");
const stt = require("./stt.cjs");
const { createRecovery } = require("./recovery.cjs");
const claudeCodeConfig = require("./claudeCodeConfig.cjs");
const codexConfig = require("./codexConfig.cjs");
const { createCodexConnection } = require("./codexConnection.cjs");
const { exportVideo } = require("./exporter.cjs");
const { listCharacters } = require("./characters.cjs");
const slides = require("./slides.cjs");
const formerName = require("./formerName.cjs");

const isMac = process.platform === "darwin";
// 개발·점검용 환경 변수는 설치판에서 듣지 않는다
const DEV = !app.isPackaged;
const DEV_URL = (DEV && process.env.WECUT_DEV_URL) || "";
const APP_ROOT = path.join(__dirname, "../..");
const DIST = path.join(APP_ROOT, "dist-desktop");
const FONT_DIR = path.join(__dirname, "../fonts");
const PRELOAD = path.join(__dirname, "../preload.cjs");
const TABS_PRELOAD = path.join(__dirname, "../tabsPreload.cjs");
// AI 앱이 띄우는 MCP 서버. 설치판에서는 app.asar 밖(app.asar.unpacked)에 있다 (electron-builder.yml asarUnpack)
const MCP_SERVER = path.join(__dirname, "../mcp/server.cjs").replace(/app\.asar(?=[\\/])/, "app.asar.unpacked");
// 탭 줄 높이 (renderer/tabs/tabs.css의 .tabs와 같다)
const TAB_BAR_HEIGHT = 38;
const APP_SCHEME = "wecut";
const APP_ORIGIN = `${APP_SCHEME}://app/`;
const MEDIA_SCHEME = "wnvmedia";
const VIDEO_EXTENSIONS = ["mp4", "mov", "m4v", "mkv", "webm", "avi", "wmv", "mts", "m2ts", "3gp", "flv"];
const PROJECT_EXTENSION = "wnv";
const OPEN_FILTERS = [
  { name: "영상·프로젝트", extensions: [...VIDEO_EXTENSIONS, PROJECT_EXTENSION] },
  { name: "영상", extensions: VIDEO_EXTENSIONS },
  { name: "wecut 프로젝트", extensions: [PROJECT_EXTENSION] },
  { name: "모든 파일", extensions: ["*"] },
];
const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/mp4",
  ".webm": "video/webm",
  ".mkv": "video/webm",
};

const isVideoPath = (filePath) => VIDEO_EXTENSIONS.includes(path.extname(filePath || "").slice(1).toLowerCase());
const isProjectPath = (filePath) => path.extname(filePath || "").slice(1).toLowerCase() === PROJECT_EXTENSION;

// 자동 검사·개발 중에 실제 설정(최근 파일 등)을 건드리지 않도록 설정 폴더를 바꿀 수 있다
if (DEV && process.env.WECUT_USER_DATA) app.setPath("userData", process.env.WECUT_USER_DATA);
// 예전 이름(wenote video)의 설정 폴더가 있으면 옮겨 쓴다 (최근 파일·AI가 볼 폴더·음성 인식 모델)
if (app.isPackaged) formerName.adoptFormerUserData(app);

protocol.registerSchemesAsPrivileged([
  { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
  { scheme: MEDIA_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, bypassCSP: false } },
]);

/** 편집 화면의 webContents.id → 탭 하나의 상태 */
const documents = new Map();
/** BrowserWindow.id → 창 { win, tabs, activeId, closing, allowClose } */
const hosts = new Map();
let settings;
let bridge = null;
let quitting = false;
const pendingOpen = [];
/** 화면이 읽어도 되는 영상 파일 (열었거나 프로젝트에 든 것) */
const allowedMedia = new Set();
/** 미리보기용 사본이 있는 영상: 원본 경로(소문자) → 사본 경로 */
const proxies = new Map();

const userData = () => app.getPath("userData");
const cacheDir = () => path.join(userData(), "cache");
const charactersDir = () => path.join(userData(), "characters");
const samePath = (a, b) => !!a && !!b && (isMac ? a === b : a.toLowerCase() === b.toLowerCase());
const mediaKeyOf = (filePath) => (isMac ? path.resolve(filePath) : path.resolve(filePath).toLowerCase());
const allowMedia = (filePath) => allowedMedia.add(mediaKeyOf(filePath));
const stateOf = (event) => documents.get(event.sender.id);
const hostOfSender = (event) => [...hosts.values()].find((host) => host.win.webContents === event.sender);
const focusedHost = () => {
  const win = BrowserWindow.getFocusedWindow();
  return (win && hosts.get(win.id)) || [...hosts.values()].at(-1) || null;
};
const focusedState = () => {
  const host = focusedHost();
  return host ? documents.get(host.activeId) : undefined;
};
const displayName = (state) => (state.filePath ? path.basename(state.filePath) : state.name || "새 탭");
const isBlank = (state) => state && !state.closed && !state.filePath && !state.hasDoc && !state.dirty;

// ── AI 통로에 알릴 열린 프로젝트 목록 ─────────────────────────────────

let sessionTimer = null;
const openProjectList = () => {
  const focused = focusedHost();
  return [...hosts.values()].flatMap((host) =>
    host.tabs
      .filter((tab) => tab.hasDoc)
      .map((tab) => ({ tab: tab.id, path: tab.filePath, title: displayName(tab), media: tab.mediaPaths || [], dirty: tab.dirty, active: host === focused && host.activeId === tab.id }))
  );
};
const writeAiSession = () => {
  clearTimeout(sessionTimer);
  sessionTimer = setTimeout(() => bridge?.setProjects(openProjectList()), 150);
};

/** 탭 줄에 지금 탭 목록을 보낸다 */
const sendTabs = (host) => {
  writeAiSession();
  if (!host || host.win.isDestroyed()) return;
  host.win.webContents.send("tabs:update", {
    tabs: host.tabs.map((tab) => ({ id: tab.id, title: displayName(tab), dirty: tab.dirty, path: tab.filePath, ai: !!tab.aiBusy })),
    activeId: host.activeId,
  });
};

const updateTitle = (state) => {
  const { host } = state;
  sendTabs(host);
  const { win } = host;
  if (win.isDestroyed() || host.activeId !== state.id) return;
  win.setTitle(`${state.dirty && !isMac ? "● " : ""}${displayName(state)} - wecut`);
  if (isMac) {
    win.setRepresentedFilename(state.filePath || "");
    win.setDocumentEdited(state.dirty);
  }
};

// Claude Code 연결 여부는 claude를 실행해 알아내므로(느리다) 켤 때와 연결·끊기 때만 다시 잰다
let claudeCodeConnected = false;
/** AI 앱 하나라도 연결돼 있는지 (AI 패널·상태 줄의 "연결됨") */
const anyAiConnected = () => !!(claudeConfig.isConnected() || chatgptConfig.isConnected() || claudeCodeConnected);

const refreshMenu = () =>
  buildMenu({
    recentFiles: settings.get("recentFiles"),
    claudeConnected: claudeConfig.isConnected(),
    claudeCodeConnected,
    chatgptConnected: chatgptConfig.isConnected(),
    codexConnected: chatgptConfig.isConnected(),
    openaiConfigured: !!chatgptConfig.readServerEntry(),
    sttModel: settings.get("sttModel"),
    sttModels: Object.entries(stt.MODELS).map(([id, model]) => ({ id, label: model.label, ready: stt.modelReady(userData(), id) })),
    actions: menuActions,
  });

const rememberRecent = (filePath) => {
  settings.addRecent(filePath);
  app.addRecentDocument(filePath);
  refreshMenu();
  for (const state of documents.values()) if (isBlank(state)) state.contents.send("app:recent", settings.get("recentFiles"));
};

const showError = (win, message, detail) => dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, { type: "error", message, detail, buttons: ["확인"] });
const showInfo = (win, message, detail) => dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, { type: "info", message, detail, buttons: ["확인"] });
/** 지금 보는 편집 화면 아래에 잠깐 알림을 띄운다 (창을 막지 않는다). 시작 화면에는 알림 자리가 없어 안내 창으로 보인다 */
const notifyFocused = (message, kind = "info") => {
  const state = focusedState();
  if (!state || isBlank(state) || state.contents.isDestroyed()) {
    showInfo(state?.win, message);
    return;
  }
  state.contents.send("app:notice", { message, kind });
};

// ── 창 ────────────────────────────────────────────────────────────────

const isVisibleOnSomeDisplay = (bounds) =>
  screen.getAllDisplays().some(({ workArea }) => {
    const x = Math.max(bounds.x, workArea.x);
    const y = Math.max(bounds.y, workArea.y);
    return Math.min(bounds.x + bounds.width, workArea.x + workArea.width) - x > 100 && Math.min(bounds.y + bounds.height, workArea.y + workArea.height) - y > 100;
  });

const nextWindowBounds = () => {
  const saved = settings.get("windowBounds");
  const size = { width: saved?.width || 1360, height: saved?.height || 900 };
  const current = BrowserWindow.getFocusedWindow();
  if (current) {
    const [x, y] = current.getPosition();
    const cascaded = { ...size, x: x + 28, y: y + 28 };
    return isVisibleOnSomeDisplay(cascaded) ? cascaded : size;
  }
  if (saved && Number.isFinite(saved.x) && isVisibleOnSomeDisplay(saved)) return { ...size, x: saved.x, y: saved.y };
  return size;
};

const createHost = () => {
  const win = new BrowserWindow({
    ...nextWindowBounds(),
    minWidth: 900,
    minHeight: 600,
    show: false,
    backgroundColor: "#e9ebf0",
    title: "wecut",
    ...(isMac ? {} : { icon: path.join(__dirname, "../build/icon.png") }),
    webPreferences: { preload: TABS_PRELOAD, contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  const host = { win, tabs: [], activeId: null, closing: false, allowClose: false };
  hosts.set(win.id, host);
  win.once("ready-to-show", () => {
    if (DEV && process.env.WECUT_SMOKE) win.showInactive();
    else win.show();
  });
  win.on("page-title-updated", (event) => event.preventDefault());
  win.on("resize", () => layoutTabs(host));
  win.on("focus", () => writeAiSession());
  win.on("close", (event) => handleHostClose(event, host));
  win.on("closed", () => {
    for (const tab of [...host.tabs]) destroyTab(tab, { closingHost: true });
    hosts.delete(win.id);
    if (quitting) app.quit();
  });
  win.webContents.on("will-navigate", (event) => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.loadURL(DEV_URL ? new URL("tabs.html", DEV_URL).href : `${APP_ORIGIN}tabs.html`);
  return host;
};

const layoutTabs = (host) => {
  if (host.win.isDestroyed()) return;
  const [width, height] = host.win.getContentSize();
  const bounds = { x: 0, y: TAB_BAR_HEIGHT, width, height: Math.max(0, height - TAB_BAR_HEIGHT) };
  for (const tab of host.tabs) tab.view.setBounds(bounds);
};

const activateTab = (host, id) => {
  const state = documents.get(id);
  if (!state || state.host !== host) return;
  host.activeId = id;
  for (const tab of host.tabs) tab.view.setVisible(tab.id === id);
  layoutTabs(host);
  updateTitle(state);
  // 보이지 않는 탭은 재생을 멈춘다
  for (const tab of host.tabs) if (tab.id !== id && !tab.contents.isDestroyed()) tab.contents.send("menu:command", "player:pause");
  if (!host.win.isDestroyed() && host.win.isFocused()) state.contents.focus();
};

/** 편집 화면이 처음(또는 다른 파일을 열어 다시) 받을 내용 */
const payloadOf = (state) => ({
  tabId: state.id,
  loadId: state.loadId,
  filePath: state.filePath,
  name: displayName(state),
  doc: state.doc || null,
  reveal: !!state.reveal,
  recentFiles: settings.get("recentFiles"),
  aiFolders: settings.get("aiFolders") || [],
  aiConnected: anyAiConnected(),
  sttModel: settings.get("sttModel"),
  exportQuality: settings.get("exportQuality"),
  platform: process.platform,
  // 시작 화면에 보이는 저장하지 않은 편집 (지금 열린 탭 것은 빼고)
  recovery: state.hasDoc ? [] : recoveryList(),
});

// ── 복구 파일 (저장하지 않은 편집) ─────────────────────────────────────

let recovery = null;
const recoveryList = () => (recovery ? recovery.list({ skip: [...documents.values()].map((item) => item.recoveryId) }) : []);

/**
 * 복구 파일을 프로젝트 탭으로 연다. 원본 영상이 옮겨졌으면 원래 프로젝트 자리 기준 상대 경로로 다시 찾는다.
 * 새 탭은 그 복구 파일을 물려받는다(같은 이름에 이어 적는다): 열자마자 또 멈추거나 꺼져도 남은 사본이 있게.
 * @param {{ skip?: object, crashes?: number[] }} options skip: 멈춰서 닫을 탭 (같은 프로젝트를 연 탭으로 보지 않는다), crashes: 이어 셀 멈춘 시각들
 */
/**
 * 프로젝트를 열 때 알릴 말: 건너뛴 편집, 달라진 원본 영상, 이 PC에서 찾지 못한 장표 그림.
 * 원본은 크기·고친 시각이 다를 때만 길이를 다시 읽는다 (같으면 그대로라 읽지 않는다).
 */
const projectNotes = async (projectModule, project, items, dropped) => {
  const notes = [];
  const dropNote = projectModule.droppedNote(dropped);
  if (dropNote) notes.push(dropNote);
  for (const item of items) {
    try {
      const stat = await fs.promises.stat(item.path);
      if (item.size && item.mtimeMs && stat.size === item.size && Math.round(stat.mtimeMs) === Math.round(item.mtimeMs)) continue;
      const note = projectModule.mediaChangeNote(project, item, await media.probe(item.path));
      if (note) notes.push(note);
    } catch {
      // 없는 영상은 missing으로 따로 알린다. 읽지 못하면 비교하지 않는다
    }
  }
  const slideIds = [...new Set((project.overlays || []).map((item) => item.character).filter((id) => typeof id === "string" && id.startsWith("slide-")))];
  if (slideIds.length) {
    try {
      const have = new Set((await listCharacters(charactersDir())).map((entry) => entry.id));
      const lost = slideIds.filter((id) => !have.has(id)).length;
      if (lost) notes.push(`장표 그림 ${lost}장을 이 컴퓨터에서 찾지 못했어요. 장표를 만든 컴퓨터에서 열거나 장표를 다시 만들어 주세요.`);
    } catch {
      // 목록을 못 읽으면 알리지 않는다
    }
  }
  return notes;
};

const openRecovered = async (entry, { skip = null, crashes = [] } = {}) => {
  const { project: projectModule } = await engine();
  const { project, transcripts, relatives, dropped } = projectModule.parseProject(await recovery.read(entry.id));
  const base = entry.filePath ? path.dirname(entry.filePath) : null;
  const missing = [];
  const fixed = project.media.map((item) => {
    if (fs.existsSync(item.path)) return item;
    const relative = base && relatives[item.id] ? path.resolve(base, relatives[item.id]) : null;
    if (relative && fs.existsSync(relative)) return { ...item, path: relative };
    missing.push(item.path);
    return item;
  });
  for (const item of fixed) allowMedia(item.path);
  // 같은 프로젝트가 다른 탭에 열려 있으면 그 파일에 덮어쓰지 않게 '제목 없음'으로 연다 (멈춘 탭 자신은 빼고 본다)
  const opened = entry.filePath && [...documents.values()].some((state) => state !== skip && !state.closed && samePath(state.filePath, entry.filePath));
  const doc = { kind: "project", filePath: opened ? null : entry.filePath, name: entry.title || null, project: { ...project, media: fixed }, transcripts, missing, notes: await projectNotes(projectModule, project, fixed.filter((item) => !missing.includes(item.path)), dropped), recoveredAt: entry.savedAt };
  const host = skip?.host && !skip.host.win.isDestroyed() ? skip.host : focusedHost();
  const blank = [...documents.values()].find((state) => isBlank(state) && state.host === host);
  let state;
  if (blank) {
    loadDocInto(blank, doc);
    blank.contents.send("doc:load", payloadOf(blank));
    activateTab(blank.host, blank.id);
    state = blank;
  } else state = openTab(doc, host);
  state.recoveryId = entry.id;
  state.crashes = [...crashes];
};

/** 켤 때 남아 있는 복구 파일: 되살릴지 묻는다 */
const offerRecovery = async () => {
  const left = recoveryList();
  if (!left.length) return;
  const when = (iso) => new Date(iso).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const lines = left.slice(0, 6).map((entry) => `• ${entry.title || (entry.filePath ? path.basename(entry.filePath) : "새 프로젝트")} (${when(entry.savedAt)})`);
  const { response } = await dialog.showMessageBox(focusedHost()?.win || null, {
    type: "question",
    message: `저장하지 않은 편집 ${left.length}개가 남아 있어요. 되살릴까요?`,
    detail: `앱이 멈췄거나 저장하지 않고 꺼진 것 같아요.\n${lines.join("\n")}${left.length > lines.length ? `\n…` : ""}\n\n'나중에'를 누르면 시작 화면에서 되살릴 수 있어요.`,
    buttons: ["되살리기", "나중에", "버리기"],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  if (response === 0) for (const entry of left) await openRecovered(entry).catch((error) => showError(null, "편집을 되살리지 못했어요.", error.message));
  else if (response === 2) for (const entry of left) await recovery.clear(entry.id);
};

/**
 * 창에 탭을 연다.
 * @param {object} [doc] { kind: "video", info } | { kind: "project", filePath, project, transcripts } | {} (시작 화면)
 */
const addTab = (host, doc = {}, { activate = true } = {}) => {
  const view = new WebContentsView({ webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false } });
  view.setBackgroundColor("#1b1c1f");
  view.setVisible(false);
  host.win.contentView.addChildView(view);
  const contents = view.webContents;
  const state = {
    host,
    view,
    contents,
    get win() {
      return this.host.win;
    },
    id: contents.id,
    filePath: null,
    name: null,
    doc: null,
    hasDoc: false,
    reveal: false,
    dirty: false,
    ready: false,
    waiters: [],
    crashes: [],
    mediaPaths: [],
    // 복구 파일 이름 (탭 번호는 다음에 켤 때 다시 쓰이므로 시각을 붙인다)
    recoveryId: `${Date.now().toString(36)}-${contents.id}`,
  };
  documents.set(state.id, state);
  loadDocInto(state, doc);
  const activeIndex = host.tabs.findIndex((tab) => tab.id === host.activeId);
  host.tabs.splice(activeIndex >= 0 ? activeIndex + 1 : host.tabs.length, 0, state);

  contents.on("render-process-gone", (_event, details) => {
    if (details.reason === "clean-exit" || state.closed) return;
    const now = Date.now();
    state.crashes = [...state.crashes.filter((time) => now - time < 60 * 1000), now];
    if (state.host.closing) cancelClosing(state.host);
    rejectAiRequests(state, "편집 화면이 멈췄어요.");
    // 저장하지 않은 편집은 마지막으로 적어 둔 복구 파일에서 되살린다
    const saved = state.dirty && recovery ? recovery.list().find((entry) => entry.id === state.recoveryId) : null;
    if (saved && state.crashes.length <= 2) {
      state.dirty = false;
      // 복구 파일은 새 탭이 물려받는다: 멈춘 탭을 닫을 때 지우지 않게 이름을 뗀다
      state.recoveryId = null;
      showError(state.win, `'${displayName(state)}' 탭이 멈춰서 다시 열었어요.`, "마지막으로 적어 둔 편집(몇 초~1분 전)으로 되살려요.");
      // 새 탭을 먼저 연 뒤 멈춘 탭을 닫는다 (탭이 하나뿐이면 창이 닫히지 않게)
      openRecovered(saved, { skip: state, crashes: state.crashes })
        .then(() => destroyTab(state))
        .catch(() => {
          state.recoveryId = saved.id;
          if (!contents.isDestroyed()) contents.reload();
        });
      return;
    }
    // 계속 멈추면 되살리지 않고 닫되, 복구 파일은 남겨 둔다 (다음에 켤 때·시작 화면에서 되살릴 수 있게)
    if (saved) {
      state.recoveryId = null;
      state.dirty = false;
      showError(null, `'${displayName(state)}' 탭이 계속 멈춰서 닫았어요.`, "저장하지 않은 편집은 남겨 두었어요. 시작 화면의 '저장하지 않은 편집'에서 되살릴 수 있어요.").then(() => destroyTab(state));
      return;
    }
    if (state.dirty) showError(state.win, `'${displayName(state)}' 탭이 멈춰서 다시 열었어요.`, "저장하지 않은 편집은 사라졌어요.");
    state.dirty = false;
    // 저장한 적 없는 탭은 시작 화면으로 돌아가므로 AI에게 프로젝트로 알리지 않는다
    if (!state.filePath) {
      state.hasDoc = false;
      state.mediaPaths = [];
    }
    updateTitle(state);
    if (state.crashes.length <= 2) {
      reloadFromDisk(state).finally(() => {
        if (!contents.isDestroyed()) contents.reload();
      });
      return;
    }
    showError(null, `'${displayName(state)}' 탭이 계속 멈춰서 닫았어요.`).then(() => destroyTab(state));
  });
  guardNavigation(contents);
  contents.loadURL(DEV_URL || `${APP_ORIGIN}index.html`);
  if (activate || !host.activeId) activateTab(host, state.id);
  else sendTabs(host);
  return state;
};

const loadDocInto = (state, doc) => {
  // 읽을 때마다 번호를 매겨, 앞선 화면(시작 화면 등)이 늦게 보낸 "다 읽었다"를 무시한다
  state.loadId = (state.loadId || 0) + 1;
  state.filePath = doc.kind === "project" ? doc.filePath : null;
  state.name = doc.kind === "video" ? doc.info.name.replace(/\.[^.]+$/, "") : doc.kind === "project" && !doc.filePath ? doc.name || "되살린 편집" : null;
  state.doc = doc.kind ? doc : null;
  state.hasDoc = !!doc.kind;
  state.reveal = !!doc.reveal;
  state.ready = false;
  state.mediaPaths = doc.kind === "video" ? [doc.info.path] : doc.kind === "project" ? doc.project.media.map((item) => item.path) : [];
  if (doc.kind === "project" && doc.filePath) rememberRecent(doc.filePath);
  if (doc.kind === "video") rememberRecent(doc.info.path);
};

const reloadFromDisk = async (state) => {
  if (!state.filePath) return;
  try {
    loadDocInto(state, await loadProjectDoc(state.filePath));
  } catch {
    // 파일이 없어졌으면 가진 내용으로 다시 띄운다
  }
};

const createWindow = (doc = {}) => addTab(createHost(), doc).host.win;

const openTab = (doc = {}, host = focusedHost()) => {
  if (!host || host.win.isDestroyed() || host.closing) return addTab(createHost(), doc);
  const state = addTab(host, doc);
  if (host.win.isMinimized()) host.win.restore();
  host.win.focus();
  return state;
};

/** 연다: 손대지 않은 시작 화면 탭이면 그 탭에, 아니면 새 탭으로 */
const openDoc = (doc, source = focusedState()) => {
  if (isBlank(source)) {
    loadDocInto(source, doc);
    source.contents.send("doc:load", payloadOf(source));
    updateTitle(source);
    activateTab(source.host, source.id);
    source.win.focus();
    return source;
  }
  return openTab(doc, source?.host);
};

const destroyTab = (state, { closingHost = false } = {}) => {
  if (state.closed) return;
  state.closed = true;
  rejectAiRequests(state, "탭이 닫혔어요.");
  // 닫는 탭(저장했거나 '저장 안 함')의 복구 파일은 지운다. 앱을 끝내는 중일 수 있어 바로 지운다
  if (state.recoveryId) recovery?.clearSync(state.recoveryId);
  const { host, view, contents } = state;
  documents.delete(state.id);
  host.tabs = host.tabs.filter((tab) => tab !== state);
  if (!contents.isDestroyed()) contents.close();
  if (!host.win.isDestroyed()) host.win.contentView.removeChildView(view);
  if (closingHost) return;
  if (!host.tabs.length) {
    if (!host.closing && hosts.size === 1) settings.set("openFiles", []);
    // 탭의 X는 그 탭만 닫는다: 마지막 탭이면 빈 탭(시작 화면)을 남긴다. 창을 닫거나 앱을 끝낼 때만 창을 닫는다
    if (!host.closing && !quitting && !host.win.isDestroyed()) { addTab(host); return; }
    host.allowClose = true;
    if (!host.win.isDestroyed()) host.win.close();
    return;
  }
  if (host.activeId === state.id) activateTab(host, host.tabs[Math.min(host.tabs.length - 1, Math.max(0, host.closedIndex ?? 0))].id);
  else sendTabs(host);
  if (host.closing) requestCloseTab(host.tabs[0]);
};

const cancelClosing = (host) => {
  if (host) host.closing = false;
  quitting = false;
};

const requestCloseTab = (state) => {
  if (!state || state.closed) return;
  const { host, contents } = state;
  host.closedIndex = host.tabs.indexOf(state);
  if (state.dirty && !contents.isDestroyed() && !contents.isCrashed()) {
    if (state.asking) return;
    state.asking = true;
    activateTab(host, state.id);
    const response = dialog.showMessageBoxSync(host.win, {
      type: "warning",
      message: `'${displayName(state)}'의 편집 내용을 저장할까요?`,
      detail: "저장하지 않으면 편집한 내용이 사라져요. 원본 영상은 그대로예요.",
      buttons: ["저장", "저장 안 함", "취소"],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    });
    state.asking = false;
    if (response === 0) contents.send("app:close-request", "save");
    else if (response === 1) destroyTab(state);
    else cancelClosing(host);
    return;
  }
  destroyTab(state);
};

const handleHostClose = (event, host) => {
  if (host.allowClose || !host.tabs.length) {
    if (!host.win.isFullScreen()) settings.set("windowBounds", host.win.getNormalBounds());
    return;
  }
  event.preventDefault();
  if (host.closing) return;
  host.closing = true;
  if (hosts.size === 1) settings.set("openFiles", host.tabs.map((tab) => tab.filePath).filter(Boolean));
  requestCloseTab(host.tabs.find((tab) => tab.id === host.activeId) || host.tabs[0]);
};

const isAppUrl = (url) => (DEV_URL ? url.startsWith(DEV_URL) : url.startsWith(APP_ORIGIN));

const guardNavigation = (contents) => {
  contents.on("will-navigate", (event, url) => {
    if (isAppUrl(url)) return;
    event.preventDefault();
    openLink(url);
  });
  contents.setWindowOpenHandler(({ url }) => {
    openLink(url);
    return { action: "deny" };
  });
  contents.on("will-attach-webview", (event) => event.preventDefault());
  contents.on("did-finish-load", () => contents.setVisualZoomLevelLimits(1, 1).catch(() => {}));
};

const openLink = (url) => {
  try {
    const parsed = new URL(url);
    if (["http:", "https:", "mailto:"].includes(parsed.protocol)) shell.openExternal(url);
  } catch {
    // 잘못된 주소는 무시한다
  }
};

// ── 파일 열기 ─────────────────────────────────────────────────────────

let engineModules = null;
/** 화면과 같은 편집 엔진(ESM)을 메인에서도 쓴다 */
const engine = () => {
  if (!engineModules) {
    const load = (name) => import(pathToFileURL(path.join(__dirname, "../video", name)).href);
    engineModules = Promise.all([load("project.js"), load("transcript.js"), load("levels.js")]).then(([project, transcript, levels]) => ({ project, transcript, levels }));
  }
  return engineModules;
};

const probeVideo = async (filePath) => {
  const info = await media.probe(filePath);
  if (!info.hasVideo) throw Object.assign(new Error("화면(영상)이 없는 소리 파일은 아직 열 수 없어요."), { code: "NO_VIDEO" });
  allowMedia(filePath);
  return info;
};

/** 프로젝트 파일 읽기. 원본 영상이 옮겨졌으면 프로젝트 기준 상대 경로로 다시 찾는다 */
const loadProjectDoc = async (filePath) => {
  const { project: projectModule } = await engine();
  const text = await fs.promises.readFile(filePath, "utf8");
  const { project, transcripts, relatives, dropped } = projectModule.parseProject(text);
  const missing = [];
  const fixed = project.media.map((item) => {
    if (fs.existsSync(item.path)) return item;
    const relative = relatives[item.id] ? path.resolve(path.dirname(filePath), relatives[item.id]) : null;
    if (relative && fs.existsSync(relative)) return { ...item, path: relative };
    missing.push(item.path);
    return item;
  });
  for (const item of fixed) allowMedia(item.path);
  return { kind: "project", filePath, project: { ...project, media: fixed }, transcripts, missing, notes: await projectNotes(projectModule, project, fixed.filter((item) => !missing.includes(item.path)), dropped) };
};

const loadPath = async (filePath, win) => {
  try {
    if (isProjectPath(filePath)) return await loadProjectDoc(filePath);
    return { kind: "video", info: await probeVideo(filePath) };
  } catch (error) {
    if (error.code === "ENOENT") {
      settings.removeRecent(filePath);
      refreshMenu();
    }
    await showError(win, `'${path.basename(filePath)}'을(를) 열지 못했어요.`, error.code === "ENOENT" ? "파일이 없어요." : error.message);
    return null;
  }
};

/** 이 경로를 이미 연 탭 (프로젝트 파일 또는 원본 영상) */
const findOpen = (filePath) =>
  [...documents.values()].find((state) => samePath(state.filePath, filePath)) ||
  (isVideoPath(filePath) ? [...documents.values()].find((state) => !state.filePath && state.mediaPaths.some((item) => samePath(item, filePath))) : null);

/** 파일을 탭으로 연다 (이미 열려 있으면 그 탭으로) */
const openPaths = async (paths, source = focusedState()) => {
  let reusable = source;
  let last = null;
  for (const item of paths) {
    const filePath = path.resolve(item);
    const opened = findOpen(filePath);
    if (opened) {
      activateTab(opened.host, opened.id);
      if (opened.win.isMinimized()) opened.win.restore();
      opened.win.focus();
      last = opened;
      continue;
    }
    const doc = await loadPath(filePath, reusable?.win);
    if (!doc) continue;
    const meanwhile = findOpen(filePath);
    if (meanwhile) {
      activateTab(meanwhile.host, meanwhile.id);
      last = meanwhile;
      continue;
    }
    reusable = openDoc(doc, reusable);
    last = reusable;
  }
  return last;
};

const filesFromArgv = (argv, cwd) =>
  argv
    .slice(process.defaultApp ? 2 : 1)
    .filter((arg) => arg && !arg.startsWith("-"))
    .map((arg) => path.resolve(cwd, arg))
    .filter((filePath) => {
      try {
        return fs.statSync(filePath).isFile() && (isVideoPath(filePath) || isProjectPath(filePath));
      } catch {
        return false;
      }
    });

const openDialog = async () => {
  const state = focusedState();
  const result = await dialog.showOpenDialog(state?.win, {
    title: "영상이나 프로젝트 열기",
    defaultPath: state?.filePath ? path.dirname(state.filePath) : app.getPath("videos"),
    properties: ["openFile", "multiSelections"],
    filters: OPEN_FILTERS,
  });
  if (!result.canceled) await openPaths(result.filePaths, state);
};

// ── 메뉴 ──────────────────────────────────────────────────────────────

const sendToFocused = (command) => {
  const state = focusedState();
  if (state && !state.contents.isDestroyed()) state.contents.send("menu:command", command);
};

const readTextAsset = (name) => {
  for (const candidate of [path.join(APP_ROOT, name), path.join(process.resourcesPath || "", name)]) {
    try {
      return fs.readFileSync(candidate, "utf8");
    } catch {
      // 다음 자리에서 찾는다
    }
  }
  return null;
};

const showTextFile = async (title, name) => {
  const text = readTextAsset(name);
  if (!text) {
    showError(focusedHost()?.win, `${title}을(를) 찾지 못했어요.`);
    return;
  }
  const file = path.join(app.getPath("temp"), `wecut-${name}${path.extname(name) ? "" : ".txt"}`);
  fs.writeFileSync(file, text);
  shell.openPath(file);
};

// ── AI 연결 (Claude Desktop · ChatGPT Desktop, MCP) ───────────────────

const aiEntry = () =>
  claudeConfig.serverEntry({
    execPath: process.execPath,
    serverPath: MCP_SERVER,
    userDataDir: userData(),
    // 개발 실행(electron .)은 앱 폴더를 함께 줘야 MCP 서버가 앱을 켤 수 있다
    appDir: app.isPackaged ? undefined : app.getAppPath(),
  });

const pickAiFolders = async (win) => {
  const current = settings.get("aiFolders") || [];
  const state = focusedState();
  const firstMedia = state?.mediaPaths?.[0];
  const result = await dialog.showOpenDialog(win, {
    title: "AI가 볼 영상 폴더 고르기 (Claude · ChatGPT 공통)",
    buttonLabel: "이 폴더 고르기",
    defaultPath: current[0] || (state?.filePath ? path.dirname(state.filePath) : firstMedia ? path.dirname(firstMedia) : app.getPath("videos")),
    properties: ["openDirectory", "multiSelections", "createDirectory"],
  });
  if (result.canceled || !result.filePaths.length) return null;
  return result.filePaths;
};

const portableBlocked = async (win, appName) => {
  if (!process.env.PORTABLE_EXECUTABLE_FILE) return false;
  await showError(win, `포터블판은 ${appName}에 연결할 수 없어요.`, "설치판 wecut을 설치한 뒤 연결해 주세요.");
  return true;
};

const WHAT_AI_CAN_DO =
  "AI는 고른 폴더 안의 영상·프로젝트와 지금 wecut에 열린 프로젝트를 다룰 수 있어요. " +
  "대본을 읽고 컷·무음 자르기·음량·자막·캐릭터를 이 앱 화면에서 바로 편집하므로 바뀌는 모습을 보고 Ctrl+Z로 되돌릴 수 있어요. 저장과 내보내기는 내가 부탁할 때만 해요.";
const EXAMPLES = '예: "지금 보는 영상의 무음 구간을 잘라 줘", "말 더듬은 곳과 NG 난 부분을 찾아서 잘라 줘", "자막 만들어 주고 처음 5초에 라이캣 넣어 줘"';

const connectClaude = async () => {
  const win = focusedState()?.win;
  if (await portableBlocked(win, "Claude Desktop")) return;
  const [configFile] = claudeConfig.configPaths();
  if (!claudeConfig.isClaudeInstalled()) {
    await showError(win, "Claude Desktop을 찾지 못했어요.", `Claude Desktop을 설치하고 한 번 켠 뒤 다시 해 주세요.\n(설정 파일 자리: ${configFile})`);
    return;
  }
  const { response } = await dialog.showMessageBox(win, {
    type: "info",
    message: "Claude Desktop이 영상을 편집할 수 있게 연결할까요?",
    detail: `AI가 볼 영상 폴더를 고르면 Claude Desktop 설정에 wecut을 더해요.\n${WHAT_AI_CAN_DO}\n\n설정 파일: ${configFile}`,
    buttons: [settings.get("aiFolders")?.length ? "연결" : "폴더 고르고 연결", "취소"],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  if (response !== 0) return;
  const folders = settings.get("aiFolders")?.length ? settings.get("aiFolders") : await pickAiFolders(win);
  if (!folders) return;
  try {
    claudeConfig.connectServer(aiEntry());
  } catch (error) {
    await showError(win, "Claude Desktop 설정을 고치지 못했어요.", error.message);
    return;
  }
  settings.set("aiFolders", folders);
  refreshMenu();
  broadcast("ai:settings", { aiFolders: folders, aiConnected: true });
  await showInfo(
    win,
    "Claude Desktop에 연결했어요.",
    `Claude Desktop을 완전히 끄고(${isMac ? "메뉴 막대의 Claude → 끝내기" : "작업 표시줄 오른쪽 Claude 아이콘 → 끝내기"}) 다시 켜면 wecut 도구가 보여요.\n${EXAMPLES}\n\nAI가 볼 영상 폴더:\n${folders.join("\n")}`
  );
};

const connectChatGPT = async () => {
  const win = focusedState()?.win;
  if (await portableBlocked(win, "ChatGPT Desktop")) return;
  const { response } = await dialog.showMessageBox(win, {
    type: "info",
    message: "ChatGPT Desktop이 영상을 편집할 수 있게 연결할까요?",
    detail:
      "로컬 MCP를 지원하는 ChatGPT Desktop의 설정에 wecut을 더해요. Codex와 같은 설정을 써요. 영상 폴더는 Claude 연결과 같이 써요.\n" +
      `${WHAT_AI_CAN_DO}\n\n설정 파일: ${chatgptConfig.configPath()}`,
    buttons: [settings.get("aiFolders")?.length ? "연결" : "폴더 고르고 연결", "취소"],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  if (response !== 0) return;
  const folders = settings.get("aiFolders")?.length ? settings.get("aiFolders") : await pickAiFolders(win);
  if (!folders) return;
  try {
    chatgptConfig.connectServer(aiEntry());
  } catch (error) {
    await showError(win, "ChatGPT Desktop 설정을 고치지 못했어요.", error.message);
    return;
  }
  settings.set("aiFolders", folders);
  refreshMenu();
  broadcast("ai:settings", { aiFolders: folders, aiConnected: true });
  await showInfo(
    win,
    "ChatGPT Desktop 연결 설정을 저장했어요.",
    "ChatGPT Desktop의 설정 → MCP servers에서 wecut를 확인하고 Restart를 누르거나 앱을 완전히 껐다 켜 주세요. " +
      "MCP servers 메뉴가 없다면 그 기능을 지원하는 Desktop 버전이 필요해요.\n" +
      `${EXAMPLES}\n\nAI가 볼 영상 폴더:\n${folders.join("\n")}`
  );
};

// ── Claude Code 연결 ──────────────────────────────────────────────────
// Claude Code(터미널)의 명령(claude mcp add-json/remove/get)으로 넣고 뺀다 (claudeCodeConfig.cjs → 가족 앱 공통 claudeCode.cjs).
// 연결 여부는 claude를 불러야 알 수 있어(몇 초 걸린다) 켤 때 한 번, 넣고 뺀 뒤에 다시 보고 메뉴에 기억해 둔다.

const refreshClaudeCodeState = async () => {
  const claude = claudeCodeConfig.findClaude();
  if (!claude) return;
  try {
    const description = await claudeCodeConfig.getServer(claude);
    claudeCodeConnected = claudeCodeConfig.isHealthy(description);
    // 설치판을 옮겨 실행 파일 자리가 바뀌었으면 다시 넣는다 (Claude Desktop 연결과 같다)
    if (description !== null && app.isPackaged && !process.env.PORTABLE_EXECUTABLE_FILE && !claudeCodeConfig.pointsTo(description, aiEntry())) {
      await claudeCodeConfig.connect(claude, aiEntry());
      claudeCodeConnected = await claudeCodeConfig.isConnected(claude);
    }
  } catch {
    // 다음에 연결 메뉴에서 오류를 확인할 수 있다
  }
  refreshMenu();
  if (claudeCodeConnected) broadcast("ai:settings", { aiConnected: true });
};

/**
 * claude를 못 찾거나 명령이 실패했을 때: Claude Code 대화창에 붙여 넣을 등록 요청을 복사하게 한다.
 * 못 찾은 경우(notFound)에는 설치 안내도 연다.
 */
const offerClaudeCodeRequest = async (win, message, detail, { notFound = false } = {}) => {
  const buttons = notFound ? ["등록 요청 복사", "설치 안내 열기", "닫기"] : ["등록 요청 복사", "닫기"];
  const { response } = await dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, {
    type: "warning",
    message,
    detail:
      `${detail}\n\n` +
      (notFound ? "Claude Code를 아직 설치하지 않았다면 [설치 안내 열기]를 눌러 주세요. " : "") +
      "[등록 요청 복사]를 누른 뒤 Claude Code 대화창에 붙여 넣으면, Claude가 wecut을 알아서 등록해요. " +
      "등록한 뒤 Claude Code를 새로 열면(또는 /mcp) wecut 도구가 보여요.",
    buttons,
    defaultId: 0,
    cancelId: buttons.length - 1,
    noLink: true,
  });
  if (notFound && response === 1) {
    shell.openExternal(claudeCodeConfig.INSTALL_URL);
    return;
  }
  if (response !== 0) return;
  clipboard.writeText(claudeCodeConfig.registrationRequest(aiEntry()));
  notifyFocused("등록 요청을 복사했어요. Claude Code 대화창에 붙여 넣어 주세요.", "success");
};

const claudeNotFoundDetail = () =>
  process.platform !== "win32"
    ? "PATH와 ~/.local/bin에서 claude를 찾지 못했어요."
    : "PATH와 사용자 설치 폴더에서 Claude Code 실행 파일을 찾지 못했어요.";

/**
 * Claude Code에 wecut을 넣는다. 넣으면 true.
 * @param {{ opening?: boolean }} [options] opening: "Claude Code 열기"에서 불렀다 (끝난 뒤 안내 창 없이 바로 연다)
 */
const connectClaudeCode = async ({ opening = false } = {}) => {
  const win = focusedState()?.win;
  if (await portableBlocked(win, "Claude Code")) return false;
  const current = settings.get("aiFolders") || [];
  const { response } = await dialog.showMessageBox(win, {
    type: "info",
    message: "Claude Code(터미널)가 영상을 편집할 수 있게 연결할까요?",
    detail:
      "Claude Code 설정(사용자 전체)에 wecut을 더해요. 어느 폴더에서 Claude Code를 켜도 쓸 수 있어요.\n" +
      `${WHAT_AI_CAN_DO}\n\n` +
      (current.length ? `AI가 볼 영상 폴더 (Claude Desktop·ChatGPT와 공통):\n${current.join("\n")}` : "먼저 AI가 볼 영상 폴더를 골라요."),
    buttons: current.length ? ["연결", "폴더 다시 고르고 연결", "취소"] : ["폴더 고르고 연결", "취소"],
    defaultId: 0,
    cancelId: current.length ? 2 : 1,
    noLink: true,
  });
  if (response === (current.length ? 2 : 1)) return false;
  let folders = current;
  if (!current.length || response === 1) {
    folders = await pickAiFolders(win);
    if (!folders) return false;
  }
  settings.set("aiFolders", folders);
  broadcast("ai:settings", { aiFolders: folders });
  const claude = claudeCodeConfig.findClaude();
  if (!claude) {
    await offerClaudeCodeRequest(win, "Claude Code를 찾지 못했어요.", claudeNotFoundDetail(), { notFound: true });
    return false;
  }
  try {
    await claudeCodeConfig.connect(claude, aiEntry());
  } catch (error) {
    await offerClaudeCodeRequest(win, "Claude Code에 연결하지 못했어요.", error.message);
    return false;
  }
  claudeCodeConnected = true;
  refreshMenu();
  broadcast("ai:settings", { aiConnected: true });
  if (opening) return true;
  const { response: next } = await dialog.showMessageBox(win, {
    type: "info",
    message: "Claude Code에 연결했어요.",
    detail:
      "[Claude Code 열기]를 누르면 새 터미널 창에 Claude Code가 이 영상 폴더에서 열려요. " +
      "이미 켜 둔 Claude Code는 새로 열거나 대화창에서 /mcp를 누르면 wecut 도구가 보여요.\n" +
      `${EXAMPLES}\n\nAI가 볼 영상 폴더:\n${folders.join("\n")}`,
    buttons: ["Claude Code 열기", "확인"],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  if (next === 0) await openClaudeCode();
  return true;
};

/** 읽기만 하는 wecut 도구. 앱에서 연 Claude Code 창에서는 묻지 않고 쓴다 (고치는 도구는 Claude Code가 그대로 묻는다) */
// transcribe는 영상 파일을 바꾸지 않지만 오래 걸리는 음성 인식을 시작하고 단어장을 프로젝트에 적으므로 묻게 둔다
const ASK_FIRST = new Set(["transcribe"]);
const READ_ONLY_TOOLS = require("../mcp/server.cjs")
  .TOOLS.filter((tool) => tool.annotations?.readOnlyHint && !ASK_FIRST.has(tool.name))
  .map((tool) => tool.name);

/** 새로 연 Claude Code의 첫 부탁: wecut에 붙었는지 바로 보이게 열린 프로젝트만 확인한다 (대본·장면은 읽지 않는다) */
const CLAUDE_CODE_PROMPT = "wecut 도구(get_open_projects)로 지금 wecut에 열린 영상 프로젝트를 확인하고, 그 영상으로 무엇을 도와줄지 짧게 물어봐 줘.";

/**
 * 새 터미널 창에 Claude Code를 연다. 아직 연결하지 않았으면 먼저 연결한다.
 * 지금 보는 프로젝트(없으면 원본 영상)의 폴더, 그것도 없으면 AI가 볼 영상 폴더에서 연다.
 */
const openClaudeCode = async () => {
  const state = focusedState();
  const win = state?.win;
  if (process.env.PORTABLE_EXECUTABLE_FILE) {
    await showError(win, "포터블판은 Claude Code에 연결할 수 없어요.", "설치판 wecut을 설치한 뒤 열어 주세요.");
    return;
  }
  const claude = claudeCodeConfig.findClaude();
  if (!claude) {
    await offerClaudeCodeRequest(win, "Claude Code를 찾지 못했어요.", claudeNotFoundDetail(), { notFound: true });
    return;
  }
  // 켤 때 확인이 아직 끝나지 않았을 수 있어 한 번 더 본다
  if (!claudeCodeConnected) claudeCodeConnected = await claudeCodeConfig.isConnected(claude).catch(() => false);
  if (!claudeCodeConnected && !(await connectClaudeCode({ opening: true }))) return;
  const cwd = claudeCodeConfig.startFolder({ activeFile: state?.filePath || state?.mediaPaths?.[0] || null, folders: settings.get("aiFolders") || [] });
  try {
    await claudeCodeConfig.openTerminal({ claude, cwd, prompt: CLAUDE_CODE_PROMPT, readOnlyTools: READ_ONLY_TOOLS });
  } catch (error) {
    await showError(win, "Claude Code를 열지 못했어요.", error.message);
    return;
  }
  refreshMenu();
  notifyFocused(`Claude Code를 새 창에서 열었어요: ${cwd}`, "success");
};

const disconnectClaudeCode = async () => {
  const win = focusedState()?.win;
  const claude = claudeCodeConfig.findClaude();
  if (!claude) {
    await showError(win, "Claude Code를 찾지 못했어요.", `Claude Code 대화창에서 \`claude mcp remove --scope user ${claudeCodeConfig.SERVER_NAME}\`를 실행해 달라고 해 주세요.`);
    return;
  }
  try {
    await claudeCodeConfig.disconnect(claude);
  } catch (error) {
    await showError(win, "Claude Code 연결을 끊지 못했어요.", error.message);
    return;
  }
  claudeCodeConnected = false;
  refreshMenu();
  broadcast("ai:settings", { aiConnected: anyAiConnected() });
  await showInfo(win, "Claude Code 연결을 끊었어요.", "Claude Code를 새로 열면 반영돼요.");
};

const chooseAiFolders = async () => {
  const win = focusedState()?.win;
  const folders = await pickAiFolders(win);
  if (!folders) return;
  settings.set("aiFolders", folders);
  broadcast("ai:settings", { aiFolders: folders });
  await showInfo(win, "AI가 볼 영상 폴더를 바꿨어요.", folders.join("\n"));
};

const disconnect = async (config, appName, after) => {
  const win = focusedState()?.win;
  try {
    config.uninstallServer();
  } catch (error) {
    await showError(win, `${appName} 설정을 고치지 못했어요.`, error.message);
    return;
  }
  refreshMenu();
  broadcast("ai:settings", { aiConnected: anyAiConnected() });
  await showInfo(win, `${appName} 연결을 끊었어요.`, after);
};

/** 설치판을 옮기거나 새로 설치해 실행 파일 자리가 바뀌었으면 연결 설정을 따라 고친다 (연결한 경우에만) */
const refreshAiEntries = () => {
  if (!app.isPackaged || process.env.PORTABLE_EXECUTABLE_FILE) return;
  for (const config of [claudeConfig, chatgptConfig]) {
    try {
      config.refreshServerEntry(aiEntry());
    } catch {
      // 다음에 연결 메뉴에서 오류를 확인할 수 있다
    }
  }
};

/** 예전 이름(wenote video, 'wenote-video')으로 넣은 AI 연결을 'wecut'으로 옮긴다 (설치판만, 한 번) */
const migrateFormerAi = () => {
  if (!app.isPackaged || process.env.PORTABLE_EXECUTABLE_FILE || settings.get("formerAiMigrated")) return;
  formerName.migrateDesktopAi({ entry: aiEntry(), claudeConfig, chatgptConfig });
};
const migrateFormerClaudeCode = async () => {
  if (!app.isPackaged || process.env.PORTABLE_EXECUTABLE_FILE || settings.get("formerAiMigrated")) return;
  try {
    await formerName.migrateClaudeCode({ entry: aiEntry(), claudeCodeConfig });
    settings.set("formerAiMigrated", true);
  } catch {
    // claude가 답하지 않으면 다음에 켤 때 다시 옮긴다
  }
};

const broadcast = (channel, payload) => {
  for (const state of documents.values()) if (!state.contents.isDestroyed()) state.contents.send(channel, payload);
};

// ── AI 통로: MCP 서버의 부탁을 편집 화면에 넘긴다 ─────────────────────

let aiRequestSerial = 0;
const aiPending = new Map();

/** 편집 화면에 AI 부탁을 보내고 답을 기다린다 */
const askTab = (state, method, params, timeout = 110_000) =>
  new Promise((resolve, reject) => {
    if (!state || state.closed || state.contents.isDestroyed()) {
      reject(Object.assign(new Error("그 탭이 없어요."), { code: "NO_TAB" }));
      return;
    }
    aiRequestSerial += 1;
    const id = aiRequestSerial;
    const timer = setTimeout(() => {
      aiPending.delete(id);
      reject(Object.assign(new Error("편집 화면이 답하지 않아요."), { code: "TIMEOUT" }));
    }, timeout);
    aiPending.set(id, { state, resolve, reject, timer });
    state.contents.send("ai:request", { id, method, params });
  });

const rejectAiRequests = (state, message) => {
  for (const [id, pending] of aiPending) {
    if (pending.state !== state) continue;
    clearTimeout(pending.timer);
    aiPending.delete(id);
    pending.reject(Object.assign(new Error(message), { code: "NO_TAB" }));
  }
};

ipcMain.on("ai:response", (_event, { id, result, error }) => {
  const pending = aiPending.get(id);
  if (!pending) return;
  clearTimeout(pending.timer);
  aiPending.delete(id);
  if (error) pending.reject(Object.assign(new Error(error.message || "처리하지 못했어요."), { code: error.code || "APP" }));
  else pending.resolve(result);
});

/** 편집 화면이 프로젝트를 다 읽을 때까지 기다린다 */
const whenReady = (state, timeout = 60_000) =>
  state.ready
    ? Promise.resolve(state)
    : new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Object.assign(new Error("영상을 여는 데 너무 오래 걸려요."), { code: "TIMEOUT" })), timeout);
        state.waiters.push(() => {
          clearTimeout(timer);
          resolve(state);
        });
      });

const tabOf = (id) => {
  const state = documents.get(Number(id));
  if (!state || !state.hasDoc) throw Object.assign(new Error(`tab:${id} 프로젝트가 없어요. get_open_projects로 다시 확인해 주세요.`), { code: "NO_TAB" });
  return state;
};

const showTab = (state) => {
  activateTab(state.host, state.id);
  if (state.win.isMinimized()) state.win.restore();
};

/** 이 폴더(또는 그 위 폴더)가 이미 AI가 볼 영상 폴더인가 */
const insideAiFolders = (folder) =>
  (settings.get("aiFolders") || []).some((root) => {
    const relative = path.relative(path.resolve(root), folder);
    return relative === "" || (!!relative && !relative.startsWith("..") && !path.isAbsolute(relative));
  });

/**
 * AI가 폴더를 보게 해 달라고 할 때: 사용자에게 묻고 허락하면 AI가 볼 영상 폴더에 더한다. 허락 없이는 절대 더하지 않는다.
 * @returns {Promise<{ folder: string, status: "already"|"added"|"denied" }>}
 */
const requestFolderAccess = async ({ path: input, reason = "" } = {}) => {
  if (typeof input !== "string" || !input.trim()) throw Object.assign(new Error("path에 폴더나 파일 경로를 주세요."), { code: "BAD_PATH" });
  const resolved = path.resolve(input.trim().replace(/^["']|["']$/g, ""));
  let folder = resolved;
  try {
    if (!fs.statSync(resolved).isDirectory()) folder = path.dirname(resolved);
  } catch {
    throw Object.assign(new Error(`그런 폴더·파일이 없어요: ${resolved}`), { code: "ENOENT" });
  }
  if (insideAiFolders(folder)) return { folder, status: "already" };
  const host = focusedHost() || [...hosts][0];
  const win = host?.win && !host.win.isDestroyed() ? host.win : null;
  if (win) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
  // 드라이브 전체·사용자 폴더 전체처럼 넓은 곳은 따로 알린다
  const fold = (value) => (isMac ? path.resolve(value) : path.resolve(value).toLowerCase());
  const home = fold(app.getPath("home"));
  // 드라이브 맨 위, 사용자 폴더, 사용자 폴더를 품은 위 폴더(C:\Users 등)
  const wide = path.parse(folder).root === folder || home === fold(folder) || home.startsWith(`${fold(folder)}${path.sep}`);
  const { response } = await dialog.showMessageBox(win, {
    type: "question",
    message: "AI가 이 폴더의 영상을 보려고 해요. 허락할까요?",
    detail: [
      folder,
      reason ? `\nAI가 말한 까닭: ${String(reason).slice(0, 300)}` : "",
      wide ? "\n⚠ 드라이브(또는 사용자 폴더) 전체예요. 영상이 있는 폴더만 고르는 편이 안전해요." : "",
      "\n허락하면 AI 메뉴의 'AI가 볼 영상 폴더'에 더해요. 원본 영상은 바뀌지 않고, 언제든 그 메뉴에서 뺄 수 있어요.",
    ].join(""),
    buttons: ["허락", "거절"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  });
  if (response !== 0) return { folder, status: "denied" };
  const folders = [...new Set([...(settings.get("aiFolders") || []), folder])];
  settings.set("aiFolders", folders);
  broadcast("ai:settings", { aiFolders: folders });
  return { folder, status: "added" };
};

const aiHandlers = {
  ping: async () => ({ version: app.getVersion(), pid: process.pid }),
  request_folder_access: requestFolderAccess,
  list: async () => openProjectList(),
  open: async ({ path: filePath, reveal = false }) => {
    if (typeof filePath !== "string" || !(isVideoPath(filePath) || isProjectPath(filePath))) throw Object.assign(new Error("영상 파일이나 .wnv 프로젝트 경로가 필요해요."), { code: "BAD_PATH" });
    const resolved = path.resolve(filePath);
    let state = findOpen(resolved);
    if (!state) {
      const doc = isProjectPath(resolved) ? await loadProjectDoc(resolved) : { kind: "video", info: await probeVideo(resolved) };
      state = findOpen(resolved);
      if (!state) {
        if (!hosts.size) createWindow({});
        state = openDoc({ ...doc, reveal }, focusedState());
      }
    }
    showTab(state);
    await whenReady(state);
    return { tab: state.id, title: displayName(state) };
  },
  focus: async ({ tab }) => {
    const state = tabOf(tab);
    showTab(state);
    return { tab: state.id };
  },
  /** 편집 화면의 명령 (읽기·편집·음성 인식·장면·내보내기 등) */
  run: async ({ tab, command, args, show = true }) => {
    const state = tabOf(tab);
    if (show) showTab(state);
    await whenReady(state);
    // wait_seconds(음성 인식·내보내기를 기다리는 시간)가 길면 편집 화면의 답도 그만큼 기다린다
    const wait = Math.min(600, Number(args?.wait_seconds) || 0);
    const result = await askTab(state, "run", { command, args: args || {} }, Math.max(110_000, (wait + 30) * 1000));
    return { ...result, title: displayName(state) };
  },
  /** AI가 쓴 HTML 장표를 그림으로 그린다 (얹기는 그 뒤 run add_slides). 그린 묶음을 모든 탭의 캐릭터 목록에 알린다 */
  render_slides: async ({ tab, title, slides: list, css }) => {
    const state = tabOf(tab);
    if (!Array.isArray(list) || !list.length) throw Object.assign(new Error("그릴 장표가 없어요."), { code: "BAD_ARGS" });
    const rendered = await slides.renderSlides({ slidesDir: path.join(userData(), "slides"), title: String(title || displayName(state) || "장표").slice(0, 80), slides: list, css: String(css || "") });
    broadcast("characters:changed", null);
    return { deck: rendered.deck, dir: rendered.dir, slides: rendered.slides.map((item) => ({ number: item.number, id: `slide-${rendered.deck}-${item.number}`, file: item.file })) };
  },
};

/** AI가 일하는 동안 탭에 표시한다 */
const onAiActivity = (method, params) => {
  const state = params.tab ? documents.get(Number(params.tab)) : focusedState();
  if (!state || state.contents.isDestroyed()) return;
  state.contents.send("ai:activity", { method, command: params.command || null });
  state.aiBusy = true;
  sendTabs(state.host);
  clearTimeout(state.aiBusyTimer);
  state.aiBusyTimer = setTimeout(() => {
    state.aiBusy = false;
    if (!state.closed) sendTabs(state.host);
  }, 4000);
};

// ── 음성 인식 ─────────────────────────────────────────────────────────

const sttJobs = new Map();

const sendSttProgress = (filePath, progress) => broadcast("stt:progress", { path: filePath, ...progress });

/** 마지막으로 인식에 쓴 장치 (메뉴·상태 표시용) */
let sttDevice = null;

/**
 * 영상 하나를 인식해 대본(문장·낱말, 원본 시간)을 만든다. 같은 영상·모델·단어장의 결과는 cache/에 남겨 다시 쓴다.
 * @param {string} filePath
 * @param {string} [modelId]
 * @param {{ vocabulary?: string|string[], range?: { start: number, end: number }, force?: boolean }} [options]
 *   vocabulary: 단어장 (고유명사·용어, whisper 앞 문장으로 준다). range: 원본 시간 이 구간만 다시 인식 (결과는 그 구간의 문장만).
 *   force: 남겨 둔 결과를 쓰지 않고 다시 인식.
 */
const transcribeMedia = (filePath, modelId = settings.get("sttModel"), { vocabulary = "", range = null, force = false } = {}) => {
  const model = stt.MODELS[modelId] ? modelId : "large-v3-turbo";
  // 엔진이 명령줄 한글을 읽지 못하면(UTF-8 설정이 없는 Windows 엔진) 단어장을 넘기지 않으므로, 단어장 없이 인식한 것으로 남긴다
  const engineForPrompt = stt.findEngine({ appRoot: APP_ROOT, resourcesPath: process.resourcesPath, dev: DEV });
  const prompt = engineForPrompt && !stt.engineInfo(engineForPrompt).utf8 ? "" : stt.promptFromVocabulary(vocabulary);
  // 단어장이 다르면 결과도 다르다: 남겨 두는 파일 이름에 단어장 표시를 붙인다
  const promptKey = prompt ? `.v${require("node:crypto").createHash("sha1").update(prompt).digest("hex").slice(0, 8)}` : "";
  const rangeKey = range ? `|${range.start.toFixed(2)}-${range.end.toFixed(2)}` : "";
  const jobKey = `${mediaKeyOf(filePath)}|${model}${promptKey}${rangeKey}`;
  if (sttJobs.has(jobKey)) return sttJobs.get(jobKey).promise;
  const controller = new AbortController();
  let device = null;
  const progress = (value) => sendSttProgress(filePath, { ...value, ...(device ? { device } : {}), ...(range ? { range } : {}) });
  const promise = (async () => {
    const info = await media.probe(filePath);
    const key = media.mediaKey(info);
    // 마이크 트랙이 따로 있으면 그 트랙만 듣는다 (남겨 두는 결과도 따로)
    const track = Number.isInteger(info.micTrack) ? info.micTrack : null;
    const trackKey = track === null ? "" : `.a${track}`;
    const cached = path.join(cacheDir(), `${key}.${model}${promptKey}${trackKey}.${stt.RECIPE}.transcript.json`);
    // whisper 결과 그대로(낱말 기준점 포함)도 남겨 둔다: 대본 다듬는 방법이 나아지면 다시 인식하지 않고 새로 다듬는다
    const rawCached = path.join(cacheDir(), `${key}.${model}${promptKey}${trackKey}.${stt.RECIPE}.whisper.json`);
    const { transcript: transcriptModule, levels: levelsModule } = await engine();
    const build = async (json) => {
      const levelBytes = await media.levels(info, cacheDir(), { audioTrack: track });
      const segments = transcriptModule.parseWhisper(json, { duration: info.duration, levels: levelBytes.length ? levelsModule.levelsFromBytes(levelBytes) : null });
      return { language: json.result?.language || "ko", model, ...(prompt ? { vocabulary: prompt } : {}), ...(track !== null ? { track: info.audioTracks[track]?.name || `소리 ${track + 1}` } : {}), createdAt: new Date().toISOString(), segments };
    };
    if (!range && !force) {
      try {
        return await build(JSON.parse(await fs.promises.readFile(rawCached, "utf8")));
      } catch {
        // whisper 결과가 없다 (예전 판이 만든 대본만 있거나 처음)
      }
      try {
        return JSON.parse(await fs.promises.readFile(cached, "utf8"));
      } catch {
        // 새로 인식한다
      }
    }
    if (!info.hasAudio) throw Object.assign(new Error("소리가 없는 영상이에요."), { code: "NO_AUDIO" });
    const enginePath = stt.findEngine({ appRoot: APP_ROOT, resourcesPath: process.resourcesPath, dev: DEV });
    if (!enginePath) throw Object.assign(new Error("음성 인식 엔진을 찾지 못했어요. wecut을 다시 설치해 주세요."), { code: "NO_ENGINE" });
    if (!stt.modelReady(userData(), model)) {
      progress({ phase: "download", percent: 0 });
      await stt.downloadModel(userData(), model, {
        signal: controller.signal,
        onProgress: ({ received, total }) => progress({ phase: "download", percent: Math.round((received / total) * 100), received, total }),
      });
      refreshMenu();
    }
    progress({ phase: "audio", percent: 0 });
    const work = path.join(userData(), "work");
    await fs.promises.mkdir(work, { recursive: true });
    // 같은 영상을 다른 모델로 동시에 인식해도 파일이 겹치지 않게 모델 이름을 붙인다
    const wav = path.join(work, `${key}.${model}${promptKey}${range ? `.${Math.round(range.start * 1000)}-${Math.round(range.end * 1000)}` : ""}.wav`);
    // 구간 다시 인식: 앞뒤를 조금 넉넉히 꺼내 문장이 잘리지 않게 한다
    const from = range ? Math.max(0, range.start - 0.5) : 0;
    const length = range ? Math.min(info.duration, range.end + 0.5) - from : 0;
    try {
      await media.extractWav(filePath, wav, { signal: controller.signal, start: from, duration: length, audioTrack: track });
      progress({ phase: "recognize", percent: 0 });
      let json = await stt.runWhisper({
        engine: enginePath,
        userDataDir: userData(),
        wav,
        model,
        prompt,
        signal: controller.signal,
        onDevice: (found) => {
          device = found;
          sttDevice = found;
          progress({ phase: "recognize", percent: 0 });
        },
        onProgress: (percent) => progress({ phase: "recognize", percent }),
      });
      if (range) {
        json = transcriptModule.shiftWhisper(json, from);
        return { ...(await build(json)), range };
      }
      const result = await build(json);
      await fs.promises.mkdir(cacheDir(), { recursive: true });
      await fs.promises.writeFile(rawCached, JSON.stringify(json));
      await fs.promises.writeFile(cached, JSON.stringify(result));
      return result;
    } finally {
      fs.promises.rm(wav, { force: true }).catch(() => {});
    }
  })();
  sttJobs.set(jobKey, { promise, controller, path: filePath });
  promise
    .then(() => progress({ phase: "done", percent: 100 }))
    .catch((error) => progress({ phase: "error", percent: 0, message: error.message }))
    .finally(() => sttJobs.delete(jobKey));
  return promise;
};

// ── 내보내기 ──────────────────────────────────────────────────────────

const exportJobs = new Map();

// ── 메뉴 동작 ─────────────────────────────────────────────────────────

const codexConnection = createCodexConnection({
  app, dialog, shell, config: chatgptConfig, codex: codexConfig, entry: aiEntry,
  getWindow: () => focusedState()?.win,
  getFolder: () => { const state = focusedState(); return codexConfig.startFolder({ activeFile: state?.filePath || state?.mediaPaths?.[0], folders: settings.get("aiFolders") || [] }); },
  getFolders: () => settings.get("aiFolders") || [], pickFolders: pickAiFolders,
  saveFolders: (folders) => settings.set("aiFolders", folders),
  changed: () => { refreshMenu(); broadcast("ai:settings", { aiFolders: settings.get("aiFolders") || [], aiConnected: anyAiConnected() }); }, notify: notifyFocused, showError,
  prompt: CLAUDE_CODE_PROMPT, appName: "wecut",
});

const menuActions = {
  connectCodex: () => codexConnection.connect(),
  openCodex: () => codexConnection.open(),
  disconnectCodex: () => codexConnection.disconnect(),
  send: sendToFocused,
  connectClaude,
  connectChatGPT,
  chooseAiFolders,
  disconnectClaude: () => disconnect(claudeConfig, "Claude Desktop", "Claude Desktop을 다시 켜면 반영돼요."),
  disconnectChatGPT: () => codexConnection.disconnect("ChatGPT Desktop"),
  connectClaudeCode: () => connectClaudeCode(),
  disconnectClaudeCode,
  openClaudeCode,
  newWindow: () => createWindow({}),
  openDialog,
  openPaths: (paths) => openPaths(paths),
  clearRecent: () => {
    settings.clearRecent();
    refreshMenu();
  },
  showInFolder: () => {
    const state = focusedState();
    const target = state?.filePath || state?.mediaPaths?.[0];
    if (target) shell.showItemInFolder(target);
  },
  openCharacterFolder: async () => {
    await fs.promises.mkdir(charactersDir(), { recursive: true });
    shell.openPath(charactersDir());
  },
  setSttModel: (id) => {
    settings.set("sttModel", id);
    refreshMenu();
    broadcast("ai:settings", { sttModel: id });
  },
  closeTab: () => requestCloseTab(focusedState()),
  closeWindow: () => focusedHost()?.win.close(),
  nextTab: (step) => {
    const host = focusedHost();
    if (!host || host.tabs.length < 2) return;
    const index = host.tabs.findIndex((tab) => tab.id === host.activeId);
    activateTab(host, host.tabs[(index + step + host.tabs.length) % host.tabs.length].id);
  },
  toggleDevTools: () => focusedState()?.contents.toggleDevTools(),
  reload: () => focusedState()?.contents.reload(),
  showLicense: () => showTextFile("사용 라이선스", "LICENSE"),
  showNotices: () => showTextFile("제3자 라이선스 고지", "THIRD-PARTY-NOTICES.txt"),
  about: () =>
    dialog.showMessageBox(focusedHost()?.win, {
      type: "info",
      title: "wecut 정보",
      message: `wecut ${app.getVersion()}`,
      detail:
        "영상 편집기 — AI(Claude·ChatGPT)가 컷·무음·음량·자막·캐릭터를 편집하는 모습을 보며 함께 다듬는 영상\n\n" +
        "영상 처리: FFmpeg 6.1.1 (GPL v3, 별도 프로그램으로 실행)\n" +
        "  소스: github.com/weniv/wenote-releases/releases/tag/wecut-ffmpeg-source\n" +
        "음성 인식: whisper.cpp (MIT), OpenAI Whisper 모델 (MIT)\n" +
        "캐릭터: 위니브 프렌즈 © WENIV\n\n© WENIV",
      buttons: ["확인"],
    }),
};

// ── 화면과 주고받기 ───────────────────────────────────────────────────

ipcMain.handle("doc:initial", (event) => {
  const state = stateOf(event);
  return state ? payloadOf(state) : null;
});

/** 편집 화면이 프로젝트를 다 읽었다 (AI가 기다리는 경우) */
ipcMain.on("doc:ready", (event, { hasDoc, loadId, mediaPaths } = {}) => {
  const state = stateOf(event);
  if (!state || (loadId !== undefined && loadId !== state.loadId)) return;
  state.ready = true;
  state.hasDoc = !!hasDoc || state.hasDoc;
  if (Array.isArray(mediaPaths)) state.mediaPaths = mediaPaths;
  state.doc = null; // 화면이 받았으니 메모리에서 놓는다
  state.reveal = false;
  const waiters = state.waiters.splice(0);
  for (const resolve of waiters) resolve();
  sendTabs(state.host);
});

ipcMain.on("doc:dirty", (event, dirty) => {
  const state = stateOf(event);
  if (!state || state.dirty === !!dirty) return;
  state.dirty = !!dirty;
  // 저장했다 (또는 되돌려서 저장한 것과 같아졌다): 복구 파일이 필요 없다
  if (!state.dirty && state.recoveryId) recovery?.clear(state.recoveryId).catch(() => {});
  updateTitle(state);
});

ipcMain.handle("recovery:write", async (event, { text, title } = {}) => {
  const state = stateOf(event);
  if (!state || !recovery || typeof text !== "string" || !state.dirty) return false;
  const id = state.recoveryId;
  if (!id) return false;
  await recovery.write(id, { text, filePath: state.filePath, title: String(title || displayName(state)), mediaPaths: state.mediaPaths });
  // 쓰는 동안 저장했거나 닫았으면 방금 쓴 것을 지운다 (쓰기·지우기는 차례대로 한다)
  if (!state.dirty || state.closed || state.recoveryId !== id) {
    await recovery.clear(id);
    return false;
  }
  return true;
});

ipcMain.handle("recovery:open", async (_event, id) => {
  const entry = recoveryList().find((item) => item.id === id);
  if (!entry) return { error: "되살릴 편집이 없어요." };
  try {
    await openRecovered(entry);
    return { ok: true };
  } catch (error) {
    return { error: error.message };
  }
});

ipcMain.handle("recovery:discard", async (_event, id) => {
  if (recovery && recoveryList().some((item) => item.id === id)) await recovery.clear(id);
  return recoveryList();
});

ipcMain.on("doc:media-paths", (event, paths) => {
  const state = stateOf(event);
  if (!state || !Array.isArray(paths)) return;
  state.mediaPaths = paths.filter((item) => typeof item === "string");
  writeAiSession();
});

ipcMain.handle("doc:open-paths", async (event, paths) => !!(await openPaths(paths, stateOf(event))));
ipcMain.handle("doc:open-dialog", () => openDialog());

/** 영상 더 넣기 (이어 붙이기): 고른 파일들의 정보 */
ipcMain.handle("doc:pick-videos", async (event) => {
  const state = stateOf(event);
  const result = await dialog.showOpenDialog(state?.win, {
    title: "이어 붙일 영상 고르기",
    defaultPath: state?.mediaPaths?.[0] ? path.dirname(state.mediaPaths[0]) : app.getPath("videos"),
    properties: ["openFile", "multiSelections"],
    filters: [{ name: "영상", extensions: VIDEO_EXTENSIONS }],
  });
  if (result.canceled) return [];
  const infos = [];
  for (const file of result.filePaths) {
    try {
      infos.push(await probeVideo(file));
    } catch (error) {
      await showError(state?.win, `'${path.basename(file)}'을(를) 넣지 못했어요.`, error.message);
    }
  }
  return infos;
});

/**
 * 저장. saveAs면 저장 창을 띄운다. target이 있으면(AI의 다른 이름으로 저장) 창 없이 그 경로에.
 * @returns {null | { error } | { filePath, name }}
 */
ipcMain.handle("doc:save", async (event, { text, saveAs = false, target = null, suggestedName = "" }) => {
  const state = stateOf(event);
  if (!state) return { error: "프로젝트를 찾지 못했어요." };
  let filePath = target || state.filePath;
  if (!filePath || (saveAs && !target)) {
    const baseName = suggestedName || displayName(state).replace(/\.wnv$/i, "");
    const near = state.filePath ? path.dirname(state.filePath) : state.mediaPaths?.[0] ? path.dirname(state.mediaPaths[0]) : app.getPath("videos");
    const result = await dialog.showSaveDialog(state.win, {
      title: "프로젝트 저장",
      defaultPath: path.join(near, `${baseName}.${PROJECT_EXTENSION}`),
      filters: [{ name: "wecut 프로젝트", extensions: [PROJECT_EXTENSION] }],
    });
    if (result.canceled || !result.filePath) return null;
    filePath = isProjectPath(result.filePath) ? result.filePath : `${result.filePath}.${PROJECT_EXTENSION}`;
  }
  const temp = path.join(path.dirname(filePath), `.${path.basename(filePath)}.${process.pid}.tmp`);
  try {
    await fs.promises.writeFile(temp, String(text), "utf8");
    await replaceFile(temp, filePath);
    state.filePath = filePath;
    state.name = null;
    state.hasDoc = true;
    rememberRecent(filePath);
    updateTitle(state);
    return { filePath, name: path.basename(filePath) };
  } catch (error) {
    // 원본이 옆으로 비켜진 채 남았으면 새 내용이 든 임시 파일도 지우지 않는다
    if (error?.asidePath) error.tempPath = temp;
    else await fs.promises.rm(temp, { force: true }).catch(() => {});
    return { error: saveErrorMessage(error) };
  }
});

/** 영상 정보 (화면이 영상을 더 넣을 때) */
ipcMain.handle("media:probe", async (_event, filePath) => {
  try {
    return { info: await probeVideo(filePath) };
  } catch (error) {
    return { error: error.message };
  }
});

ipcMain.handle("media:levels", async (_event, info) => {
  const bytes = await media.levels(info, cacheDir());
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
});

ipcMain.handle("media:motion", async (_event, info) => {
  const bytes = await media.motion(info, cacheDir());
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
});

ipcMain.handle("media:thumbs", async (_event, info) => {
  try {
    return await media.thumbnails(info, cacheDir());
  } catch {
    return null;
  }
});

ipcMain.handle("media:frame", async (_event, { path: filePath, time, width, crop, turn }) => {
  if (!allowedMedia.has(mediaKeyOf(filePath))) throw new Error("열지 않은 영상이에요.");
  const box = crop && ["x", "y", "w", "h"].every((key) => Number.isFinite(crop[key])) ? crop : null;
  const bytes = await media.frame(filePath, time, width, box, turn);
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
});

/** 화면이 재생하지 못하는 영상(HEVC·ProRes 등): 미리보기용 H.264 사본을 만든다 (내보내기는 원본을 쓴다) */
const proxyJobs = new Map();
ipcMain.handle("media:proxy", async (_event, info) => {
  const keyPath = mediaKeyOf(info.path);
  if (proxies.has(keyPath)) return { ok: true };
  if (!proxyJobs.has(keyPath)) {
    const job = (async () => {
      const out = path.join(cacheDir(), `${media.mediaKey(info)}-preview.mp4`);
      if (!fs.existsSync(out)) {
        await fs.promises.mkdir(cacheDir(), { recursive: true });
        const temp = `${out}.part.mp4`;
        const { code, stderr } = await media.run(
          ["-v", "error", "-y", "-i", info.path, "-vf", "scale=-2:'min(720,ih)'", "-c:v", "libx264", "-preset", "veryfast", "-crf", "26", "-g", "15", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", "-progress", "pipe:1", temp],
          {
            onStdout: (chunk) => {
              const match = String(chunk).match(/out_time_us=(\d+)/g);
              if (match) broadcast("proxy:progress", { path: info.path, percent: Math.min(99, Math.round((Number(match.at(-1).split("=")[1]) / 1e6 / info.duration) * 100)) });
            },
          }
        );
        if (code !== 0) throw new Error(`미리보기 사본을 만들지 못했어요. ${stderr.trim().split("\n").pop() || ""}`);
        await fs.promises.rename(temp, out);
      }
      proxies.set(keyPath, out);
      return { ok: true };
    })();
    proxyJobs.set(keyPath, job);
    job.finally(() => proxyJobs.delete(keyPath)).catch(() => {});
  }
  try {
    return await proxyJobs.get(keyPath);
  } catch (error) {
    return { error: error.message };
  }
});

ipcMain.handle("stt:status", () => ({
  engine: !!stt.findEngine({ appRoot: APP_ROOT, resourcesPath: process.resourcesPath, dev: DEV }),
  model: settings.get("sttModel"),
  models: Object.fromEntries(Object.entries(stt.MODELS).map(([id, model]) => [id, { label: model.label, size: model.size, ready: stt.modelReady(userData(), id) }])),
  running: [...sttJobs.values()].map((job) => job.path),
  device: sttDevice,
}));

ipcMain.handle("stt:transcribe", async (_event, { path: filePath, model, vocabulary, range, force }) => {
  try {
    const span = range && Number.isFinite(range.start) && Number.isFinite(range.end) && range.end > range.start ? { start: range.start, end: range.end } : null;
    return { transcript: await transcribeMedia(filePath, model, { vocabulary, range: span, force: !!force }) };
  } catch (error) {
    return { error: error.message, code: error.code || "STT" };
  }
});

ipcMain.on("stt:cancel", (_event, filePath) => {
  for (const job of sttJobs.values()) if (samePath(job.path, filePath)) job.controller.abort();
});

ipcMain.handle("export:pick", async (event, { suggestedName }) => {
  const state = stateOf(event);
  const near = state?.filePath ? path.dirname(state.filePath) : state?.mediaPaths?.[0] ? path.dirname(state.mediaPaths[0]) : app.getPath("videos");
  if (DEV && process.env.WECUT_EXPORT_TO) return process.env.WECUT_EXPORT_TO;
  const result = await dialog.showSaveDialog(state?.win, {
    title: "영상 내보내기",
    defaultPath: path.join(near, `${suggestedName || "영상"}.mp4`),
    filters: [{ name: "MP4 영상", extensions: ["mp4"] }],
  });
  if (result.canceled || !result.filePath) return null;
  return /\.mp4$/i.test(result.filePath) ? result.filePath : `${result.filePath}.mp4`;
});

ipcMain.handle("export:start", async (event, request) => {
  const state = stateOf(event);
  if (!state) return { error: "프로젝트를 찾지 못했어요." };
  if (exportJobs.has(state.id)) return { error: "이 탭은 이미 내보내는 중이에요." };
  // 원본 영상 위에는 쓰지 않는다 (원본은 그대로 둔다)
  if ((request.project?.media || []).some((item) => samePath(path.resolve(item.path), path.resolve(String(request.output || ""))))) {
    return { error: "원본 영상과 같은 파일로는 내보낼 수 없어요. 다른 이름을 골라 주세요." };
  }
  const characters = await listCharacters(charactersDir());
  const overlays = (request.overlays || []).map((item) => (item.character ? { ...item, file: characters.find((entry) => entry.id === item.character)?.file } : item));
  const controller = new AbortController();
  exportJobs.set(state.id, controller);
  const started = Date.now();
  try {
    const result = await exportVideo(
      { ...request, overlays, encoder: request.encoder || settings.get("encoder") || "auto", quality: request.quality || settings.get("exportQuality") },
      {
        signal: controller.signal,
        onProgress: (ratio) => {
          if (!state.contents.isDestroyed()) state.contents.send("export:progress", { ratio, elapsed: (Date.now() - started) / 1000 });
        },
      }
    );
    if (request.quality) settings.set("exportQuality", request.quality);
    return { ...result, seconds: (Date.now() - started) / 1000 };
  } catch (error) {
    return { error: error.message, code: error.code };
  } finally {
    exportJobs.delete(state.id);
  }
});

ipcMain.on("export:cancel", (event) => exportJobs.get(stateOf(event)?.id)?.abort());

ipcMain.handle("characters:list", async () => {
  const items = await listCharacters(charactersDir());
  return items.map(({ file: _file, ...item }) => ({ ...item, url: `${MEDIA_SCHEME}://character/${encodeURIComponent(item.id)}` }));
});

ipcMain.handle("srt:save", async (event, { text, suggestedName }) => {
  const state = stateOf(event);
  const near = state?.filePath ? path.dirname(state.filePath) : state?.mediaPaths?.[0] ? path.dirname(state.mediaPaths[0]) : app.getPath("videos");
  const result = await dialog.showSaveDialog(state?.win, { title: "자막 파일로 내보내기", defaultPath: path.join(near, `${suggestedName || "자막"}.srt`), filters: [{ name: "SRT 자막", extensions: ["srt"] }] });
  if (result.canceled || !result.filePath) return null;
  await fs.promises.writeFile(result.filePath, `﻿${text}`, "utf8");
  return result.filePath;
});

// 지금 장면을 그림으로 저장 (화면이 그린 PNG 바이트). 원본 옆을 먼저 보여 준다
ipcMain.handle("image:save", async (event, { bytes, suggestedName }) => {
  const state = stateOf(event);
  const near = state?.filePath ? path.dirname(state.filePath) : state?.mediaPaths?.[0] ? path.dirname(state.mediaPaths[0]) : app.getPath("pictures");
  const name = String(suggestedName || "장면").replace(/[\\/:*?"<>|\x00-\x1f]/g, " ").trim() || "장면";
  const result = await dialog.showSaveDialog(state?.win, { title: "지금 장면을 그림으로 저장", defaultPath: path.join(near, `${name}.png`), filters: [{ name: "PNG 그림", extensions: ["png"] }] });
  if (result.canceled || !result.filePath) return null;
  await fs.promises.writeFile(result.filePath, Buffer.from(bytes));
  return result.filePath;
});

ipcMain.handle("srt:open", async (event) => {
  const state = stateOf(event);
  const result = await dialog.showOpenDialog(state?.win, { title: "자막 파일 가져오기", properties: ["openFile"], filters: [{ name: "SRT 자막", extensions: ["srt"] }] });
  if (result.canceled || !result.filePaths.length) return null;
  return fs.promises.readFile(result.filePaths[0], "utf8");
});

ipcMain.on("settings:set", (_event, key, value) => {
  if (key === "sttModel" && stt.MODELS[value]) menuActions.setSttModel(value);
  if (key === "exportQuality" && ["high", "normal", "small"].includes(value)) settings.set("exportQuality", value);
});

ipcMain.on("app:menu", (_event, action) => {
  if (["connectClaude", "connectChatGPT", "connectClaudeCode", "openClaudeCode", "connectCodex", "openCodex", "chooseAiFolders", "openCharacterFolder"].includes(action)) menuActions[action]();
});

ipcMain.on("shell:open-link", (_event, url) => openLink(url));
ipcMain.on("shell:show-in-folder", (_event, filePath) => {
  if (typeof filePath === "string" && fs.existsSync(filePath)) shell.showItemInFolder(filePath);
});

ipcMain.on("window:close", (event, confirmed) => {
  const state = stateOf(event);
  if (!state) return;
  if (confirmed) {
    state.dirty = false;
    destroyTab(state);
  } else cancelClosing(state.host);
});

ipcMain.on("tabs:ready", (event) => sendTabs(hostOfSender(event)));
ipcMain.on("tabs:activate", (event, id) => {
  const host = hostOfSender(event);
  if (host) activateTab(host, id);
});
ipcMain.on("tabs:close", (_event, id) => requestCloseTab(documents.get(id)));
ipcMain.on("tabs:new", (event) => {
  const host = hostOfSender(event);
  if (host) addTab(host, {});
});
ipcMain.on("tabs:move", (event, id, index) => {
  const host = hostOfSender(event);
  if (!host) return;
  const from = host.tabs.findIndex((tab) => tab.id === id);
  if (from < 0) return;
  const [tab] = host.tabs.splice(from, 1);
  host.tabs.splice(Math.max(0, Math.min(host.tabs.length, index)), 0, tab);
  sendTabs(host);
});

// ── 앱 화면·영상 내주기 ───────────────────────────────────────────────

/** 앱 화면 파일을 wecut://app/ 주소로 내준다. app-fonts/는 desktop/fonts */
const serveApp = async (request) => {
  const url = new URL(request.url);
  const relative = decodeURIComponent(url.pathname).replace(/^\/+/, "");
  const fonts = relative.startsWith("app-fonts/");
  const base = fonts ? FONT_DIR : DIST;
  const file = path.normalize(path.join(base, fonts ? relative.slice("app-fonts/".length) : relative));
  if (url.host !== "app" || !file.startsWith(base + path.sep)) return new Response("Not found", { status: 404 });
  const response = await net.fetch(pathToFileURL(file).href).catch(() => null);
  if (!response || !response.ok) return new Response("Not found", { status: 404 });
  const type = MIME_TYPES[path.extname(file).toLowerCase()] || "application/octet-stream";
  return new Response(response.body, { status: 200, headers: { "Content-Type": type } });
};

/** 파일을 내준다. 영상은 되감기(탐색)를 위해 Range 부탁을 받는다 */
const serveFile = async (request, file, type) => {
  let stat;
  try {
    stat = await fs.promises.stat(file);
  } catch {
    return new Response("Not found", { status: 404 });
  }
  // 화면이 소리(WebAudio)와 그림(canvas)으로 다루려면 CORS 허락이 있어야 한다
  const headers = { "Content-Type": type, "Accept-Ranges": "bytes", "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" };
  const range = request.headers.get("Range");
  const match = range && range.match(/bytes=(\d*)-(\d*)/);
  if (match && (match[1] || match[2])) {
    let start = match[1] ? Number(match[1]) : Math.max(0, stat.size - Number(match[2]));
    let end = match[1] && match[2] ? Number(match[2]) : stat.size - 1;
    end = Math.min(end, stat.size - 1);
    if (start > end || start >= stat.size) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${stat.size}` } });
    start = Math.max(0, start);
    const stream = Readable.toWeb(fs.createReadStream(file, { start, end }));
    return new Response(stream, { status: 206, headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${stat.size}`, "Content-Length": String(end - start + 1) } });
  }
  return new Response(Readable.toWeb(fs.createReadStream(file)), { status: 200, headers: { ...headers, "Content-Length": String(stat.size) } });
};

/**
 * wnvmedia:// 주소
 *   file/<경로 base64url>[?proxy=1]  연 영상 (미리보기 사본이 있으면 그것)
 *   thumb/<열쇠>/<번호>.jpg          타임라인 그림
 *   character/<id>                   캐릭터 그림
 */
const serveMedia = async (request) => {
  const url = new URL(request.url);
  const parts = url.pathname.replace(/^\/+/, "").split("/");
  if (url.host === "file") {
    let filePath;
    try {
      filePath = Buffer.from(parts[0], "base64url").toString("utf8");
    } catch {
      return new Response("Bad request", { status: 400 });
    }
    if (!allowedMedia.has(mediaKeyOf(filePath))) return new Response("Forbidden", { status: 403 });
    const proxy = proxies.get(mediaKeyOf(filePath));
    const target = proxy || filePath;
    return serveFile(request, target, MIME_TYPES[path.extname(target).toLowerCase()] || "video/mp4");
  }
  if (url.host === "thumb") {
    const [key, name] = parts;
    if (!/^[0-9a-f]{20}$/.test(key || "") || !/^\d{5}\.jpg$/.test(name || "")) return new Response("Not found", { status: 404 });
    return serveFile(request, path.join(cacheDir(), `${key}-thumbs`, name), "image/jpeg");
  }
  if (url.host === "character") {
    const id = decodeURIComponent(parts[0] || "");
    const item = (await listCharacters(charactersDir())).find((entry) => entry.id === id);
    if (!item) return new Response("Not found", { status: 404 });
    return serveFile(request, item.file, "image/png");
  }
  return new Response("Not found", { status: 404 });
};

const gotLock = DEV && process.env.WECUT_SMOKE ? true : app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", (_event, argv, cwd) => {
    const files = filesFromArgv(argv, cwd);
    const fromAi = argv.includes("--from-ai");
    if (files.length) openPaths(files);
    else if (!hosts.size) createWindow({});
    const host = focusedHost();
    if (host && !fromAi) {
      if (host.win.isMinimized()) host.win.restore();
      host.win.focus();
    }
  });

  app.on("open-file", (event, filePath) => {
    event.preventDefault();
    if (app.isReady()) openPaths([filePath]);
    else pendingOpen.push(filePath);
  });

  app.whenReady().then(async () => {
    settings = createSettings(userData());
    recovery = createRecovery(path.join(userData(), "recovery"));
    migrateFormerAi();
    refreshAiEntries();
    // Claude Code에 연결돼 있는지 (claude를 실행해 본다). 설치 자리가 바뀌었으면 다시 넣는다
    migrateFormerClaudeCode().finally(refreshClaudeCodeState);
    nativeTheme.themeSource = "light";
    protocol.handle(APP_SCHEME, serveApp);
    protocol.handle(MEDIA_SCHEME, serveMedia);
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    refreshMenu();
    bridge = startBridge({ userDataDir: userData(), version: app.getVersion(), handlers: aiHandlers, onActivity: onAiActivity });
    // 그래픽 카드 인코더는 미리 찾아 둔다 (내보내기를 누를 때 기다리지 않게)
    media.detectEncoder().catch(() => {});

    const files = [...pendingOpen, ...filesFromArgv(process.argv, process.cwd())];
    createWindow({});
    if (files.length) await openPaths(files, focusedState());
    else if (!process.argv.includes("--from-ai") && !(DEV && process.env.WECUT_SMOKE)) {
      const reopen = (settings.get("openFiles") || []).filter((file) => fs.existsSync(file));
      if (reopen.length) await openPaths(reopen, focusedState());
      await offerRecovery();
    }

    app.on("activate", () => {
      if (!hosts.size) createWindow({});
    });
  });

  app.on("before-quit", () => {
    quitting = true;
  });

  app.on("will-quit", () => {
    clearTimeout(sessionTimer);
    for (const job of sttJobs.values()) job.controller.abort();
    for (const controller of exportJobs.values()) controller.abort();
    bridge?.stop();
  });

  app.on("window-all-closed", () => {
    if (!isMac || quitting) app.quit();
  });
}
