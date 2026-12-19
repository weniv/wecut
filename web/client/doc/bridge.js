// 웹 버전의 window.wnv. 편집 화면(desktop/renderer)은 데스크톱과 같은 코드를 쓰고, 이 통로만 바꾼다.
//
// 데스크톱(desktop/preload.cjs → main.cjs)이 하던 일을 이렇게 나눈다:
//   - 탭·창 제목·닫을 때 묻기·파일 열기·영상 올리기 → 탭 틀(web/client/host, 이 화면을 iframe으로 띄운 맨 위 창)
//   - 프로젝트(.wnv)·자막(SRT) 저장, 내보낸 영상 받기 → 이 화면 (브라우저 파일 접근 API, 없으면 내려받기)
//   - 소리 크기·타임라인 그림·화면 움직임·음성 인식·내보내기 → 이 브라우저 안 (web/client/local, 탭 틀의 영상 목록이 한다).
//     영상·소리·대본은 어떤 서버로도 보내지 않는다 (web/server는 정적 파일만 내준다)
//   - AI 연결(MCP), 브라우저가 풀지 못하는 형식(HEVC·MKV 등) → PC 설치형에만 있다
import { BUILTIN_CHARACTERS } from "../../../desktop/characters/catalog.js";
import { getSetting, recentFiles, rememberRecent, setSetting } from "../shared/store.js";
import { canSaveHandles, describeWriteError, download, ensureWritable, pickFiles, pickSaveHandle, stripExt, writeHandle } from "../shared/files.js";
import { idOfPath } from "../shared/media.js";
import { sttStatus } from "../local/stt.js";
import { isMac, shortcutOf, TAB_KEYS } from "../shared/keys.js";

const host = (() => {
  try {
    return window.parent !== window ? window.parent.wenoteHost || null : null;
  } catch {
    return null;
  }
})();
if (!host) {
  // 편집 화면만 따로 열었으면 탭 틀로 간다
  window.location.replace("./");
  throw new Error("wecut: 탭 틀에서 열어야 해요.");
}
const media = host.media;

const EVENTS = ["doc:load", "menu:command", "app:close-request", "app:recent", "app:notice", "ai:request", "ai:activity", "ai:settings", "stt:progress", "export:progress", "proxy:progress", "characters:changed"];
const listeners = new Map(EVENTS.map((channel) => [channel, new Set()]));
const emit = (channel, payload) => {
  for (const listener of listeners.get(channel)) {
    try {
      listener(payload);
    } catch (error) {
      console.error(error);
    }
  }
};

// ── 이 탭의 프로젝트 ──────────────────────────────────────────────────
const doc = {
  /** 저장할 프로젝트 파일 (파일 접근 API로 열었거나 저장한 파일). 없으면 저장할 때 고른다 */
  handle: null,
  revision: null,
  name: null,
  loadId: 0,
  /** 마지막으로 저장한 것 (처음 저장 뒤 화면이 상대 경로를 고쳐 한 번 더 저장하는 것을 건너뛴다) */
  last: null,
};

const describeTime = (time) => {
  const date = new Date(time);
  const now = new Date();
  const hm = date.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
  if (date.toDateString() === now.toDateString()) return `오늘 ${hm}에 열었어요`;
  return `${date.toLocaleDateString("ko-KR", { month: "long", day: "numeric" })} ${hm}에 열었어요`;
};

/** 시작 화면의 최근 파일 (StartScreen은 { path, name, folder }도 받는다) */
const recentList = async () => (await recentFiles()).map((entry) => ({ path: `recent:${entry.id}`, name: entry.name, folder: describeTime(entry.opened) }));

/** 탭 틀이 준 문서(spec)로 화면에 보낼 내용을 만든다 (desktop main.cjs payloadOf) */
const payloadOf = async (spec = {}) => {
  doc.loadId += 1;
  doc.handle = spec.handle || null;
  doc.revision = spec.revision || null;
  doc.name = spec.kind === "project" ? spec.name : null;
  doc.last = null;
  const kind = spec.kind === "video" || spec.kind === "project" ? spec.kind : null;
  return {
    tabId: 0,
    loadId: doc.loadId,
    filePath: kind === "project" ? spec.filePath : null,
    name: spec.name || "새 탭",
    doc: kind === "video" ? { kind, info: spec.info } : kind === "project" ? { kind, filePath: spec.filePath, project: spec.project, transcripts: spec.transcripts, missing: spec.missing || [], notes: spec.notes || [] } : null,
    reveal: false,
    recentFiles: kind ? [] : await recentList(),
    aiFolders: [],
    aiConnected: false,
    sttModel: getSetting("sttModel"),
    exportQuality: getSetting("exportQuality"),
    platform: isMac ? "darwin" : "win32",
  };
};

