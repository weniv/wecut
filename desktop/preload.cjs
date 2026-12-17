// 편집 화면(renderer)에 열어 주는 통로. 화면은 Node·파일 시스템에 직접 닿지 않고 window.wnv만 쓴다.
const { contextBridge, ipcRenderer, webUtils } = require("electron");

const EVENTS = ["doc:load", "menu:command", "app:close-request", "app:recent", "app:notice", "ai:request", "ai:activity", "ai:settings", "stt:progress", "export:progress", "proxy:progress", "characters:changed"];

contextBridge.exposeInMainWorld("wnv", {
  platform: process.platform,
  /** 이 탭이 열 것: { tabId, loadId, filePath, name, doc: { kind: "video", info } | { kind: "project", project, transcripts, missing }, ... } */
  getInitialDocument: () => ipcRenderer.invoke("doc:initial"),
  /** 프로젝트를 다 읽었다 (AI가 기다릴 수 있다) */
  ready: (hasDoc, loadId, mediaPaths) => ipcRenderer.send("doc:ready", { hasDoc: !!hasDoc, loadId, mediaPaths }),
  setDirty: (dirty) => ipcRenderer.send("doc:dirty", !!dirty),
  setMediaPaths: (paths) => ipcRenderer.send("doc:media-paths", paths),
  openPaths: (paths) => ipcRenderer.invoke("doc:open-paths", paths),
  openDialog: () => ipcRenderer.invoke("doc:open-dialog"),
  pickVideos: () => ipcRenderer.invoke("doc:pick-videos"),
  /** 저장: { text, saveAs, target, suggestedName } → null(취소) | { error } | { filePath, name } */
  save: (request) => ipcRenderer.invoke("doc:save", request),
  /** 복구 파일: 저장하지 않은 편집을 틈틈이 적어 둔다 (앱이 멈춰도 되살리게) */
  recovery: {
    write: (request) => ipcRenderer.invoke("recovery:write", request),
    open: (id) => ipcRenderer.invoke("recovery:open", id),
    discard: (id) => ipcRenderer.invoke("recovery:discard", id),
  },
  media: {
    probe: (filePath) => ipcRenderer.invoke("media:probe", filePath),
    levels: (info) => ipcRenderer.invoke("media:levels", info),
    motion: (info) => ipcRenderer.invoke("media:motion", info),
    thumbs: (info) => ipcRenderer.invoke("media:thumbs", info),
    frame: (request) => ipcRenderer.invoke("media:frame", request),
    proxy: (info) => ipcRenderer.invoke("media:proxy", info),
  },
  stt: {
    status: () => ipcRenderer.invoke("stt:status"),
    transcribe: (request) => ipcRenderer.invoke("stt:transcribe", request),
    cancel: (filePath) => ipcRenderer.send("stt:cancel", filePath),
  },
  exporter: {
    pick: (request) => ipcRenderer.invoke("export:pick", request),
    start: (request) => ipcRenderer.invoke("export:start", request),
    cancel: () => ipcRenderer.send("export:cancel"),
  },
  characters: () => ipcRenderer.invoke("characters:list"),
  srt: {
    save: (request) => ipcRenderer.invoke("srt:save", request),
    open: () => ipcRenderer.invoke("srt:open"),
  },
  /** 그림 저장: { bytes: Uint8Array(PNG), suggestedName } → 저장한 경로 | null(취소) */
  image: { save: (request) => ipcRenderer.invoke("image:save", request) },
  setSetting: (key, value) => ipcRenderer.send("settings:set", key, value),
  /** 메뉴 동작 부르기 (AI 연결 등) */
  menu: (action) => ipcRenderer.send("app:menu", action),
  /** AI 부탁에 답한다 */
  answerAi: (id, payload) => ipcRenderer.send("ai:response", { id, ...payload }),
  openLink: (url) => ipcRenderer.send("shell:open-link", url),
  showInFolder: (filePath) => ipcRenderer.send("shell:show-in-folder", filePath),
  answerClose: (confirmed) => ipcRenderer.send("window:close", !!confirmed),
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) || "";
    } catch {
      return "";
    }
  },
  on: (channel, listener) => {
    if (!EVENTS.includes(channel)) throw new Error(`알 수 없는 이벤트: ${channel}`);
    const wrapped = (_event, payload) => listener(payload);
    ipcRenderer.on(channel, wrapped);
    return () => ipcRenderer.removeListener(channel, wrapped);
  },
});
