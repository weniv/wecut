// wecut 웹 — 탭 틀 (데스크톱 desktop/main/main.cjs의 창·탭 관리를 브라우저 한 화면에서)
//
// 메뉴 줄, 탭 줄(desktop/renderer/tabs/tabs.js 그대로), 탭마다 편집 화면 하나(doc.html을 띄운 iframe).
// 편집 화면은 window.wenoteHost로 부탁하고(web/client/doc/bridge.js), 틀은 편집 화면이 넘겨준 통로(bridge)로 알린다.
// 영상은 내 컴퓨터의 파일을 이 브라우저 안에서만 다룬다 (shared/media.js, local/). 서버로는 아무것도 보내지 않는다.
import { createMenuBar } from "./menu.js";
import { fileRevision } from "../shared/fileSafety.js";
import { downloadItems } from "./family.js";
import { alertDialog, askDialog, toast } from "./dialogs.js";
import { clearRecent, getRecent, getSetting, recentFiles, rememberRecent, removeRecent, setSetting } from "../shared/store.js";
import { canPickHandles, isProjectName, isVideoFile, pickFiles, stripExt } from "../shared/files.js";
import { createMediaRegistry, idOfPath, UNSUPPORTED_BROWSER } from "../shared/media.js";
import { sttStatus } from "../local/stt.js";
import { isMac, MOD, shortcutOf, TAB_KEYS } from "../shared/keys.js";
import { droppedNote, parseProject } from "../../../desktop/video/project.js";
import "./host.css";
import { trackPageview } from "./analytics.js";

trackPageview();

const frames = document.querySelector(".frames");
/** PC 설치형 wecut을 내려받는 곳 */
const DOWNLOAD_URL = "https://weniversity.co.kr/store/wecut/";
const VERSION = __APP_VERSION__;
const media = createMediaRegistry();

/** 탭: { id, frame, bridge, spec, name, handle, dirty, hasDoc, attached, mediaPaths } */
let tabs = [];
let activeId = null;
let tabCounter = 0;
let closedIndex = 0;
let tabListener = null;

const tabOf = (win) => tabs.find((tab) => tab.frame.contentWindow === win);
const activeTab = () => tabs.find((tab) => tab.id === activeId);
const displayName = (tab) => tab.name || "새 탭";
// 손대지 않은 시작 화면 탭 (파일을 열면 새 탭 대신 이 탭에 연다)
const isBlank = (tab) => tab && tab.attached && !tab.hasDoc && !tab.dirty && !tab.name;

// ── 탭 줄 (tabs.js가 쓰는 통로: desktop/tabsPreload.cjs와 같은 모양) ──
const sendTabs = () => {
  tabListener?.({
    tabs: tabs.map((tab) => ({ id: tab.id, title: displayName(tab), dirty: tab.dirty, path: tab.name || "", ai: false })),
    activeId,
  });
  const tab = activeTab();
  document.title = tab ? `${tab.dirty ? "● " : ""}${displayName(tab)} - wecut` : "wecut";
};

window.wvTabs = {
  shortcuts: TAB_KEYS,
  onUpdate: (listener) => {
    tabListener = listener;
  },
  ready: () => sendTabs(),
  activate: (id) => activate(id),
  close: (id) => requestClose(tabs.find((tab) => tab.id === id)),
  newTab: () => createTab(),
  move: (id, index) => {
    const from = tabs.findIndex((tab) => tab.id === id);
    if (from < 0) return;
    const [tab] = tabs.splice(from, 1);
    tabs.splice(Math.max(0, Math.min(tabs.length, index)), 0, tab);
    sendTabs();
  },
};

const focusActive = () => {
  if (document.querySelector(".host-backdrop")) return;
  const tab = activeTab();
  if (tab) tab.frame.contentWindow?.focus();
};

const activate = (id) => {
  const tab = tabs.find((item) => item.id === id);
  if (!tab) return;
  activeId = id;
  // 숨긴 탭도 크기는 그대로 둔다 (타임라인 폭을 0으로 재지 않게 display:none을 쓰지 않는다)
  for (const item of tabs) item.frame.classList.toggle("is-active", item.id === id);
  // 보이지 않는 탭은 재생을 멈춘다 (main.cjs activateTab과 같다)
  for (const item of tabs) if (item.id !== id) item.bridge?.command("player:pause");
  sendTabs();
  focusActive();
};