// ── 끌어다 놓은 파일 ────────────────────────────────────────────────
// 화면은 끌어놓은 파일을 pathForFile로 "경로"로 바꿔 openPaths에 넘긴다. 웹에는 경로가 없어
// 파일을 표에 적어 두고 그 표의 이름을 돌려준다. 끌어놓을 때 파일 접근 핸들도 받아 두면 그 파일에 다시 저장할 수 있다.
const fileTokens = new Map();
let tokenCounter = 0;
let droppedHandles = new Map();
const fileKey = (file) => `${file.name}\u0000${file.size}\u0000${file.lastModified}`;

window.addEventListener(
  "drop",
  (event) => {
    droppedHandles = new Map();
    for (const item of event.dataTransfer?.items || []) {
      if (item.kind !== "file" || typeof item.getAsFileSystemHandle !== "function") continue;
      const file = item.getAsFile();
      if (!file) continue;
      const handle = item.getAsFileSystemHandle().then((value) => (value?.kind === "file" ? value : null), () => null);
      droppedHandles.set(fileKey(file), handle);
    }
  },
  true
);

const tokenFor = (file) => {
  tokenCounter += 1;
  fileTokens.set(String(tokenCounter), { file, handle: droppedHandles.get(fileKey(file)) || null });
  return `webfile:${tokenCounter}/${file.name}`;
};

/** 경로(표 이름)들을 { file, handle } 또는 { recentId }로 */
const resolvePaths = async (paths) => {
  const out = [];
  for (const item of paths || []) {
    if (typeof item !== "string") continue;
    if (item.startsWith("recent:")) {
      out.push({ recentId: item.slice("recent:".length) });
      continue;
    }
    const match = /^webfile:(\d+)\//.exec(item);
    const entry = match && fileTokens.get(match[1]);
    if (!entry) continue;
    fileTokens.delete(match[1]);
    out.push({ file: entry.file, handle: entry.handle ? await entry.handle : null });
  }
  return out;
};

// ── 프로젝트 저장 ───────────────────────────────────────────────────

/**
 * 원본 영상 상대 경로를 영상 이름으로 적는다. 웹에서는 폴더를 알 수 없으니 "프로젝트 파일 옆에 영상이 있다"고 본다.
 * 이렇게 저장한 프로젝트를 PC 설치형에서 열면 프로젝트 옆의 같은 이름 영상을 찾는다 (desktop main.cjs loadProjectDoc).
 */
const normalizeProject = (text) => {
  try {
    const data = JSON.parse(text);
    data.media = (data.media || []).map((item) => ({ ...item, relativePath: idOfPath(item.path) ? item.name : item.relativePath }));
    return `${JSON.stringify(data, null, 1)}\n`;
  } catch {
    return text;
  }
};

/**
 * 저장 (desktop main.cjs doc:save). 저장할 곳을 먼저 정한다(누른 직후여야 고르기 창·허락 창이 뜬다).
 * 파일 접근 API가 없는 브라우저는 내려받는다.
 */
