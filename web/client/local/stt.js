// 웹판 음성 인식: 영상의 소리를 이 브라우저 안에서 16kHz로 풀어(WebCodecs) 일꾼(stt.worker.js)의 Whisper에 넘긴다.
// 결과(낱말 시간)를 whisper.cpp 결과 모양으로 바꿔 데스크톱과 같은 대본 다듬기(desktop/video/transcript.js parseWhisper)를 쓴다.
import { parseWhisper } from "../../../desktop/video/transcript.js";
import { levelsFromBytes } from "../../../desktop/video/levels.js";
import { extractSpeechAudio } from "./analysis.js";
import { Resampler } from "./pcm.js";

/**
 * 고를 수 있는 모델 (데스크톱과 같은 이름). 낱말 시간을 내는 ONNX 판 (Hugging Face onnx-community/*_timestamped, MIT).
 * speed: 소리 1초를 인식하는 데 드는 대강의 초 (진행률 어림)
 */
// transformers.js 4는 부호기(encoder) 세션 이름이 "model"이다 (3은 encoder_model). 둘 다 적는다
const dtypes = (encoder, decoder) => ({ model: encoder, encoder_model: encoder, decoder_model_merged: decoder });

export const WEB_MODELS = {
  "large-v3-turbo": {
    label: "정확하게 (WebGPU, 약 760MB)",
    repo: "onnx-community/whisper-large-v3-turbo_timestamped",
    webgpu: { dtype: dtypes("q4", "q4"), speed: 0.15 },
    wasm: null,
  },
  small: {
    label: "빠르게 (약 250~300MB, 덜 정확)",
    repo: "onnx-community/whisper-small_timestamped",
    webgpu: { dtype: dtypes("q4", "q4"), speed: 0.08 },
    wasm: { dtype: dtypes("q8", "q8"), speed: 0.6 },
  },
};

const READY_KEY = "wecut-web-stt-ready-v1";
const readyModels = () => {
  try {
    return JSON.parse(localStorage.getItem(READY_KEY) || "{}");
  } catch {
    return {};
  }
};
const markReady = (id, device) => {
  try {
    localStorage.setItem(READY_KEY, JSON.stringify({ ...readyModels(), [`${id}|${device}`]: true }));
  } catch {
    // 저장소가 막혀 있으면 다음에 다시 받을 뿐
  }
};

let webgpuChecked = null;
/** WebGPU를 실제로 쓸 수 있는가 (어댑터까지) */
export const hasWebGpu = () => {
  if (!webgpuChecked) webgpuChecked = (async () => !!(typeof navigator !== "undefined" && navigator.gpu && (await navigator.gpu.requestAdapter().catch(() => null))))();
  return webgpuChecked;
};

/** 고른 모델을 이 브라우저에서 돌릴 방법 (large는 WebGPU가 없으면 small로) */
export const planModel = async (id) => {
  const gpu = await hasWebGpu();
  let chosen = WEB_MODELS[id] ? id : "small";
  if (!gpu && !WEB_MODELS[chosen].wasm) chosen = "small";
  const device = gpu ? "webgpu" : "wasm";
  const settings = WEB_MODELS[chosen][device];
  return { id: chosen, requested: id, device, repo: WEB_MODELS[chosen].repo, dtype: settings.dtype, speed: settings.speed, fellBack: chosen !== id };
};

export const sttStatus = async () => {
  const gpu = await hasWebGpu();
  const ready = readyModels();
  return {
    engine: typeof Worker !== "undefined" && typeof AudioDecoder !== "undefined",
    webgpu: gpu,
    models: Object.fromEntries(
      Object.entries(WEB_MODELS).map(([id, model]) => [id, { label: gpu || model.wasm ? model.label : `${model.label} — 이 브라우저는 WebGPU가 없어 '빠르게'로 해요`, ready: !!ready[`${id}|${gpu ? "webgpu" : "wasm"}`] }])
    ),
  };
};

/**
 * 낱말 시간(transformers.js chunks) → whisper.cpp -ojf 결과 모양. 문장은 마침표·물음표·느낌표, 0.7초 넘는 쉼(5초 넘은 문장은 0.3초), 15초에서 나눈다.
 * @param {{ text: string, timestamp: [number, number | null] }[]} chunks
 */