/** 탭을 연다. spec: { kind: "video", info, name } | { kind: "project", filePath, project, transcripts, missing, name, handle } | 없음(시작 화면) */
const createTab = (spec = null) => {
  tabCounter += 1;
  const frame = document.createElement("iframe");
  frame.className = "doc-frame";
  frame.title = "영상 편집";
  frame.src = "doc.html";
  frame.allow = "fullscreen";
  const tab = { id: tabCounter, frame, bridge: null, spec, name: spec?.name || null, handle: spec?.handle || null, dirty: false, hasDoc: !!spec, attached: false, mediaPaths: mediaPathsOf(spec) };
  const at = tabs.findIndex((item) => item.id === activeId);
  tabs.splice(at >= 0 ? at + 1 : tabs.length, 0, tab);
  frames.appendChild(frame);
  activate(tab.id);
  return tab;
};

const mediaPathsOf = (spec) => (spec?.kind === "video" ? [spec.info.path] : spec?.kind === "project" ? spec.project.media.map((item) => item.path) : []);

const destroyTab = (tab) => {
  if (!tabs.includes(tab)) return;
  closedIndex = tabs.indexOf(tab);
  tabs = tabs.filter((item) => item !== tab);
  tab.frame.remove();
  // 브라우저에서는 창을 닫을 수 없으니 마지막 탭을 닫으면 빈 탭을 하나 둔다
  if (!tabs.length) {
    createTab();
    return;
  }
  if (activeId === tab.id) activate(tabs[Math.min(tabs.length - 1, Math.max(0, closedIndex))].id);
  else sendTabs();
};

/** 탭을 닫는다. 고친 내용이 있으면 저장할지 묻고, 저장하면 편집 화면이 저장을 마친 뒤 answerClose로 다시 온다 */
const requestClose = async (tab) => {
  if (!tab || tab.asking) return;
  if (tab.dirty && tab.bridge) {
    tab.asking = true;
    activate(tab.id);
    const answer = await askDialog({
      message: `'${displayName(tab)}'의 편집 내용을 저장할까요?`,
      detail: "저장하지 않으면 편집한 내용이 사라져요. 원본 영상은 그대로예요.",
      buttons: [
        { id: "save", label: "저장", primary: true },
        { id: "discard", label: "저장 안 함" },
        { id: "cancel", label: "취소" },
      ],
      cancelId: "cancel",
    });
    tab.asking = false;
    if (answer === "save") tab.bridge.closeRequest();
    else if (answer === "discard") destroyTab(tab);
    else focusActive();
    return;
  }
  destroyTab(tab);
};

const nextTab = (step) => {
  if (tabs.length < 2) return;
  const index = tabs.findIndex((tab) => tab.id === activeId);
  activate(tabs[(index + step + tabs.length) % tabs.length].id);
};

// ── 영상 열기 (이 브라우저 안에서) ─────────────────────────────────────

let warnedBrowser = false;

/**
 * 내 컴퓨터의 영상을 연다(정보 읽기). 서버로 보내지 않는다.
 * @returns {Promise<object | null>} 영상 정보 (열지 못하면 알리고 null)
 */
const openLocalVideo = async (file) => {
  try {
    const info = await media.open(file);
    const support = media.support();
    if ((!support.decode || !support.encode) && !warnedBrowser) {
      warnedBrowser = true;
      toast(`${UNSUPPORTED_BROWSER} 이 브라우저에서는 보기·자막·캐릭터 편집과 프로젝트 저장만 돼요.`, 12000);
    }
    return info;
  } catch (error) {
    await alertDialog({ message: `'${file.name}'을(를) 열지 못했어요.`, detail: error.message });
    return null;
  }
};

// ── 파일 열기 ─────────────────────────────────────────────────────────

const broadcastRecent = () => {
  for (const tab of tabs) if (isBlank(tab)) tab.bridge?.recentChanged();
};