const save = async ({ text, saveAs = false, target = null, suggestedName = "" }) => {
  const body = normalizeProject(String(text));
  // 처음 저장한 뒤 화면이 상대 경로를 고쳐 같은 곳에 다시 저장하려는 것: 내용이 같으면 건너뛴다 (내려받기를 두 번 하지 않게)
  if (target && doc.last && target === doc.last.filePath && body === doc.last.body) return { filePath: doc.last.filePath, name: doc.last.name };
  const baseName = stripExt(suggestedName || doc.name || "프로젝트") || "프로젝트";
  let handle = saveAs ? null : doc.handle;
  let viaDownload = false;
  try {
    if (handle) {
      if (!(await ensureWritable(handle))) return { error: "이 파일에 다시 저장하려면 쓰기를 허락해 주세요. 다른 이름으로 저장할 수도 있어요." };
    } else if (canSaveHandles()) {
      try {
        handle = await pickSaveHandle(`${baseName}.wnv`, "project");
        if (!handle) return null;
      } catch (error) {
        // 고르기 창을 띄우지 못했으면(누른 직후가 아닐 때 등) 내려받는다
        console.warn("[wecut] 저장 창을 띄우지 못해 내려받아요.", error);
        viaDownload = true;
      }
    } else viaDownload = true;
  } catch (error) {
    return { error: describeWriteError(error) };
  }
  const fileName = handle ? handle.name : `${baseName}.wnv`;
  try {
    if (handle) doc.revision = await writeHandle(handle, body, handle === doc.handle ? doc.revision : null);
    else download({ data: body, name: fileName, type: "application/json" });
  } catch (error) {
    return { error: describeWriteError(error) };
  }
  doc.handle = handle || null;
  if (!doc.handle) doc.revision = null;
  doc.name = fileName;
  const filePath = viaDownload || !handle ? `내려받기 폴더/${fileName}` : fileName;
  doc.last = { filePath, name: fileName, body };
  host.saved(window, { name: fileName, handle: doc.handle });
  if (handle) rememberRecent(handle).catch(() => {});
  return { filePath, name: fileName };
};

// ── 음성 인식 ───────────────────────────────────────────────────────

/** 영상 경로 → { controller } (그만두기) */
const sttJobs = new Map();

const transcribe = async ({ path, model }) => {
  const progress = (phase, percent = 0, extra = {}) => emit("stt:progress", { path, phase, percent, ...extra });
  const controller = new AbortController();
  const entry = { controller };
  sttJobs.set(path, entry);
  try {
    const transcript = await media.transcribe(path, {
      model,
      signal: controller.signal,
      onProgress: ({ phase, percent, ...extra }) => progress(phase, percent || 0, extra),
    });
    progress("done", 100);
    if (transcript.fellBack) host.toast("이 브라우저는 WebGPU가 없어 '빠르게' 모델로 인식했어요. 더 정확하게는 PC 설치형에서 돼요.", 7000);
    return { transcript };
  } catch (error) {
    const cancelled = error?.name === "AbortError" || error?.code === "CANCELLED";
    const message = cancelled ? "음성 인식을 취소했어요." : error.message;
    progress("error", 0, { message });
    return { error: message, code: cancelled ? "CANCELLED" : error.code || "STT" };
  } finally {
    if (sttJobs.get(path) === entry) sttJobs.delete(path);
  }
};

const cancelTranscribe = (path) => sttJobs.get(path)?.controller.abort();

// ── 내보내기 ────────────────────────────────────────────────────────

/** 저장할 곳: 화면에 보일 이름(output) → { handle, name } */
let exportTarget = null;
let exportRun = null;

const pickExport = async ({ suggestedName }) => {
  const name = `${stripExt(suggestedName) || "영상"}.mp4`;
  if (canSaveHandles()) {
    try {
      const handle = await pickSaveHandle(name, "mp4");
      if (!handle) return null;
      exportTarget = { output: handle.name, handle, name: handle.name };
      return exportTarget.output;
    } catch (error) {
      console.warn("[wecut] 저장 창을 띄우지 못해 내려받아요.", error);
    }
  }
  exportTarget = { output: `내려받기 폴더/${name}`, handle: null, name };
  return exportTarget.output;
};

