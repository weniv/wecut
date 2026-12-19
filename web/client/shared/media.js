// 웹판의 영상 다루기. 영상·소리·대본은 이 브라우저 안에서만 다룬다 — 어떤 내용도 서버로 보내지 않는다.
//   - 미리보기 재생: 내 컴퓨터의 파일을 그대로 튼다 (blob: 주소)
//   - 정보 읽기·소리 크기·타임라인 그림·화면 움직임·장면: mp4box.js로 읽고 WebCodecs로 푼다 (../local)
//   - 음성 인식: 브라우저 안 Whisper (transformers.js, WebGPU 또는 wasm). 모델 파일만 공개 저장소에서 받는다 (내려받기만, 올리지 않음)
//   - 내보내기: WebCodecs로 부호화하고 mp4-muxer로 묶어 바로 저장한다
//
// 영상 경로는 web:<id>/<이름>이다. id는 파일의 앞·가운데·뒤 조각과 크기로 만든 지문(이 컴퓨터에서 계산)이라 같은 영상을 알아본다.
// 영상 목록(registry)은 탭 틀(맨 위 창)이 들고 탭 화면들이 함께 쓴다: 같은 영상을 여러 탭에서 열어도 한 번만 분석한다.
import { BUILTIN_CHARACTERS } from "../../../desktop/characters/catalog.js";
import { overlayBox } from "../../../desktop/video/overlays.js";
import { canReadInBrowser, MediaReadError, openMp4 } from "../local/mp4.js";
import { canDecodeAudio, canDecodeVideo } from "../local/decode.js";
import { grabFrame, makeThumbnails, measureDisplaySize, measureLevels, measureMotion } from "../local/analysis.js";
import { exportLocal } from "../local/exporter.js";
import { transcribeLocal } from "../local/stt.js";

const SAMPLE = 2 * 1024 * 1024;
export const WEB_PATH = /^web:([0-9a-f]{32})\//;
export const idOfPath = (path) => WEB_PATH.exec(String(path || ""))?.[1] || null;

export class LocalMediaError extends Error {
  constructor(message, { code = null } = {}) {
    super(message);
    this.code = code;
  }
}

/** 이 브라우저가 웹판의 영상 처리(풀기·만들기)를 할 수 있는가 */
export const browserSupport = () => ({
  decode: typeof VideoDecoder !== "undefined" && typeof AudioDecoder !== "undefined",
  encode: typeof VideoEncoder !== "undefined" && typeof AudioEncoder !== "undefined",
  webgpu: typeof navigator !== "undefined" && !!navigator.gpu,
});

export const UNSUPPORTED_BROWSER = "이 브라우저는 영상을 브라우저 안에서 풀고 만드는 기능(WebCodecs)이 없어요. 최신 Chrome·Edge·Firefox·Safari(26 이상)를 쓰거나 PC 설치형 wecut을 써 주세요.";

// ── 지문 ─────────────────────────────────────────────────────────────