const remember = (handle) => {
  if (!handle) return;
  rememberRecent(handle)
    .then(broadcastRecent)
    .catch(() => {});
};

/** 최근 파일을 다시 연다 (읽기를 다시 허락받아야 할 수 있다) */
const resolveRecent = async (id) => {
  const entry = await getRecent(id).catch(() => null);
  if (!entry) {
    broadcastRecent();
    return null;
  }
  try {
    const options = { mode: "read" };
    if ((await entry.handle.queryPermission(options)) !== "granted" && (await entry.handle.requestPermission(options)) !== "granted") {
      await alertDialog({ message: `'${entry.name}'을(를) 열지 못했어요.`, detail: "파일을 읽을 수 있게 허락해 주세요." });
      return null;
    }
    return { file: await entry.handle.getFile(), handle: entry.handle };
  } catch (error) {
    if (error?.name === "NotFoundError") {
      await removeRecent(id);
      broadcastRecent();
    }
    await alertDialog({ message: `'${entry.name}'을(를) 열지 못했어요.`, detail: error?.name === "NotFoundError" ? "파일이 없어요. 옮겼거나 지웠을 수 있어요." : error.message });
    return null;
  }
};

/** 이 프로젝트 파일(핸들)이나 이 영상(프로젝트로 저장하지 않은 탭)을 이미 연 탭 */
const findOpen = async ({ handle = null, mediaPath = null }) => {
  for (const tab of tabs) {
    if (handle && tab.handle && (await tab.handle.isSameEntry(handle).catch(() => false))) return tab;
    if (mediaPath && !tab.handle && tab.hasDoc && tab.mediaPaths.includes(mediaPath)) return tab;
  }
  return null;
};

/** 연다: 손대지 않은 시작 화면 탭이면 그 탭에, 아니면 새 탭으로 (main.cjs openDoc) */
const openDoc = (spec, source) => {
  if (isBlank(source)) {
    Object.assign(source, { name: spec.name, handle: spec.handle || null, hasDoc: true, dirty: false, mediaPaths: mediaPathsOf(spec) });
    source.bridge.load(spec);
    activate(source.id);
    return source;
  }
  return createTab(spec);
};

/**
 * 프로젝트의 원본 영상을 고르게 한다. 웹판은 브라우저가 연 파일만 읽을 수 있으므로, 이 창에서 아직 열지 않은 영상은
 * 내 컴퓨터에서 다시 골라야 한다 (PC 설치형에서 만든 프로젝트도 같다). 이름이 같은 파일을 짝짓고, 하나만 빠졌으면 고른 파일 하나를 그 영상으로 본다.
 * @returns {Promise<{ project, missing: string[] } | null>} 취소하면 null
 */
const relinkMedia = async (project, projectName) => {
  const pending = [];
  const list = [];
  for (const item of project.media) {
    const id = idOfPath(item.path);
    const entry = id ? media.byId(id) : null;
    if (entry?.source) list.push({ ...item, path: entry.info.path });
    else {
      pending.push(item);
      list.push(item);
    }
  }
  if (!pending.length) return { project: { ...project, media: list }, missing: [] };
  const answer = await askDialog({
    message: `'${projectName}'의 원본 영상을 골라 주세요.`,
    detail: `원본 영상: ${pending.map((item) => item.name).join(", ")}\n\n웹판은 영상을 이 브라우저 안에서만 다뤄요(서버로 보내지 않아요). 그래서 원본 영상 파일을 한 번 골라 주셔야 해요. 같은 영상(같은 이름)을 골라 주세요.`,
    buttons: [
      { id: "pick", label: "영상 고르기", primary: true },
      { id: "skip", label: "고르지 않고 열기" },
      { id: "cancel", label: "취소" },
    ],
    cancelId: "cancel",
  });
  if (answer === "cancel") return null;
  if (answer === "pick") {
    const picked = (await pickFiles({ kind: "video", id: "wecut-relink" })) || [];
    const files = picked.map((entry) => entry.file);
    for (const item of [...pending]) {
      const lower = item.name.toLowerCase();
      let file = files.find((candidate) => candidate.name.toLowerCase() === lower);
      if (!file && pending.length === 1 && files.length === 1) file = files[0];
      if (!file) continue;
      const info = await openLocalVideo(file);
      if (!info) continue;
      if (item.duration && Math.abs(info.duration - item.duration) > 1) toast(`'${file.name}'의 길이가 프로젝트와 달라요. 다른 영상일 수 있어요.`, 7000);
      const at = list.findIndex((entry) => entry.id === item.id);
      list[at] = { ...item, path: info.path, size: info.size };
      pending.splice(pending.indexOf(item), 1);
    }
  }
  return { project: { ...project, media: list }, missing: pending.map((item) => item.name) };
};