export const chunksToWhisperJson = (chunks, duration) => {
  const words = chunks
    .map((chunk) => {
      const start = Number(chunk.timestamp?.[0]);
      let end = chunk.timestamp?.[1] === null || chunk.timestamp?.[1] === undefined ? NaN : Number(chunk.timestamp[1]);
      if (!Number.isFinite(end)) end = Math.min(duration, start + 0.4);
      return { text: String(chunk.text || ""), start, end: Math.max(start, end) };
    })
    .filter((word) => Number.isFinite(word.start) && word.text.trim());
  const segments = [];
  let current = [];
  const close = () => {
    if (!current.length) return;
    const text = current.map((word) => word.text).join("").trim();
    segments.push({
      offsets: { from: Math.round(current[0].start * 1000), to: Math.round(current.at(-1).end * 1000) },
      text: ` ${text}`,
      tokens: current.map((word, index) => ({
        text: index === 0 || /^\s/.test(word.text) ? ` ${word.text.trim()}` : word.text.trim(),
        t_dtw: Math.round(((word.start + word.end) / 2) * 100),
        offsets: { from: Math.round(word.start * 1000), to: Math.round(word.end * 1000) },
      })),
    });
    current = [];
  };
  for (const word of words) {
    const previous = current.at(-1);
    // 마침표가 없는 인식 결과(작은 모델)도 문장 길이가 되게: 긴 쉼, 5초 넘은 문장의 짧은 쉼, 15초
    const gap = previous ? word.start - previous.end : 0;
    const length = previous ? word.end - current[0].start : 0;
    if (previous && (gap > 0.7 || (gap > 0.3 && length > 5) || length > 15)) close();
    current.push(word);
    if (/[.?!。？！]$/.test(word.text.trim())) close();
  }
  close();
  return { result: { language: "ko" }, transcription: segments };
};

let worker = null;
let requestId = 0;
const waiting = new Map();
const workerOf = () => {
  if (!worker) {
    worker = new Worker(new URL("./stt.worker.js", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }) => {
      const entry = waiting.get(data.id);
      if (!entry) return;
      if (data.progress) return entry.onProgress?.(data.progress);
      waiting.delete(data.id);
      if (data.error) entry.reject(new Error(data.error));
      else entry.resolve(data.result);
    };
    worker.onerror = (event) => {
      for (const entry of waiting.values()) entry.reject(new Error(event.message || "음성 인식 일꾼이 멈췄어요."));
      waiting.clear();
      worker = null;
    };
  }
  return worker;
};

/**
 * @param {{ source, info, levels?: Uint8Array | null, model: string, onProgress?: (progress: { phase: string, percent: number }) => void, signal?: AbortSignal }} options
 * @returns {Promise<{ language, model, createdAt, segments, device }>}
 */
export const transcribeLocal = async ({ source, info, levels, model, onProgress, signal }) => {
  if (!source.audio) throw new Error("소리가 없는 영상이에요.");
  const plan = await planModel(model);
  onProgress?.({ phase: "audio", percent: 0 });
  const audio = await extractSpeechAudio(source, { signal, resamplerFor: (from, to, channels) => new Resampler(from, to, channels), onProgress: (t) => onProgress?.({ phase: "audio", percent: Math.round((t / Math.max(1, info.duration)) * 100) }) });
  if (signal?.aborted) throw new DOMException("취소했어요.", "AbortError");
  const id = (requestId += 1);
  const result = await new Promise((resolve, reject) => {
    waiting.set(id, {
      resolve,
      reject,
      onProgress: (progress) => {
        if (progress.phase === "download") onProgress?.({ phase: "download", percent: Math.round((progress.loaded / progress.total) * 100), received: progress.loaded, total: progress.total });
        else onProgress?.(progress);
      },
    });
    signal?.addEventListener(
      "abort",
      () => {
        // 일꾼을 멈춘다 (다음에 새로 띄운다)
        waiting.delete(id);
        worker?.terminate();
        worker = null;
        reject(new DOMException("취소했어요.", "AbortError"));
      },
      { once: true }
    );
    workerOf().postMessage({ id, audio, model: { repo: plan.repo, device: plan.device, dtype: plan.dtype, speed: plan.speed } }, [audio.buffer]);
  });
  markReady(plan.id, plan.device);
  const json = chunksToWhisperJson(result.chunks, info.duration);
  const segments = parseWhisper(json, { duration: info.duration, levels: levels?.length ? levelsFromBytes(levels) : null });
  return { language: "ko", model: plan.id, device: plan.device, fellBack: plan.fellBack, createdAt: new Date().toISOString(), segments };
};