/** crypto.subtle은 https에서만 되므로 없으면 직접 섞는다 (cyrb128) */
const mix128 = (bytes) => {
  let h1 = 1779033703;
  let h2 = 3144134277;
  let h3 = 1013904242;
  let h4 = 2773480762;
  for (let i = 0; i < bytes.length; i += 1) {
    const k = bytes[i];
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  return [h1 ^ h2 ^ h3 ^ h4, h2 ^ h1, h3 ^ h1, h4 ^ h1].map((value) => (value >>> 0).toString(16).padStart(8, "0")).join("");
};

/** 영상 파일의 지문 (32자). 큰 영상도 앞·가운데·뒤 2MB씩과 크기만 읽어 바로 만든다 (이 컴퓨터 안에서) */
export const fingerprint = async (file) => {
  const size = file.size;
  const parts = size <= SAMPLE * 3 ? [file] : [file.slice(0, SAMPLE), file.slice(Math.floor(size / 2) - SAMPLE / 2, Math.floor(size / 2) + SAMPLE / 2), file.slice(size - SAMPLE)];
  const head = new TextEncoder().encode(`wecut|${size}|`);
  const chunks = [head, ...(await Promise.all(parts.map(async (part) => new Uint8Array(await part.arrayBuffer()))))];
  const bytes = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  if (globalThis.crypto?.subtle) {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    return [...digest.subarray(0, 16)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  }
  return mix128(bytes);
};

const loadImage = (url) =>
  new Promise((resolve) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = url;
  });

// ── 영상 목록 (탭 틀이 든다) ──────────────────────────────────────────

/**
 * 연 영상들: 경로(web:<id>/<이름>) → { id, info, file, source, blobUrl, jobs }
 */
export const createMediaRegistry = () => {
  const entries = new Map();
  const opening = new Map();

  const byId = (id) => [...entries.values()].find((entry) => entry.id === id) || null;

  /** 내 컴퓨터의 파일을 연다 (정보 읽기). 같은 영상은 한 번만 */
  const open = async (file, { id = null } = {}) => {
    if (!canReadInBrowser(file.name)) throw new LocalMediaError(`'${file.name}'은(는) 웹판에서 열 수 없는 형식이에요. 웹판은 MP4·MOV·M4V를 열어요. MKV·WebM·AVI 등은 PC 설치형 wecut에서 돼요.`, { code: "FORMAT" });
    const key = id || (await fingerprint(file));
    const existing = byId(key);
    if (existing) {
      if (!existing.file) existing.file = file;
      return existing.info;
    }
    if (!opening.has(key)) {
      const job = (async () => {
        let source;
        try {
          source = await openMp4(file);
        } catch (error) {
          throw new LocalMediaError(error instanceof MediaReadError ? error.message : `영상을 읽지 못했어요: ${error.message}`, { code: error.code || "MEDIA" });
        }
        const probed = source.info();
        // 디코더가 알려 주는 실제 크기 (잘라 낸 줄·픽셀 비율 반영)
        const shown = browserSupport().decode ? await measureDisplaySize(source) : null;
        if (shown?.width && shown?.height) Object.assign(probed, shown);
        if (!probed.hasVideo) throw new LocalMediaError("영상이 들어 있는 파일만 열 수 있어요.", { code: "NOT_VIDEO" });
        if (!probed.duration) throw new LocalMediaError("영상 길이를 읽지 못했어요.", { code: "NO_DURATION" });
        const info = { ...probed, path: `web:${key}/${file.name}`, name: file.name, size: file.size, mtimeMs: file.lastModified || 0 };
        source.infoCache = info;
        const entry = { id: key, info, file, source, blobUrl: null, proxy: false, jobs: new Map() };
        entries.set(info.path, entry);
        return info;
      })().finally(() => opening.delete(key));
      opening.set(key, job);
    }
    return opening.get(key);
  };

  const need = (path) => {
    const entry = entries.get(path) || byId(idOfPath(path));
    if (!entry?.source) throw new LocalMediaError("원본 영상 파일을 다시 골라 주세요 (웹판은 연 파일만 다뤄요).", { code: "MISSING" });
    return entry;
  };

  /** 같은 일은 한 번만 (결과를 기억한다) */
  const once = (entry, name, work) => {
    if (!entry.jobs.has(name)) {
      const job = work();
      entry.jobs.set(name, job);
      job.catch(() => entry.jobs.delete(name));
    }
    return entry.jobs.get(name);
  };

  // 화면 움직임은 모든 장면을 풀어 무겁다: 한 번에 하나씩
  let motionQueue = Promise.resolve();

  return {
    open,
    get: (path) => entries.get(path) || null,
    byId,
    has: (id) => !!byId(id)?.source,
    /** 재생 주소: 내 컴퓨터 파일 (blob:) */
    urlFor: (path) => {
      const entry = entries.get(path) || byId(idOfPath(path));
      if (!entry?.file) return "about:blank";
      if (!entry.blobUrl) entry.blobUrl = URL.createObjectURL(entry.file);
      return entry.blobUrl;
    },
    support: browserSupport,
    async levels(path) {
      const entry = need(path);
      if (!browserSupport().decode) throw new LocalMediaError(UNSUPPORTED_BROWSER, { code: "UNSUPPORTED" });
      return once(entry, "levels", () => measureLevels(entry.source));
    },
    async thumbs(path) {
      const entry = need(path);
      if (!browserSupport().decode) return null;
      return once(entry, "thumbs", () => makeThumbnails(entry.source, entry.info));
    },
    async motion(path) {
      const entry = need(path);
      if (!browserSupport().decode) throw new LocalMediaError(UNSUPPORTED_BROWSER, { code: "UNSUPPORTED" });
      return once(entry, "motion", () => {
        const job = motionQueue.then(() => measureMotion(entry.source));
        motionQueue = job.catch(() => {});
        return job;
      });
    },
    async frame(path, time, width, turn = 0) {
      const entry = need(path);
      if (!browserSupport().decode) throw new LocalMediaError(UNSUPPORTED_BROWSER, { code: "UNSUPPORTED" });
      return grabFrame(entry.source, entry.info, time, width, turn);
    },
    /** 이 브라우저가 이 영상을 풀 수 있는가 (HEVC 등) */
    async playable(path) {
      const entry = need(path);
      return { video: await canDecodeVideo(entry.source.video), audio: entry.source.audio ? await canDecodeAudio(entry.source.audio) : true };
    },
    async transcribe(path, { model, onProgress, signal }) {
      const entry = need(path);
      if (!browserSupport().decode) throw new LocalMediaError(UNSUPPORTED_BROWSER, { code: "UNSUPPORTED" });
      const levels = await this.levels(path).catch(() => null);
      return transcribeLocal({ source: entry.source, info: entry.info, levels, model, onProgress, signal });
    },
    /**
     * 내보내기 (화면이 그린 자막 그림·캐릭터 자리를 받아 이 브라우저 안에서 만든다)
     * @returns {Promise<{ blob: Blob, videoCodec, audioCodec, duration, frames, loudness }>}
     */
    async export({ project, quality, subtitleFrames, overlays }, { onProgress, signal } = {}) {
      if (!browserSupport().decode || !browserSupport().encode) throw new LocalMediaError(UNSUPPORTED_BROWSER, { code: "UNSUPPORTED" });
      const sources = new Map();
      for (const item of project.media) {
        if (!project.clips.some((clip) => clip.media === item.id)) continue;
        const entry = entries.get(item.path) || byId(idOfPath(item.path));
        if (!entry?.source) throw new LocalMediaError(`원본 영상 '${item.name}'을(를) 다시 골라 주세요.`, { code: "MISSING" });
        sources.set(item.id, entry.source);
      }
      const { width: W, height: H } = project.output;
      const layers = [];
      // 실패·취소해도 그림(ImageBitmap)을 반드시 닫는다
      try {
        for (const item of overlays || []) {
          let image = null;
          if (item.png) image = await createImageBitmap(new Blob([item.png], { type: "image/png" }));
          else if (item.character) {
            const character = BUILTIN_CHARACTERS.find((entry) => entry.id === item.character);
            if (character) image = await loadImage(new URL(`characters/${character.file}`, document.baseURI).href);
            if (image && !(item.w > 0)) Object.assign(item, overlayBox(item, W, H, image.width / image.height));
          }
          if (image) layers.push({ ...item, image });
        }
        const result = await exportLocal({ project, quality, subtitleFrames, overlays: layers, sources, onProgress, signal });
        return { ...result, blob: new Blob([result.buffer], { type: "video/mp4" }) };
      } finally {
        for (const layer of layers) layer.image.close?.();
      }
    },
  };
};