const openProject = async ({ file, handle }, source) => {
  if (handle) {
    const opened = await findOpen({ handle });
    if (opened) return activate(opened.id) || opened;
  }
  let parsed;
  try {
    parsed = parseProject(await file.text());
  } catch (error) {
    await alertDialog({ message: `'${file.name}'을(를) 열지 못했어요.`, detail: error.message });
    return source;
  }
  let linked;
  try {
    linked = await relinkMedia(parsed.project, file.name);
  } catch (error) {
    await alertDialog({ message: `'${file.name}'을(를) 열지 못했어요.`, detail: error.message });
    return source;
  }
  if (!linked) return source;
  remember(handle);
  // 웹판은 원본 영상을 사용자가 다시 고르는 구조라 '달라진 원본 영상'·'없는 장표 그림' 알림은 해당하지 않고, 건너뛴 편집만 알린다
  return openDoc({ kind: "project", filePath: file.name, project: linked.project, transcripts: parsed.transcripts, missing: linked.missing, notes: [parsed.dropped ? droppedNote(parsed.dropped) : null].filter(Boolean), name: file.name, handle, revision: fileRevision(file) }, source);
};

const openVideo = async ({ file, handle }, source) => {
  const info = await openLocalVideo(file);
  if (!info) return source;
  remember(handle);
  const opened = await findOpen({ mediaPath: info.path });
  if (opened) {
    activate(opened.id);
    return opened;
  }
  return openDoc({ kind: "video", info, name: stripExt(info.name) }, source);
};

/**
 * 파일을 탭으로 연다 (desktop main.cjs openPaths)
 * @param {Array<{ file?: File, handle?: FileSystemFileHandle, recentId?: string }>} entries
 */
const openEntries = async (entries, source = activeTab()) => {
  let reusable = source;
  for (const entry of entries || []) {
    let { file, handle = null } = entry;
    if (entry.recentId) {
      const found = await resolveRecent(entry.recentId);
      if (!found) continue;
      ({ file, handle } = found);
    }
    if (!file) continue;
    if (isProjectName(file.name)) reusable = await openProject({ file, handle }, reusable);
    else if (isVideoFile(file)) reusable = await openVideo({ file, handle }, reusable);
    else await alertDialog({ message: `'${file.name}'을(를) 열지 못했어요.`, detail: "영상(mp4·mov·mkv·webm…)이나 wecut 프로젝트(.wnv)만 열 수 있어요." });
  }
};

const openDialog = async (source = activeTab()) => {
  const entries = await pickFiles({ kind: "open" });
  if (entries) await openEntries(entries, source);
};

/** 영상 이어 붙이기: 고른 영상들을 올리고 정보를 돌려준다 (main.cjs doc:pick-videos) */
const pickVideos = async () => {
  const entries = await pickFiles({ kind: "video", id: "wecut-add" });
  const infos = [];
  for (const { file } of entries || []) {
    if (!isVideoFile(file)) {
      await alertDialog({ message: `'${file.name}'을(를) 넣지 못했어요.`, detail: "영상 파일이 아니에요." });
      continue;
    }
    const info = await openLocalVideo(file);
    if (info) infos.push(info);
  }
  return infos;
};

// ── PC 설치형에서만 되는 기능 ──────────────────────────────────────────

