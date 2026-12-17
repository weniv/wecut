// 음성 인식 (말 → 대본). whisper.cpp(MIT)의 whisper-cli를 쓴다.
//
// 엔진(실행 파일)은 설치판에 들어 있고(resources/engines/<플랫폼>-<cpu>, scripts/fetch-engines.mjs가 받아 둔다),
// 모델(약 180~550MB)은 처음 쓸 때 Hugging Face(ggerganov/whisper.cpp)에서 받아 사용자 데이터 폴더의 models/에 둔다.
// 받은 모델은 SHA-256을 확인한다. 인식은 인터넷 없이 이 컴퓨터에서만 한다 (소리를 밖으로 보내지 않는다).
//
// whisper-cli는 Windows에서 경로의 한글을 잘 읽지 못해, 작업 폴더(cwd)를 사용자 데이터 폴더로 두고 영어로 된 상대 경로만 준다.
const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const https = require("node:https");
const os = require("node:os");
const path = require("node:path");

const MODEL_URL = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/";

/** 고를 수 있는 모델. dtw: 낱말 시간을 재는 방식 이름 (whisper.cpp --dtw) */
const MODELS = {
  "large-v3-turbo": {
    label: "정확하게 (권장, 약 550MB)",
    file: "ggml-large-v3-turbo-q5_0.bin",
    size: 574041195,
    sha256: "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2",
    dtw: "large.v3.turbo",
  },
  small: {
    label: "빠르게 (약 180MB, 덜 정확)",
    file: "ggml-small-q5_1.bin",
    size: 190085487,
    sha256: "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb",
    dtw: "small",
  },
};

class SttError extends Error {
  constructor(message, code = "STT") {
    super(message);
    this.code = code;
  }
}

const exeName = process.platform === "win32" ? "whisper-cli.exe" : "whisper-cli";
const platformDir = `${process.platform}-${process.arch}`;

/**
 * 엔진 실행 파일 자리
 * @param {{ appRoot: string, resourcesPath?: string, dev?: boolean }} where
 */
const findEngine = ({ appRoot, resourcesPath, dev }) => {
  const candidates = [
    dev && process.env.WECUT_WHISPER,
    resourcesPath && path.join(resourcesPath, "engines", platformDir, exeName),
    // 설치판의 app.asar를 다른 Electron으로 돌릴 때: resources/app.asar 옆
    path.join(appRoot, "..", "engines", platformDir, exeName),
    path.join(appRoot, "engines", platformDir, exeName),
    ...(process.platform === "darwin" ? ["/opt/homebrew/bin/whisper-cli", "/usr/local/bin/whisper-cli"] : []),
  ].filter(Boolean);
  return candidates.find((file) => fs.existsSync(file)) || null;
};

const modelPath = (userDataDir, id) => path.join(userDataDir, "models", MODELS[id].file);

const modelReady = (userDataDir, id) => {
  try {
    return fs.statSync(modelPath(userDataDir, id)).size === MODELS[id].size;
  } catch {
    return false;
  }
};

/** https로 받기 (넘겨주기를 따라간다) */
const fetchStream = (url, redirects = 5) =>
  new Promise((resolve, reject) => {
    const request = https.get(url, { headers: { "User-Agent": "wecut" } }, (response) => {
      if ([301, 302, 303, 307, 308].includes(response.statusCode) && response.headers.location && redirects > 0) {
        response.resume();
        resolve(fetchStream(new URL(response.headers.location, url).href, redirects - 1));
        return;
      }
      if (response.statusCode !== 200) {
        response.resume();
        reject(new SttError(`모델을 받지 못했어요 (HTTP ${response.statusCode}).`, "DOWNLOAD"));
        return;
      }
      resolve({ response, request });
    });
    request.on("error", (error) => reject(new SttError(`모델을 받지 못했어요: 인터넷 연결을 확인해 주세요 (${error.code || error.message}).`, "DOWNLOAD")));
  });

const downloads = new Map();

/**
 * 모델 받기. 이미 있으면 바로 끝난다. 같은 모델을 동시에 부르면 한 번만 받는다.
 * @param {(progress: { received: number, total: number }) => void} onProgress
 */
