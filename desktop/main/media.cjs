// 영상 다루기 (메인 프로세스): ffmpeg로 정보 읽기, 소리 크기·화면 움직임 재기, 타임라인 그림, 장면 뽑기, 인코더 찾기.
// ffmpeg: Windows는 ffmpeg-static 패키지가 받아 둔 실행 파일(gyan.dev GPL 빌드), Mac은 직접 빌드한 것(scripts/build-ffmpeg-mac.sh, engines/)을 쓴다.
// 설치판에는 resources/ffmpeg/에 넣는다 (electron-builder.yml extraResources).
// 오래 걸리는 결과(소리 크기, 화면 움직임, 그림)는 사용자 데이터 폴더의 cache/에 원본 파일(경로·크기·고친 시각)별로 남긴다.
const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const FFMPEG_NAME = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
let foundFfmpeg = null;
const ffmpegPath = () => {
  if (foundFfmpeg) return foundFfmpeg;
  const candidates = [
    process.resourcesPath && path.join(process.resourcesPath, "ffmpeg", FFMPEG_NAME),
    // 설치판의 app.asar를 다른 Electron으로 돌릴 때 (npm run smoke -- --packaged): resources/app.asar 옆
    path.join(__dirname, "../../..", "ffmpeg", FFMPEG_NAME),
    // 개발: 직접 빌드한 것(Mac) → ffmpeg-static
    path.join(__dirname, "../../engines", `${process.platform}-${process.arch}`, FFMPEG_NAME),
    path.join(__dirname, "../../node_modules/ffmpeg-static", FFMPEG_NAME),
  ].filter(Boolean);
  foundFfmpeg = candidates.find((file) => fs.existsSync(file)) || null;
  if (!foundFfmpeg) throw new Error("ffmpeg를 찾지 못했어요. wecut을 다시 설치해 주세요.");
  return foundFfmpeg;
};

class MediaError extends Error {
  constructor(message, code = "MEDIA") {
    super(message);
    this.code = code;
  }
}

/**
 * ffmpeg 한 번 실행. stdout은 Buffer로 모은다 (onStdout을 주면 흘려보낸다).
 * @returns {Promise<{ code: number, stdout: Buffer, stderr: string }>}
 */
const run = (args, { onStdout, onStderr, signal, cwd } = {}) =>
  new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath(), args, { windowsHide: true, cwd, stdio: ["ignore", "pipe", "pipe"] });
    const chunks = [];
    let stderr = "";
    child.stdout.on("data", (chunk) => (onStdout ? onStdout(chunk) : chunks.push(chunk)));
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (text) => {
      stderr = (stderr + text).slice(-64 * 1024);
      onStderr?.(text);
    });
    const abort = () => child.kill();
    signal?.addEventListener("abort", abort, { once: true });
    child.on("error", (error) => reject(new MediaError(`ffmpeg를 실행하지 못했어요: ${error.message}`, "FFMPEG")));
    child.on("close", (code) => {
      signal?.removeEventListener("abort", abort);
      if (signal?.aborted) reject(new MediaError("취소했어요.", "CANCELLED"));
      else resolve({ code, stdout: Buffer.concat(chunks), stderr });
    });
  });

/** 캐시 쓰기: 임시 파일에 쓴 뒤 바꿔 끼운다 (쓰다 끊겨도 반쪽짜리가 남지 않게) */
const writeCache = async (file, data) => {
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    await fs.promises.writeFile(temp, data);
    await fs.promises.rename(temp, file);
  } catch (error) {
    await fs.promises.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
};

const hms = (text) => {
  const match = String(text).match(/(\d+):(\d+):(\d+(?:\.\d+)?)/);
  return match ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) : 0;
};

/**
 * ffmpeg -i 의 안내 글에서 영상 정보를 읽는다
 * @returns {{ duration, width, height, fps, rotation, hasVideo, hasAudio, videoCodec, audioCodec, sampleRate }}
 */