/** 이 브라우저 안에서 만들어 저장한다 (desktop main.cjs export:start) */
const startExport = async (request) => {
  if (exportRun) return { error: "이 탭은 이미 내보내는 중이에요." };
  const target = exportTarget?.output === request.output ? exportTarget : { output: request.output, handle: null, name: String(request.output).split("/").pop() };
  const controller = new AbortController();
  const run = { controller };
  exportRun = run;
  const started = Date.now();
  const progress = (phase, ratio = 0) => emit("export:progress", { phase, ratio, elapsed: (Date.now() - started) / 1000 });
  try {
    const { project, quality, subtitleFrames, overlays } = request;
    progress("encode", 0);
    const result = await media.export(
      { project, quality, subtitleFrames, overlays },
      { signal: controller.signal, onProgress: (ratio) => progress(ratio < 0.05 && project.audio?.normalize ? "measure" : "encode", ratio) }
    );
    setSetting("exportQuality", quality);
    progress("save", 1);
    if (target.handle) await writeHandle(target.handle, result.blob);
    else download({ data: result.blob, name: target.name });
    const notes = [];
    if (!/^avc1/.test(result.videoCodec)) notes.push(`이 브라우저는 H.264를 만들지 못해 ${result.videoCodec.startsWith("vp09") ? "VP9" : "AV1"}로 담았어요`);
    if (result.audioCodec === "opus") notes.push("소리는 Opus로 담았어요 (이 브라우저는 AAC를 만들지 못해요)");
    if (notes.length) host.toast(`${notes.join(". ")}. 오래된 재생기에서 안 열리면 Chrome·Edge로 내보내거나 PC 설치형을 써 주세요.`, 9000);
    const encoder = `${result.videoCodec}/${result.audioCodec}${result.hardware === "prefer-hardware" ? " (그래픽 카드)" : ""}`;
    return { path: target.output, encoder, seconds: (Date.now() - started) / 1000 };
  } catch (error) {
    if (error?.name === "AbortError" || error?.code === "CANCELLED") return { error: "내보내기를 취소했어요.", code: "CANCELLED" };
    return { error: error?.name === "NotAllowedError" ? describeWriteError(error) : error.message, code: error.code || "EXPORT" };
  } finally {
    if (exportRun === run) exportRun = null;
  }
};

const cancelExport = () => exportRun?.controller.abort();

// ── 자막 파일 ───────────────────────────────────────────────────────

const saveSrt = async ({ text, suggestedName }) => {
  const name = `${stripExt(suggestedName) || "자막"}.srt`;
  // 메모장 등에서 한글이 깨지지 않게 BOM을 붙인다 (데스크톱과 같다)
  const body = `﻿${text}`;
  try {
    if (canSaveHandles()) {
      const handle = await pickSaveHandle(name, "srt");
      if (!handle) return null;
      await writeHandle(handle, body);
      return handle.name;
    }
  } catch (error) {
    if (error?.name !== "SecurityError") {
      host.toast(describeWriteError(error));
      return null;
    }
  }
  download({ data: body, name, type: "text/plain" });
  return `내려받기 폴더/${name}`;
};

// ── 장면 그림 ───────────────────────────────────────────────────────

const saveImage = async ({ bytes, suggestedName }) => {
  const name = `${String(suggestedName || "장면").replace(/[\\/:*?"<>|]/g, " ").trim() || "장면"}.png`;
  const blob = new Blob([bytes], { type: "image/png" });
  try {
    if (canSaveHandles()) {
      const handle = await pickSaveHandle(name, "png");
      if (!handle) return null;
      await writeHandle(handle, blob);
      return handle.name;
    }
  } catch (error) {
    if (error?.name !== "SecurityError") {
      host.toast(describeWriteError(error));
      return null;
    }
  }
  download({ data: blob, name, type: "image/png" });
  return `내려받기 폴더/${name}`;
};

const openSrt = async () => {
  const picked = await pickFiles({ kind: "srt", multiple: false });
  return picked?.[0] ? picked[0].file.text() : null;
};

// ── 글쇠 (메뉴 단축키) ──────────────────────────────────────────────
window.addEventListener(
  "keydown",
  (event) => {
    if (event.defaultPrevented || event.isComposing) return;
    const shortcut = shortcutOf(event);
    if (!shortcut) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (shortcut.command) emit("menu:command", shortcut.command);
    else host.action(window, shortcut.action);
  },
  true
);

// ── 편집 명령 (화면 밖에서) ──────────────────────────────────────────
// AI 연결(MCP)과 같은 편집 명령(desktop/video/commands.js)을 이 탭에 부르는 길. 웹판에는 AI 연결이 없어 이 창 안에서만 쓴다
// (브라우저 개발자 도구, 점검 스크립트 scripts/web-privacy.mjs). 바뀐 것은 실행 취소 한 단계로 남는다.
const runWaiting = new Map();
let runCounter = 0;
window.__wnvRun = (command, args = {}) =>
  new Promise((resolve) => {
    runCounter += 1;
    const id = `local-${runCounter}`;
    runWaiting.set(id, resolve);
    emit("ai:request", { id, method: "run", params: { command, args } });
  });

// ── 통로 ────────────────────────────────────────────────────────────
let initial = null;