const desktopOnly = async (feature, what = "설치한 뒤 메뉴 AI에서 Claude Desktop·Claude Code·ChatGPT Desktop·Codex에 연결하면, AI가 대본을 읽고 컷·무음 자르기·자막·캐릭터를 편집 화면에서 바로 해 줘요.") => {
  const answer = await askDialog({
    message: `${feature}은(는) PC 설치형 wecut에서만 제공합니다.`,
    detail: `Windows·Mac용 wecut을 위니버시티에서 내려받을 수 있어요. ${what}`,
    buttons: [
      { id: "download", label: "다운로드 페이지 열기", primary: true },
      { id: "close", label: "닫기" },
    ],
    cancelId: "close",
  });
  if (answer === "download") window.open(DOWNLOAD_URL, "_blank", "noopener");
};

const MENU_ACTIONS = {
  connectClaude: () => desktopOnly("Claude Desktop 연결"),
  connectChatGPT: () => desktopOnly("ChatGPT Desktop 연결"),
  connectClaudeCode: () => desktopOnly("Claude Code 연결"),
  openClaudeCode: () => desktopOnly("Claude Code 열기"),
  connectCodex: () => desktopOnly("Codex 연결"),
  openCodex: () => desktopOnly("Codex 열기"),
  chooseAiFolders: () => desktopOnly("AI 연결"),
  openCharacterFolder: () => desktopOnly("내 그림을 캐릭터로 넣기", "설치판은 캐릭터 폴더에 PNG 그림을 넣으면 캐릭터 목록에 나와요."),
};

// ── 편집 화면이 부탁하는 것 (desktop/preload.cjs → main.cjs ipcMain) ──

window.wenoteHost = {
  media,
  /** 편집 화면이 준비됐다. 열 문서(spec)를 돌려준다 */
  attach: (win, bridge) => {
    const tab = tabOf(win);
    if (!tab) return {};
    tab.bridge = bridge;
    tab.attached = true;
    const spec = tab.spec || {};
    tab.spec = null;
    return spec;
  },
  ready: (win, { hasDoc, mediaPaths }) => {
    const tab = tabOf(win);
    if (!tab) return;
    tab.hasDoc = !!hasDoc || tab.hasDoc;
    if (Array.isArray(mediaPaths)) tab.mediaPaths = mediaPaths;
  },
  setDirty: (win, dirty) => {
    const tab = tabOf(win);
    if (!tab || tab.dirty === dirty) return;
    tab.dirty = dirty;
    sendTabs();
  },
  setMediaPaths: (win, paths) => {
    const tab = tabOf(win);
    if (tab && Array.isArray(paths)) tab.mediaPaths = paths;
  },
  saved: (win, { name, handle }) => {
    const tab = tabOf(win);
    if (!tab) return;
    Object.assign(tab, { name, handle: handle || null, hasDoc: true });
    sendTabs();
    remember(handle);
  },
  openEntries: (win, entries) => openEntries(entries, tabOf(win)),
  openDialog: (win) => openDialog(tabOf(win)),
  pickVideos: () => pickVideos(),
  /** 닫기 요청("저장")에 답한다: 저장했으면 닫는다 */
  answerClose: (win, confirmed) => {
    const tab = tabOf(win);
    if (!tab) return;
    if (confirmed) {
      tab.dirty = false;
      destroyTab(tab);
    } else focusActive();
  },
  action: (_win, name) => actions[name]?.(),
  menu: (_win, action) => MENU_ACTIONS[action]?.(),
  toast,
};

// ── 메뉴 ──────────────────────────────────────────────────────────────

const send = (command) => () => {
  activeTab()?.bridge?.command(command);
};

/** 음성 인식 모델 (브라우저 안 Whisper. WebGPU가 있으면 정확한 것도) */
let sttModels = [
  { id: "large-v3-turbo", label: "정확하게 (WebGPU)", ready: false },
  { id: "small", label: "빠르게", ready: false },
];
sttStatus()
  .then((status) => {
    sttModels = Object.entries(status.models || {}).map(([id, model]) => ({ id, ...model }));
  })
  .catch(() => {});

const setSttModel = (id) => {
  setSetting("sttModel", id);
  for (const tab of tabs) tab.bridge?.settings({ sttModel: id });
};

