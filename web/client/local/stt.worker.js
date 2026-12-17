// 브라우저 안 음성 인식 일꾼 (Web Worker). transformers.js(Apache-2.0)와 ONNX Runtime Web(MIT)으로 Whisper를 돌린다.
// 소리는 화면에서 이 일꾼으로만 넘어오고 밖으로 나가지 않는다. 밖으로 나가는 요청은 모델 파일 내려받기(GET, Hugging Face)뿐이고,
// 받은 모델은 브라우저 저장소(Cache Storage)에 두어 다음에는 받지 않는다. ONNX Runtime의 wasm은 이 사이트의 파일을 쓴다.
import { env, pipeline } from "@huggingface/transformers";
import ortMjs from "ort-dist/ort-wasm-simd-threaded.asyncify.mjs?url";
import ortWasm from "ort-dist/ort-wasm-simd-threaded.asyncify.wasm?url";

env.allowLocalModels = false;
env.useBrowserCache = true;
env.backends.onnx.wasm.wasmPaths = { mjs: new URL(ortMjs, self.location.href).href, wasm: new URL(ortWasm, self.location.href).href };
env.backends.onnx.wasm.numThreads = self.crossOriginIsolated ? Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 4) - 1)) : 1;

const pipelines = new Map();

const load = async ({ repo, device, dtype }, onProgress) => {
  const key = `${repo}|${device}|${JSON.stringify(dtype)}`;
  if (!pipelines.has(key)) {
    const job = pipeline("automatic-speech-recognition", repo, {
      device,
      dtype,
      progress_callback: (event) => {
        if (event.status === "progress" && event.total) onProgress({ phase: "download", file: event.file, loaded: event.loaded, total: event.total });
      },
    });
    pipelines.set(key, job);
    job.catch(() => pipelines.delete(key));
  }
  return pipelines.get(key);
};

self.onmessage = async ({ data }) => {
  const { id, audio, model, language = "korean" } = data;
  const progress = (payload) => self.postMessage({ id, progress: payload });
  try {
    const transcriber = await load(model, progress);
    progress({ phase: "recognize", percent: 0 });
    const seconds = audio.length / 16000;
    const started = Date.now();
    // 30초씩 겹쳐 가며 (5초 겹침). 낱말마다 시간(교차 주의 DTW)
    const timer = setInterval(() => {
      // 진행률을 알려 주지 않으므로 지난 시간으로 어림한다 (끝나면 100)
      const guess = Math.min(95, Math.round(((Date.now() - started) / 1000 / Math.max(5, seconds * model.speed)) * 100));
      progress({ phase: "recognize", percent: guess });
    }, 1000);
    let output;
    try {
      output = await transcriber(audio, { language, task: "transcribe", return_timestamps: "word", chunk_length_s: 30, stride_length_s: 5 });
    } finally {
      clearInterval(timer);
    }
    self.postMessage({ id, result: { text: output.text, chunks: output.chunks || [] } });
  } catch (error) {
    self.postMessage({ id, error: String(error?.message || error) });
  }
};