window.wnv = {
  platform: isMac ? "darwin" : "win32",
  web: true,
  shortcuts: TAB_KEYS,
  /** 재생할 영상 주소 (lib/player.js mediaUrl) */
  mediaUrl: (path, version) => media.urlFor(path, version),
  getInitialDocument: () => {
    if (!initial) initial = payloadOf(host.attach(window, bridgeForHost));
    return initial;
  },
  ready: (hasDoc, _loadId, mediaPaths) => host.ready(window, { hasDoc: !!hasDoc, mediaPaths }),
  setDirty: (dirty) => host.setDirty(window, !!dirty),
  setMediaPaths: (paths) => host.setMediaPaths(window, paths),
  openPaths: async (paths) => host.openEntries(window, await resolvePaths(paths)),
  openDialog: () => host.openDialog(window),
  pickVideos: () => host.pickVideos(window),
  save,
  media: {
    probe: async (path) => {
      const entry = media.get(path);
      return entry ? { info: entry.info } : { error: "열지 않은 영상이에요. 메뉴의 '영상 이어 붙이기'로 넣어 주세요." };
    },
    levels: (info) => media.levels(info.path),
    motion: (info) => media.motion(info.path),
    thumbs: async (info) => {
      try {
        const result = await media.thumbs(info.path);
        return result ? { ...result, key: idOfPath(info.path) } : null;
      } catch {
        return null;
      }
    },
    frame: ({ path, time, width, turn }) => media.frame(path, time, width, turn),
    /** 브라우저가 재생하지 못하는 영상: 웹판은 사본을 만들지 않는다 (PC 설치형에서 돼요) */
    proxy: async (info) => {
      const playable = await media.playable(info.path).catch(() => ({ video: false }));
      return {
        error: playable.video
          ? "이 브라우저가 이 영상을 미리 보여 주지 못해요. 다른 브라우저(Chrome·Edge)나 PC 설치형에서 열어 주세요."
          : `이 브라우저는 '${info.name}'의 영상 형식(HEVC 등)을 풀지 못해요. PC 설치형 wecut에서는 열 수 있어요.`,
      };
    },
  },
  stt: {
    status: async () => ({ ...(await sttStatus()), model: getSetting("sttModel"), running: [...sttJobs.keys()] }),
    transcribe,
    cancel: cancelTranscribe,
  },
  exporter: { pick: pickExport, start: startExport, cancel: cancelExport },
  /** 위니브 프렌즈 (정적 서버가 desktop/characters를 /characters/로 내준다). 내 그림 넣기는 PC 설치형에만 */
  characters: async () => BUILTIN_CHARACTERS.map((item) => ({ ...item, url: new URL(`characters/${item.file}`, document.baseURI).href })),
  srt: { save: saveSrt, open: openSrt },
  image: { save: saveImage },
  setSetting: (key, value) => {
    if (key === "sttModel" || key === "exportQuality") setSetting(key, value);
  },
  menu: (action) => host.menu(window, action),
  // AI 연결은 PC 설치형에만 있다. 이 창 안에서 부른 편집 명령(__wnvRun)의 답만 받는다
  answerAi: (id, payload) => {
    const resolve = runWaiting.get(id);
    if (!resolve) return;
    runWaiting.delete(id);
    resolve(payload);
  },
  openLink: (url) => {
    try {
      const parsed = new URL(url);
      if (["http:", "https:", "mailto:"].includes(parsed.protocol)) window.open(parsed.href, "_blank", "noopener,noreferrer");
    } catch {
      // 잘못된 주소는 무시한다
    }
  },
  // 웹에서는 파일 위치를 열 수 없다
  showInFolder: () => {},
  answerClose: (confirmed) => host.answerClose(window, !!confirmed),
  pathForFile: (file) => (file ? tokenFor(file) : ""),
  on: (channel, listener) => {
    if (!listeners.has(channel)) throw new Error(`알 수 없는 이벤트: ${channel}`);
    listeners.get(channel).add(listener);
    return () => listeners.get(channel).delete(listener);
  },
};

/** 탭 틀이 이 화면에 알리는 것 (desktop main.cjs가 webContents.send로 보내던 것) */
const bridgeForHost = {
  load: async (spec) => emit("doc:load", await payloadOf(spec)),
  command: (command) => emit("menu:command", String(command)),
  closeRequest: () => emit("app:close-request", "save"),
  recentChanged: async () => emit("app:recent", await recentList()),
  settings: (settings) => emit("ai:settings", settings),
};