const showAbout = () =>
  alertDialog({
    message: `wecut ${VERSION} (웹)`,
    detail:
      "브라우저에서 쓰는 영상 편집기\n컷·무음·음량·자막·캐릭터\n\n" +
      "영상·소리·대본은 이 브라우저 안에서만 다뤄요. 영상을 서버에 올리지 않아요 (읽기·분석·음성 인식·내보내기 모두 이 컴퓨터에서).\n" +
      "음성 인식 모델은 처음 한 번 Hugging Face에서 내려받아 이 브라우저에 둬요.\n" +
      "AI 연결(Claude·ChatGPT), MKV·HEVC 등 브라우저가 풀지 못하는 형식은 PC 설치형에서 쓸 수 있어요.\n\n" +
      "영상 읽기: mp4box.js (BSD-3) · 묶기: mp4-muxer (MIT)\n음성 인식: transformers.js (Apache-2.0), ONNX Runtime Web (MIT), OpenAI Whisper 모델 (MIT)\n캐릭터: 위니브 프렌즈 © WENIV\n\n© WENIV",
  });

const actions = {
  newTab: () => createTab(),
  closeTab: () => requestClose(activeTab()),
  open: () => openDialog(),
};

const recentSubmenu = async () => {
  const list = await recentFiles();
  return list.length
    ? [
        ...list.map((entry) => ({ label: entry.name, onClick: () => openEntries([{ recentId: entry.id }]) })),
        { separator: true },
        {
          label: "목록 지우기",
          onClick: async () => {
            await clearRecent();
            broadcastRecent();
          },
        },
      ]
    : [{ label: "최근 파일 없음", disabled: true }];
};
// 최근 파일 하위 메뉴는 메뉴를 열기 전에 미리 읽어 둔다
let recentItems = [{ label: "최근 파일 없음", disabled: true }];
const refreshRecentMenu = () =>
  recentSubmenu()
    .then((items) => {
      recentItems = items;
    })
    .catch(() => {});

