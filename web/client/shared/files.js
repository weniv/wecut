// 브라우저에서 파일 고르기·읽기·저장·내려받기. 탭 틀(host)과 문서 화면(doc)이 함께 쓴다. (wepdf 웹판과 같은 방식)
//
// Chrome·Edge는 파일 접근 API(showOpenFilePicker)로 고른 파일을 그 자리에 다시 저장할 수 있다.
// 그 밖의 브라우저는 <input type=file>로 열고, 저장하면 내려받기 폴더에 내려받는다.
// 고르기 창은 탭 틀(맨 위 창)에서 띄운다. 사용자가 누른 것(활성화)은 문서 화면(iframe)에서 맨 위 창으로 올라가지만 거꾸로는 가지 않아서다.
import { PROJECT_EXTENSION, VIDEO_EXTENSIONS } from "../../../desktop/video/project.js";
import { assertFileUnchanged, fileRevision } from "./fileSafety.js";

const extOf = (name) => (/\.[^.]+$/.exec(name || "")?.[0] || "").slice(1).toLowerCase();
export const isProjectName = (name) => extOf(name) === PROJECT_EXTENSION;
export const isVideoName = (name) => VIDEO_EXTENSIONS.includes(extOf(name));
export const isVideoFile = (file) => isVideoName(file.name) || (/^video\//.test(file.type) && !isProjectName(file.name));
export const stripExt = (name) => String(name || "").replace(/\.[^.]+$/, "");

/** 맨 위 창 (탭 틀). 문서 화면을 따로 열었으면 그 창 */
export const topWindow = () => {
  try {
    return window.top.wenoteHost ? window.top : window;
  } catch {
    return window;
  }
};

export const canPickHandles = () => typeof topWindow().showOpenFilePicker === "function";
export const canSaveHandles = () => typeof topWindow().showSaveFilePicker === "function";

const dotted = (list) => list.map((ext) => `.${ext}`);
const VIDEO_ACCEPT = { "video/*": dotted(VIDEO_EXTENSIONS) };
const PROJECT_ACCEPT = { "application/json": [`.${PROJECT_EXTENSION}`] };
const SRT_ACCEPT = { "text/plain": [".srt"] };

const PICKER_TYPES = {
  open: [
    { description: "영상·프로젝트", accept: { ...VIDEO_ACCEPT, ...PROJECT_ACCEPT } },
    { description: "영상", accept: VIDEO_ACCEPT },
    { description: "wecut 프로젝트", accept: PROJECT_ACCEPT },
  ],
  video: [{ description: "영상", accept: VIDEO_ACCEPT }],
  srt: [{ description: "SRT 자막", accept: SRT_ACCEPT }],
};
const ACCEPT = {
  open: [...dotted(VIDEO_EXTENSIONS), `.${PROJECT_EXTENSION}`, "video/*"].join(","),
  video: [...dotted(VIDEO_EXTENSIONS), "video/*"].join(","),
  srt: ".srt",
};
const SAVE_TYPES = {
  project: [{ description: "wecut 프로젝트", accept: PROJECT_ACCEPT }],
  mp4: [{ description: "MP4 영상", accept: { "video/mp4": [".mp4"] } }],
  srt: [{ description: "SRT 자막", accept: SRT_ACCEPT }],
  png: [{ description: "PNG 그림", accept: { "image/png": [".png"] } }],
};

const isAbort = (error) => error?.name === "AbortError";

/**
 * 파일을 고른다. kind: "open"(영상·프로젝트) | "video" | "srt"
 * @returns {Promise<null | Array<{ file: File, handle: FileSystemFileHandle | null }>>} 취소하면 null
 */
export const pickFiles = async ({ kind = "open", multiple = true, id = `wecut-${kind}` } = {}) => {
  const win = topWindow();
  if (typeof win.showOpenFilePicker === "function") {
    try {
      const handles = await win.showOpenFilePicker({ id, multiple, types: PICKER_TYPES[kind], excludeAcceptAllOption: false });
      return Promise.all(handles.map(async (handle) => ({ file: await handle.getFile(), handle })));
    } catch (error) {
      if (isAbort(error)) return null;
      // 막혀 있으면(정책·iframe 등) 평범한 고르기 창으로
      console.warn("[wecut] 파일 접근 API를 쓰지 못해 기본 고르기 창을 띄워요.", error);
    }
  }
  return pickWithInput(win.document, { accept: ACCEPT[kind], multiple });
};

const pickWithInput = (doc, { accept, multiple }) =>
  new Promise((resolve) => {
    const input = doc.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.multiple = multiple;
    input.style.display = "none";
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      input.remove();
      resolve(value);
    };
    input.addEventListener("change", () => finish(input.files?.length ? [...input.files].map((file) => ({ file, handle: null })) : null));
    input.addEventListener("cancel", () => finish(null));
    doc.body.appendChild(input);
    input.click();
  });

/** 저장할 파일을 고른다 (파일 접근 API가 있을 때만). 취소하면 null */
export const pickSaveHandle = async (suggestedName, kind) => {
  const win = topWindow();
  try {
    return await win.showSaveFilePicker({ id: `wecut-save-${kind}`, suggestedName, types: SAVE_TYPES[kind] });
  } catch (error) {
    if (isAbort(error)) return null;
    throw error;
  }
};

/** 그 파일에 쓸 수 있게 허락을 받는다 (처음 한 번 묻는다). 사용자가 누른 직후에 불러야 한다 */
export const ensureWritable = async (handle) => {
  const options = { mode: "readwrite" };
  if ((await handle.queryPermission?.(options)) === "granted") return true;
  return (await handle.requestPermission?.(options)) === "granted";
};

/** 글·바이트를 파일에 쓴다 */
export const writeHandle = async (handle, data, expected = null) => {
  await assertFileUnchanged(handle, expected);
  const writable = await handle.createWritable();
  try {
    await writable.write(data);
    await writable.close();
    return fileRevision(await handle.getFile());
  } catch (error) {
    await writable.abort?.().catch(() => {});
    throw error;
  }
};

/** 파일 접근 API가 없으면 내려받기로 저장한다 (브라우저 안에서 만든 것: blob: 주소) */
export const download = ({ data = null, name, type = "application/octet-stream" }) => {
  const win = topWindow();
  // 문서 화면(iframe)을 닫아도 내려받기가 끊기지 않게 맨 위 창에서 연다
  const href = win.URL.createObjectURL(data instanceof Blob ? data : new win.Blob([data], { type }));
  const link = win.document.createElement("a");
  link.href = href;
  link.download = name;
  link.style.display = "none";
  win.document.body.appendChild(link);
  link.click();
  link.remove();
  win.setTimeout(() => win.URL.revokeObjectURL(href), 5 * 60 * 1000);
};

export const describeWriteError = (error) => {
  if (error?.name === "NotAllowedError") return "이 파일에 쓸 수 있게 허락하지 않았어요. 다른 이름으로 저장해 주세요.";
  if (error?.name === "NoModificationAllowedError" || error?.name === "InvalidStateError") {
    return "다른 프로그램이 이 파일을 쓰고 있거나 쓸 수 없는 곳이에요. 파일을 열어 둔 프로그램을 닫거나 다른 이름으로 저장해 주세요.";
  }
  if (error?.name === "QuotaExceededError") return "디스크에 남은 자리가 없어요.";
  return error?.message || String(error);
};