const parseProbe = (text) => {
  const info = { duration: 0, width: 0, height: 0, fps: 0, rotation: 0, hasVideo: false, hasAudio: false, videoCodec: "", audioCodec: "", sampleRate: 0, audioTracks: [], chapters: [] };
  const duration = text.match(/Duration:\s*(\d+:\d+:\d+(?:\.\d+)?)/);
  if (duration) info.duration = hms(duration[1]);
  const lines = text.split(/\r?\n/);
  lines.forEach((line, index) => {
    if (/Stream #\d+:\d+.*Video:/.test(line) && !/attached pic/.test(line) && !info.hasVideo) {
      info.hasVideo = true;
      info.videoCodec = (line.match(/Video:\s*([\w-]+)/) || [])[1] || "";
      const size = line.match(/,\s*(\d{2,5})x(\d{2,5})[\s,[]/);
      if (size) {
        info.width = Number(size[1]);
        info.height = Number(size[2]);
      }
      const average = Number((line.match(/([\d.]+)\s*fps/) || [])[1]) || 0;
      const tbrMatch = line.match(/([\d.]+)(k?)\s*tbr/);
      const tbr = tbrMatch ? Number(tbrMatch[1]) * (tbrMatch[2] ? 1000 : 1) : 0;
      info.fps = average || tbr;
      // 화면 녹화(반디캠·OBS 등)는 화면이 바뀌지 않으면 장면을 적지 않아 평균(fps)이 녹화한 초당 장면 수(tbr)보다 낮다
      // (예: 19.95 fps, 30 tbr). 평균을 따르면 30장 녹화가 24장으로 나간다. tbr이 흔한 값(60 이하)일 때만 믿는다.
      if (average && tbr && tbr <= 60 && tbr > average * 1.1) info.fps = tbr;
      // 뒤따르는 줄(side data)에 회전이 있으면
      for (let next = index + 1; next < Math.min(lines.length, index + 8); next += 1) {
        if (/Stream #/.test(lines[next])) break;
        const rotation = lines[next].match(/rotation of\s*(-?[\d.]+)\s*degrees/) || lines[next].match(/rotate\s*:\s*(-?\d+)/);
        if (rotation) info.rotation = Number(rotation[1]);
      }
    }
    // 소리 트랙 이름 (wecam '마이크와 시스템 소리 따로 담기': 섞은 소리·마이크·시스템 소리). MP4는 handler_name에 이름이 남는다
    if (/Stream #\d+:\d+.*Audio:/.test(line)) {
      let name = "";
      for (let next = index + 1; next < Math.min(lines.length, index + 8); next += 1) {
        if (/Stream #|Chapter #/.test(lines[next])) break;
        const meta = lines[next].match(/^\s+(title|handler_name)\s*:\s*(.+?)\s*$/);
        if (meta && (meta[1] === "title" || !name) && !/^SoundHandler$/i.test(meta[2])) name = meta[2];
      }
      info.audioTracks.push({ index: info.audioTracks.length, name });
    }
    // 장(chapter): wecam에서 녹화 중 Alt+Shift+M으로 표시한 구간
    const chapter = line.match(/Chapter #\d+:\d+: start (-?[\d.]+), end (-?[\d.]+)/);
    if (chapter) {
      let title = "";
      for (let next = index + 1; next < Math.min(lines.length, index + 4); next += 1) {
        if (/Chapter #|Stream #/.test(lines[next])) break;
        const meta = lines[next].match(/^\s+title\s*:\s*(.+?)\s*$/);
        if (meta) title = meta[1];
      }
      info.chapters.push({ start: Number(chapter[1]), end: Number(chapter[2]), title });
    }
    if (/Stream #\d+:\d+.*Audio:/.test(line) && !info.hasAudio) {
      info.hasAudio = true;
      info.audioCodec = (line.match(/Audio:\s*([\w-]+)/) || [])[1] || "";
      const rate = line.match(/(\d+)\s*Hz/);
      if (rate) info.sampleRate = Number(rate[1]);
    }
  });
  // 소리 트랙이 여럿이고 그중 마이크 트랙이 있으면 음성 인식은 그 트랙으로 한다 (게임·음악 소리를 말로 잘못 받아 적지 않게)
  const mic = info.audioTracks.length > 1 ? info.audioTracks.find((track) => /마이크|^mic(rophone)?$/i.test(track.name)) : null;
  info.micTrack = mic ? mic.index : null;
  // 세로로 찍은 휴대폰 영상: ffmpeg가 돌려서 풀므로 크기를 바꿔 적는다
  if (Math.abs(Math.round(info.rotation)) % 180 === 90) [info.width, info.height] = [info.height, info.width];
  return info;
};

/** 영상 정보 (경로·이름·크기·고친 시각 포함) */
const probe = async (filePath) => {
  let stat;
  try {
    stat = await fs.promises.stat(filePath);
  } catch {
    throw new MediaError(`파일이 없어요: ${filePath}`, "ENOENT");
  }
  const { stderr } = await run(["-hide_banner", "-i", filePath]);
  const info = parseProbe(stderr);
  if (!info.hasVideo && !info.hasAudio) throw new MediaError("영상이나 소리가 들어 있지 않은 파일이에요.", "NOT_MEDIA");
  if (!info.duration) throw new MediaError("영상 길이를 읽지 못했어요.", "NO_DURATION");
  return { ...info, path: filePath, name: path.basename(filePath), size: stat.size, mtimeMs: Math.round(stat.mtimeMs) };
};

/** 원본 파일마다 다른 열쇠 (같은 파일이 바뀌면 열쇠도 바뀐다) */
const mediaKey = (info) => crypto.createHash("sha1").update(`${path.resolve(info.path).toLowerCase()}|${info.size}|${info.mtimeMs}`).digest("hex").slice(0, 20);

const LEVEL_RATE = 100;
const PCM_RATE = 16000;
const levelJobs = new Map();

/**
 * 소리 크기: 10ms마다 dBFS (Int8, -100 ~ 0). 소리가 없는 영상은 빈 자료.
 * @returns {Promise<Buffer>}
 */
const levels = (info, cacheDir, { audioTrack = null } = {}) => {
  // audioTrack: 이 소리 트랙만 (마이크 트랙으로 인식할 때 낱말 경계도 마이크 소리로 다듬는다)
  const track = Number.isInteger(audioTrack) ? audioTrack : null;
  const key = `${mediaKey(info)}${track === null ? "" : `.a${track}`}`;
  const file = path.join(cacheDir, `${key}.levels`);
  if (levelJobs.has(key)) return levelJobs.get(key);
  const job = (async () => {
    try {
      return await fs.promises.readFile(file);
    } catch {
      // 처음 잰다
    }
    if (!info.hasAudio) return Buffer.alloc(0);
    const window = PCM_RATE / LEVEL_RATE;
    const out = [];
    let carry = Buffer.alloc(0);
    let sum = 0;
    let count = 0;
    const push = () => {
      const rms = Math.sqrt(sum / Math.max(1, count)) / 32768;
      out.push(rms > 1e-5 ? Math.max(-100, Math.min(0, Math.round(20 * Math.log10(rms)))) : -100);
      sum = 0;
      count = 0;
    };
    const { code, stderr } = await run(["-v", "error", "-i", info.path, ...(track === null ? [] : ["-map", `0:a:${track}`]), "-vn", "-ac", "1", "-ar", String(PCM_RATE), "-f", "s16le", "-"], {
      onStdout: (chunk) => {
        const data = carry.length ? Buffer.concat([carry, chunk]) : chunk;
        const usable = data.length - (data.length % 2);
        for (let i = 0; i < usable; i += 2) {
          const sample = data.readInt16LE(i);
          sum += sample * sample;
          count += 1;
          if (count === window) push();
        }
        carry = data.subarray(usable);
      },
    });
    if (count) push();
    if (code !== 0 && !out.length) throw new MediaError(`소리를 읽지 못했어요. ${stderr.trim().split("\n").pop() || ""}`, "AUDIO");
    const bytes = Buffer.from(Int8Array.from(out).buffer);
    // 중간에 끊긴 부분 결과는 이번에만 쓰고 캐시에 남기지 않는다 (다음에 다시 잰다)
    if (code === 0) {
      await fs.promises.mkdir(cacheDir, { recursive: true });
      await writeCache(file, bytes);
    }
    return bytes;
  })();
  levelJobs.set(key, job);
  job.finally(() => levelJobs.delete(key)).catch(() => {});
  return job;
};

const MOTION_RATE = 10;
const MOTION_W = 192;
const MOTION_H = 108;
/** 한 점이 이만큼(0~255) 넘게 바뀌어야 바뀐 것으로 센다 (압축 잡음·서서히 바뀌는 밝기는 넘지 못한다) */
const MOTION_PIXEL = 12;
const motionJobs = new Map();
// 화면 분석은 영상을 모두 풀어야 해서 무겁다: 한 번에 하나씩 해 먼저 부탁한 영상부터 끝낸다
let motionQueue = Promise.resolve();

/**
 * 화면 움직임: 0.1초마다 [앞 장면과 견주어 바뀐 점의 비율(만분율), 평균 밝기(0~255의 10배)] (Uint16 LE 두 개씩).
 * 작게 줄인 회색 장면으로 잰다. 작게 줄여 보므로 풀 때 블록 다듬기(loop filter)는 건너뛴다
 * (약 3분의 1 빠르다. 그래픽 카드로 풀면 장면을 받아 오느라 오히려 느리다).
 * 장면이 끝나면(화면이 소리보다 먼저 끝나는 녹화) 자료도 거기서 끝난다. 영상이 없으면 빈 자료.
 * @returns {Promise<Buffer>}
 */
const motion = (info, cacheDir) => {
  const key = mediaKey(info);
  const file = path.join(cacheDir, `${key}.motion2`);
  if (motionJobs.has(key)) return motionJobs.get(key);
  const measure = async () => {
    if (!info.hasVideo) return Buffer.alloc(0);
    const size = MOTION_W * MOTION_H;
    const out = [];
    let carry = Buffer.alloc(0);
    let previous = null;
    const { code, stderr } = await run(["-v", "error", "-skip_loop_filter", "all", "-i", info.path, "-an", "-sn", "-dn", "-vf", `fps=${MOTION_RATE},scale=${MOTION_W}:${MOTION_H}:flags=area,format=gray`, "-f", "rawvideo", "-"], {
      onStdout: (chunk) => {
        let data = carry.length ? Buffer.concat([carry, chunk]) : chunk;
        while (data.length >= size) {
          const picture = data.subarray(0, size);
          let changed = 0;
          let sum = 0;
          for (let i = 0; i < size; i += 1) {
            sum += picture[i];
            if (previous && Math.abs(picture[i] - previous[i]) > MOTION_PIXEL) changed += 1;
          }
          out.push(Math.round((changed / size) * 10000), Math.round((sum / size) * 10));
          previous = Buffer.from(picture);
          data = data.subarray(size);
        }
        carry = Buffer.from(data);
      },
    });
    if (code !== 0 && !out.length) throw new MediaError(`화면을 읽지 못했어요. ${stderr.trim().split("\n").pop() || ""}`, "VIDEO");
    const bytes = Buffer.from(Uint16Array.from(out).buffer);
    if (code === 0) {
      await fs.promises.mkdir(cacheDir, { recursive: true });
      await writeCache(file, bytes);
    }
    return bytes;
  };
  const job = fs.promises.readFile(file).catch(() => {
    const queued = motionQueue.then(measure);
    motionQueue = queued.catch(() => {});
    return queued;
  });
  motionJobs.set(key, job);
  job.finally(() => motionJobs.delete(key)).catch(() => {});
  return job;
};

const thumbJobs = new Map();

/**
 * 타임라인 그림: interval초마다 한 장 (높이 72px JPEG). 열쇠 조각(key)과 장 수를 돌려준다.
 */
const thumbnails = (info, cacheDir) => {
  const key = mediaKey(info);
  if (thumbJobs.has(key)) return thumbJobs.get(key);
  const dir = path.join(cacheDir, `${key}-thumbs`);
  const interval = Math.min(20, Math.max(1, Math.ceil(info.duration / 240)));
  const job = (async () => {
    const done = path.join(dir, "done.json");
    try {
      return JSON.parse(await fs.promises.readFile(done, "utf8"));
    } catch {
      // 만든다
    }
    if (!info.hasVideo) return { key, interval, count: 0 };
    await fs.promises.mkdir(dir, { recursive: true });
    // 긴 영상은 열쇠 장면만 풀어 빠르게 만든다 (짧은 영상은 열쇠 장면이 드문 화면 녹화도 고르게 나오도록 모두 푼다)
    const fast = info.duration > 1800 ? ["-skip_frame", "nokey"] : [];
    const { code, stderr } = await run(["-v", "error", "-y", ...fast, "-i", info.path, "-an", "-sn", "-vf", `fps=1/${interval},scale=-2:72`, "-q:v", "6", path.join(dir, "%05d.jpg")]);
    const count = (await fs.promises.readdir(dir)).filter((name) => name.endsWith(".jpg")).length;
    if (!count) throw new MediaError(`타임라인 그림을 만들지 못했어요. ${stderr.trim().split("\n").pop() || ""}`, "THUMBS");
    const result = { key, interval, count };
    // 끝까지 못 만든 결과(종료 코드가 0이 아님)는 이번에만 쓰고 캐시(done.json)에 남기지 않는다
    if (code === 0) await writeCache(done, JSON.stringify(result));
    return result;
  })();
  thumbJobs.set(key, job);
  job.finally(() => thumbJobs.delete(key)).catch(() => {});
  return job;
};

/** 원본을 시계 방향으로 돌리는 필터 (video/exportPlan.js의 TURN_FILTERS와 같다) */
const TURN_FILTERS = { 90: "transpose=clock,", 180: "hflip,vflip,", 270: "transpose=cclock," };

/**
 * 장면 하나 (JPEG). width는 돌린 뒤의 너비
 * @param {{ x: number, y: number, w: number, h: number }} [crop] 화면 비율 0~1로 이 부분만 크게 (작은 글자 읽기, 돌린 뒤의 화면 기준)
 * @param {number} [turn] 시계 방향으로 돌릴 각도 (0·90·180·270)
 */
const frame = async (filePath, time, width = 960, crop = null, turn = 0) => {
  const part = crop ? `crop=trunc(iw*${crop.w.toFixed(4)}/2)*2:trunc(ih*${crop.h.toFixed(4)}/2)*2:trunc(iw*${crop.x.toFixed(4)}):trunc(ih*${crop.y.toFixed(4)}),` : "";
  const { code, stdout, stderr } = await run([
    "-v",
    "error",
    "-ss",
    Math.max(0, time).toFixed(3),
    "-i",
    filePath,
    "-frames:v",
    "1",
    "-vf",
    `${TURN_FILTERS[turn] || ""}${part}scale=${Math.round(width / 2) * 2}:-2`,
    "-f",
    "image2pipe",
    "-c:v",
    "mjpeg",
    "-q:v",
    "4",
    "-",
  ]);
  if (code !== 0 || !stdout.length) throw new MediaError(`장면을 뽑지 못했어요. ${stderr.trim().split("\n").pop() || ""}`, "FRAME");
  return stdout;
};

/** 음성 인식용 소리 파일 (16kHz 한 채널 WAV) */
/** 소리를 16kHz 한 채널 WAV로. start·duration(초)을 주면 그 부분만 꺼낸다 (구간 다시 인식) */
const extractWav = async (filePath, out, { signal, start = 0, duration = 0, audioTrack = null } = {}) => {
  const range = [...(start > 0 ? ["-ss", start.toFixed(3)] : []), ...(duration > 0 ? ["-t", duration.toFixed(3)] : [])];
  // audioTrack: 이 소리 트랙만 (마이크 트랙)
  const pick = Number.isInteger(audioTrack) ? ["-map", `0:a:${audioTrack}`] : [];
  const { code, stderr } = await run(["-v", "error", "-y", ...range, "-i", filePath, ...pick, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", out], { signal });
  if (code !== 0) throw new MediaError(`소리를 꺼내지 못했어요. ${stderr.trim().split("\n").pop() || ""}`, "AUDIO");
};

/** 투명 그림 (자막 없는 곳) */
const blankPng = async (out, width, height) => {
  const { code, stderr } = await run(["-v", "error", "-y", "-f", "lavfi", "-i", `color=c=black@0.0:s=${width}x${height},format=rgba`, "-frames:v", "1", out]);
  if (code !== 0) throw new MediaError(`그림을 만들지 못했어요. ${stderr.trim()}`, "FFMPEG");
};

let encoderGuess = null;

/** 그래픽 카드 인코더 중 실제로 되는 것 (없으면 libx264) */
const detectEncoder = () => {
  if (!encoderGuess) {
    encoderGuess = (async () => {
      const candidates = process.platform === "darwin" ? ["h264_videotoolbox"] : process.platform === "win32" ? ["h264_nvenc", "h264_qsv", "h264_amf"] : ["h264_nvenc"];
      for (const encoder of candidates) {
        try {
          const { code } = await run(["-v", "error", "-f", "lavfi", "-i", "color=s=320x240:d=0.3", "-c:v", encoder, "-f", "null", "-"]);
          if (code === 0) return encoder;
        } catch {
          // 다음 것
        }
      }
      return "libx264";
    })();
  }
  return encoderGuess;
};

/** PNG 크기 (머리 IHDR) */
const pngSize = (bytes) => {
  if (bytes.length < 24 || bytes.readUInt32BE(0) !== 0x89504e47) return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
};

module.exports = { MediaError, blankPng, detectEncoder, extractWav, ffmpegPath, frame, levels, mediaKey, motion, parseProbe, pngSize, probe, run, thumbnails, LEVEL_RATE, MOTION_RATE };