const template = () => [
  {
    label: "파일",
    items: () => [
      { label: "새 탭", hint: TAB_KEYS.newTab, onClick: actions.newTab },
      { label: "새 창", onClick: () => window.open(window.location.href, "_blank") },
      { label: "영상·프로젝트 열기…", hint: `${MOD}+O`, onClick: actions.open },
      ...(canPickHandles() ? [{ label: "최근 파일", submenu: recentItems }] : []),
      { separator: true },
      { label: "프로젝트 저장", hint: `${MOD}+S`, onClick: send("save") },
      { label: "다른 이름으로 저장…", hint: `${MOD}+Shift+S`, onClick: send("saveAs") },
      { separator: true },
      { label: "영상 이어 붙이기…", onClick: send("addVideo") },
      { separator: true },
      { label: "영상 내보내기 (MP4)…", hint: `${MOD}+E`, onClick: send("export") },
      { label: "자막 파일로 내보내기 (SRT)…", onClick: send("subtitles:exportSrt") },
      { label: "자막 파일 가져오기 (SRT)…", onClick: send("subtitles:importSrt") },
      { label: "지금 장면을 그림으로 저장…", onClick: send("frame:save") },
      { separator: true },
      { label: "탭 닫기", hint: TAB_KEYS.closeTab, onClick: actions.closeTab },
    ],
  },
  {
    label: "편집",
    items: () => [
      { label: "실행 취소", hint: `${MOD}+Z`, onClick: send("edit:undo") },
      { label: "다시 실행", hint: isMac ? `Shift+${MOD}+Z` : `${MOD}+Y`, onClick: send("edit:redo") },
      { separator: true },
      { label: "잘라내기", hint: `${MOD}+X`, onClick: send("edit:cut") },
      { label: "복사", hint: `${MOD}+C`, onClick: send("edit:copy") },
      { label: "붙여넣기 (재생 위치에)", hint: `${MOD}+V`, onClick: send("edit:paste") },
      { label: "복제 (바로 뒤에)", hint: `${MOD}+D`, onClick: send("edit:duplicate") },
      { separator: true },
      { label: "재생 위치에서 나누기", hint: "1", onClick: send("edit:split") },
      { label: "고른 블록 지우고 이어 붙이기", hint: "2", onClick: send("edit:rippleDelete") },
      { label: "고른 구간 잘라 내기", hint: "Delete", onClick: send("edit:delete") },
      { label: "구간 시작을 재생 위치로", hint: "I", onClick: send("mark:in") },
      { label: "구간 끝을 재생 위치로", hint: "O", onClick: send("mark:out") },
      { label: "고른 클립 앞으로 옮기기", hint: `${MOD}+Shift+←`, onClick: send("clip:earlier") },
      { label: "고른 클립 뒤로 옮기기", hint: `${MOD}+Shift+→`, onClick: send("clip:later") },
      { label: "화면을 오른쪽으로 90° 돌리기", onClick: send("clip:turnRight") },
      { label: "화면을 왼쪽으로 90° 돌리기", onClick: send("clip:turnLeft") },
      { separator: true },
      { label: "무음·멈춘 화면 자르기…", onClick: send("edit:silence") },
      { label: "고른 것 풀기", hint: "Esc", onClick: send("edit:deselect") },
    ],
  },
  {
    label: "자막",
    items: () => [
      { label: "대본 만들기 (음성 인식)", onClick: send("subtitles:transcribe") },
      { label: "대본으로 자막 만들기", onClick: send("subtitles:make") },
      { label: "재생 위치에 자막 넣기", hint: "T", onClick: send("subtitles:add") },
      { label: "고른 자막 나누기 (재생 위치에서)", onClick: send("subtitles:split") },
      { label: "고른 자막을 다음 자막과 합치기", onClick: send("subtitles:merge") },
      { label: "자막 찾아 바꾸기…", onClick: send("subtitles:find") },
      { separator: true },
      { label: "자막 모양…", onClick: send("subtitles:style") },
      { label: "자막 모두 지우기", onClick: send("subtitles:clear") },
      { separator: true },
      {
        label: "음성 인식 모델",
        submenu: sttModels.map((model) => ({
          label: model.label,
          checked: getSetting("sttModel") === model.id,
          onClick: () => setSttModel(model.id),
        })),
      },
    ],
  },
  {
    label: "넣기",
    items: () => [
      { label: "캐릭터…", onClick: send("panel:characters") },
      { label: "글자 상자", onClick: send("overlay:text") },
      { separator: true },
      { label: "내 그림을 캐릭터로 넣기", hint: "PC 설치형", onClick: MENU_ACTIONS.openCharacterFolder },
    ],
  },
  {
    label: "재생",
    items: () => [
      { label: "재생 / 멈춤", hint: "Space", onClick: send("player:toggle") },
      { label: "재생·빨리 보기 (1.5배·2배, 미리 보기만)", hint: "L", onClick: send("player:faster") },
      { label: "배속 빠르게 (4배까지, 미리 보기만)", hint: "Shift+>", onClick: send("player:rateUp") },
      { label: "배속 느리게 (0.5배까지, 미리 보기만)", hint: "Shift+<", onClick: send("player:rateDown") },
      { label: "멈추고 1배로", hint: "K", onClick: send("player:stop") },
      { label: "1초 뒤로", hint: "J", onClick: send("player:rewind") },
      { separator: true },
      { label: "처음으로", hint: "Home", onClick: send("player:start") },
      { label: "끝으로", hint: "End", onClick: send("player:end") },
      { label: "이전 편집점", hint: "↑", onClick: send("player:prevEdit") },
      { label: "다음 편집점", hint: "↓", onClick: send("player:nextEdit") },
      { separator: true },
      { label: "한 장 앞으로", hint: "→", onClick: send("player:nextFrame") },
      { label: "한 장 뒤로", hint: "←", onClick: send("player:prevFrame") },
      { label: "1초 앞으로", hint: "Shift+→", onClick: send("player:forward") },
      { label: "1초 뒤로", hint: "Shift+←", onClick: send("player:back") },
    ],
  },
  {
    label: "보기",
    items: () => [
      { label: "타임라인 확대", hint: `${MOD}+=`, onClick: send("timeline:zoomIn") },
      { label: "타임라인 축소", hint: `${MOD}+-`, onClick: send("timeline:zoomOut") },
      { label: "타임라인 전체 보기", hint: `${MOD}+0`, onClick: send("timeline:fit") },
      { separator: true },
      { label: "다음 탭", disabled: tabs.length < 2, onClick: () => nextTab(1) },
      { label: "이전 탭", disabled: tabs.length < 2, onClick: () => nextTab(-1) },
      { separator: true },
      {
        label: "전체 화면",
        checked: !!document.fullscreenElement,
        hint: "F11",
        onClick: () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {}),
      },
    ],
  },
  {
    // AI 연결(MCP)은 PC 설치형에만 있다. 메뉴는 데스크톱과 같게 두고 누르면 내려받는 곳을 알린다
    label: "AI",
    items: () => [
      { label: "Claude Desktop에 연결…", hint: "PC 설치형", onClick: MENU_ACTIONS.connectClaude },
      { label: "Claude Code에 연결…", hint: "PC 설치형", onClick: MENU_ACTIONS.connectClaudeCode },
      { label: "Claude Code 열기", hint: "PC 설치형", onClick: MENU_ACTIONS.openClaudeCode },
      { label: "ChatGPT Desktop에 연결…", hint: "PC 설치형", onClick: MENU_ACTIONS.connectChatGPT },
      { label: "Codex에 연결…", hint: "PC 설치형", onClick: MENU_ACTIONS.connectCodex },
      { label: "Codex 열기", hint: "PC 설치형", onClick: MENU_ACTIONS.openCodex },
      { label: "AI가 볼 영상 폴더…", hint: "PC 설치형", onClick: MENU_ACTIONS.chooseAiFolders },
    ],
  },
  {
    label: "도움말",
    items: () => [
      { label: "단축키", hint: `${MOD}+/`, onClick: send("help:shortcuts") },
      { label: "사용 라이선스", onClick: () => window.open("LICENSE.txt", "_blank", "noopener") },
      { label: "제3자 라이선스 고지", onClick: () => window.open("THIRD-PARTY-NOTICES.txt", "_blank", "noopener") },
      { separator: true },
      { label: "wecut 정보", onClick: showAbout },
    ],
  },
  // wenote 가족 5개의 PC 설치형 내려받는 곳 (family.js)
  { label: "다운로드", items: () => downloadItems("wecut") },
];