const downloadModel = (userDataDir, id, { onProgress, signal } = {}) => {
  const model = MODELS[id];
  if (!model) return Promise.reject(new SttError(`알 수 없는 모델: ${id}`));
  if (modelReady(userDataDir, id)) return Promise.resolve(modelPath(userDataDir, id));
  if (downloads.has(id)) return downloads.get(id).promise;
  const listeners = new Set(onProgress ? [onProgress] : []);
  const job = (async () => {
    const target = modelPath(userDataDir, id);
    const part = `${target}.part`;
    await fs.promises.mkdir(path.dirname(target), { recursive: true });
    const { response, request } = await fetchStream(MODEL_URL + model.file);
    const total = Number(response.headers["content-length"]) || model.size;
    const hash = crypto.createHash("sha256");
    const out = fs.createWriteStream(part);
    let received = 0;
    let lastReport = 0;
    const abort = () => request.destroy(new SttError("모델 받기를 취소했어요.", "CANCELLED"));
    signal?.addEventListener("abort", abort, { once: true });
    try {
      await new Promise((resolve, reject) => {
        response.on("data", (chunk) => {
          hash.update(chunk);
          received += chunk.length;
          if (Date.now() - lastReport > 250) {
            lastReport = Date.now();
            for (const listener of listeners) listener({ received, total });
          }
        });
        response.on("error", reject);
        request.on("error", reject);
        out.on("error", reject);
        out.on("finish", resolve);
        response.pipe(out);
      });
    } catch (error) {
      out.destroy();
      await fs.promises.rm(part, { force: true });
      throw error instanceof SttError ? error : new SttError(`모델을 받다가 끊겼어요: ${error.message}`, "DOWNLOAD");
    } finally {
      signal?.removeEventListener("abort", abort);
    }
    if (hash.digest("hex") !== model.sha256) {
      await fs.promises.rm(part, { force: true });
      throw new SttError("받은 모델이 망가졌어요(확인 값이 달라요). 다시 받아 주세요.", "CHECKSUM");
    }
    await fs.promises.rename(part, target);
    for (const listener of listeners) listener({ received: total, total });
    return target;
  })();
  const entry = { promise: job, listeners };
  downloads.set(id, entry);
  job.finally(() => downloads.delete(id)).catch(() => {});
  return job;
};

const onDownloadProgress = (id, listener) => {
  const entry = downloads.get(id);
  if (!entry) return () => {};
  entry.listeners.add(listener);
  return () => entry.listeners.delete(listener);
};

/** 인식하는 방법이 바뀌면 올린다: 남겨 둔 결과(cache)를 다시 쓰지 않고 새로 인식한다 (r2: 앞 문맥 끄기·단어장 다시 붙이기) */
const RECIPE = "r2";

/** 쓰레드 수: 그래픽 카드로 돌 때도 CPU 일이 조금 있다. 8개를 넘기면 빨라지지 않고 CPU만 뜨거워진다. */
const threadCount = (cpus = os.cpus().length) => Math.max(2, Math.min(8, cpus - 2));

/**
 * 엔진 정보 (엔진 옆 VERSION.txt — scripts/fetch-engines.mjs가 쓴다)
 * utf8: 명령줄의 한글(단어장)을 바로 읽는지. Mac·Linux는 늘 UTF-8이고, Windows는 UTF-8 설정을 넣은 엔진만.
 */
const engineInfo = (engine, platform = process.platform) => {
  let version = "";
  try {
    version = fs.readFileSync(path.join(path.dirname(engine), "VERSION.txt"), "utf8");
  } catch {
    // 직접 깐 엔진 (Homebrew 등)
  }
  return { version: version.trim(), gpu: platform === "darwin" || /\b(vulkan|cuda|metal)\b/i.test(version), utf8: platform !== "win32" || /\butf8\b/i.test(version) };
};