const menu = createMenuBar(document.querySelector(".menubar-menus"), template, { onClose: focusActive });
document.querySelector(".menubar-menus").addEventListener("mousedown", refreshRecentMenu, true);
refreshRecentMenu();

// ── 틀에서 받는 글쇠 (메뉴 줄·탭 줄에 초점이 있을 때) ────────────────
document.addEventListener("keydown", (event) => {
  if (event.defaultPrevented || event.isComposing || menu.isOpen()) return;
  const shortcut = shortcutOf(event);
  if (!shortcut) return;
  event.preventDefault();
  if (shortcut.command) send(shortcut.command)();
  else actions[shortcut.action]?.();
});

// ── 탭 줄·메뉴 줄에 끌어다 놓은 파일 ──────────────────────────────────
const hasFiles = (event) => [...(event.dataTransfer?.types || [])].includes("Files");
document.addEventListener("dragover", (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = "copy";
});
document.addEventListener("drop", (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  const items = [...event.dataTransfer.items].filter((item) => item.kind === "file");
  const pending = items.map((item) => ({
    file: item.getAsFile(),
    handle: typeof item.getAsFileSystemHandle === "function" ? item.getAsFileSystemHandle().then((value) => (value?.kind === "file" ? value : null), () => null) : null,
  }));
  Promise.all(pending.map(async (entry) => ({ file: entry.file, handle: await entry.handle }))).then((entries) => openEntries(entries.filter((entry) => entry.file)));
});

// 저장하지 않은 탭이 있으면 창을 닫거나 새로 고칠 때 묻는다 (브라우저가 정한 문구로 묻는다)
window.addEventListener("beforeunload", (event) => {
  if (!tabs.some((tab) => tab.dirty)) return;
  event.preventDefault();
  event.returnValue = "";
});

createTab();

// 탭 줄은 데스크톱과 같은 코드다. window.wvTabs를 둔 뒤에 읽는다 (import는 이 파일보다 먼저 돌기 때문)
import("../../../desktop/renderer/tabs/tabs.js");