/** 단어장 → whisper 앞 문장(initial prompt). 쉼표로 이은 낱말들, 너무 길면 자른다 (모델이 읽는 앞 문장은 224토큰까지). */
const promptFromVocabulary = (vocabulary) => {
  const words = (Array.isArray(vocabulary) ? vocabulary : String(vocabulary || "").split(/[,\n、]/))
    .map((word) => String(word).replace(/["\r\n\t]/g, " ").replace(/\s+/g, " ").trim())
    .filter(Boolean);
  let text = "";
  for (const word of new Set(words)) {
    const next = text ? `${text}, ${word}` : word;
    if (next.length > 200) break;
    text = next;
  }
  return text;
};

/**
 * whisper-cli 인자
 * @param {{ userDataDir: string, wav: string, model: string, language?: string, prompt?: string, offset?: number, duration?: number, gpu?: boolean, threads?: number }} options offset·duration: 초 (소리 일부만)
 */
const whisperArgs = ({ userDataDir, wav, model, language = "ko", prompt = "", offset = 0, duration = 0, gpu = true, threads = threadCount(), carry = true }) => {
  const info = MODELS[model];
  const relative = (file) => path.relative(userDataDir, file).replace(/\\/g, "/");
  const base = wav.replace(/\.wav$/i, "");
  const args = ["-m", relative(modelPath(userDataDir, model)), "-f", relative(wav), "-l", language, "-t", String(threads), "-nfa", "-dtw", info.dtw, "-ojf", "-of", relative(base), "-pp"];
  // 앞에서 알아들은 글을 다음 창의 문맥으로 쓰면, 게임·음악 소리가 섞인 녹화에서 같은 문장을 수십 번 되풀이하는 고리에 빠진다
  // ('한칸 업데이트' 15분: 연달아 같은 문장 269번). 단어장이 없으면 문맥을 끄고(-mc 0: 되풀이 2번, 더 빠름),
  // 단어장이 있으면 -mc 0에서는 단어장도 버려지므로 대신 창마다 단어장을 다시 붙인다(--carry-initial-prompt: 되풀이 7번).
  if (prompt) args.push("--prompt", prompt, ...(carry ? ["--carry-initial-prompt"] : []));
  else args.push("-mc", "0");
  if (offset > 0) args.push("-ot", String(Math.round(offset * 1000)));
  if (duration > 0) args.push("-d", String(Math.round(duration * 1000)));
  if (!gpu) args.push("-ng");
  return args;
};

/**
 * 엔진이 고른 장치 (표준 오류에서 읽는다)
 * @returns {{ gpu: boolean, name: string } | null}
 */
const parseDevice = (text) => {
  const used = /using (\S+?) backend/.exec(text);
  if (used && !/^CPU/i.test(used[1])) {
    const index = Number(/(\d+)$/.exec(used[1])?.[1] ?? 0);
    const named = [...text.matchAll(/ggml_vulkan: (\d+) = ([^|\n(]+)/g)].find((match) => Number(match[1]) === index);
    return { gpu: true, name: named ? named[2].trim() : used[1] };
  }
  if (/no GPU found|use gpu\s*=\s*0|using CPU backend/i.test(text)) return { gpu: false, name: "CPU" };
  return null;
};

/**
 * 인식하기: WAV(16kHz 한 채널) → whisper.cpp JSON(-ojf, 낱말 시간 DTW 포함)
 * 그래픽 카드로 먼저 하고, 엔진이 그래픽 카드에서 멈추면(드라이버 문제 등) CPU로 한 번 더 한다.
 * @param {{ engine: string, userDataDir: string, wav: string, model: string, language?: string, prompt?: string, offset?: number, duration?: number,
 *   onProgress?: (percent: number) => void, onDevice?: (device: { gpu: boolean, name: string, fallback?: boolean }) => void, signal?: AbortSignal, spawnImpl?: Function }} options
 *   wav는 userDataDir 안에 있어야 한다 (상대 경로로 준다). offset·duration: 소리 일부만 (초). 결과 시간은 소리 처음 기준 그대로다.
 */
const runWhisper = async (options) => {
  try {
    return await runWhisperOnce({ ...options, gpu: true });
  } catch (error) {
    if (error.code !== "ENGINE" || !error.usedGpu || options.signal?.aborted) throw error;
    options.onDevice?.({ gpu: false, name: "CPU", fallback: true });
    return runWhisperOnce({ ...options, gpu: false });
  }
};

const runWhisperOnce = ({ engine, userDataDir, wav, model, language = "ko", prompt = "", offset = 0, duration = 0, gpu, onProgress, onDevice, signal, spawnImpl = spawn }) =>
  new Promise((resolve, reject) => {
    const base = wav.replace(/\.wav$/i, "");
    // 단어장의 한글을 깨뜨려 넘기면 오히려 인식을 망친다
    const info = engineInfo(engine);
    // 판을 모르는 엔진(직접 깐 Homebrew 등)은 --carry-initial-prompt가 없을 수 있다
    const args = whisperArgs({ userDataDir, wav, model, language, prompt: info.utf8 ? prompt : "", offset, duration, gpu, carry: !!info.version });
    const child = spawnImpl(engine, args, { cwd: userDataDir, windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    let tail = "";
    let head = "";
    let device = null;
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (text) => {
      tail = (tail + text).slice(-8000);
      if (!device && head.length < 20000) {
        head += text;
        device = parseDevice(head);
        if (device) onDevice?.(device);
      }
      for (const match of text.matchAll(/progress\s*=\s*(\d+)%/g)) onProgress?.(Number(match[1]));
    });
    const abort = () => child.kill();
    signal?.addEventListener("abort", abort, { once: true });
    child.on("error", (error) => reject(new SttError(`음성 인식 엔진을 실행하지 못했어요: ${error.message}`, "ENGINE")));
    child.on("close", async (code) => {
      signal?.removeEventListener("abort", abort);
      if (signal?.aborted) {
        reject(new SttError("음성 인식을 취소했어요.", "CANCELLED"));
        return;
      }
      try {
        if (code !== 0) {
          const failed = new SttError(`음성 인식이 멈췄어요 (${code}). ${tail.trim().split("\n").slice(-2).join(" ")}`, "ENGINE");
          // 그래픽 카드를 쓰다가(또는 고르기 전에) 멈췄으면 CPU로 다시 해 볼 만하다
          failed.usedGpu = gpu && device?.gpu !== false;
          throw failed;
        }
        resolve(JSON.parse(await fs.promises.readFile(`${base}.json`, "utf8")));
      } catch (error) {
        reject(error instanceof SttError ? error : new SttError(`인식 결과를 읽지 못했어요: ${error.message}`, "ENGINE"));
      } finally {
        fs.promises.rm(`${base}.json`, { force: true }).catch(() => {});
      }
    });
  });

module.exports = { MODELS, RECIPE, SttError, downloadModel, engineInfo, findEngine, modelPath, modelReady, onDownloadProgress, parseDevice, promptFromVocabulary, runWhisper, threadCount, whisperArgs };
