// 웹판 내보내기: 브라우저 안에서 원본을 풀고(WebCodecs) 컷·음량·캐릭터·글자·자막을 입혀 다시 부호화해 MP4로 묶는다(mp4-muxer, MIT).
// 데스크톱 내보내기(desktop/video/exportPlan.js, ffmpeg)와 같은 규칙을 따른다:
//   - 원본에서 앞으로 이어지는 클립 묶음(run)마다 그 부분만 푼다.
//   - 영상은 결과의 초당 장면 수로 장면 번호를 매겨 남길 번호만 고르고, 소리는 장면 하나 길이(48000/fps 표본)씩 같은 번호를 고른다.
//     그래서 컷이 수백 개여도 소리와 화면이 어긋나지 않는다.
//   - 화면은 결과 크기 안에 비율을 지켜 넣고 남는 곳은 검게(ffmpeg scale=decrease + pad), 캐릭터·글자를 얹고, 자막을 맨 위에.
//   - 소리 고르게는 결과 소리를 한 번 미리 재서(BS.1770) 목표 LUFS로 이득을 주고 -1.5 dBFS 리미터를 건다.
// 영상·소리는 내 컴퓨터 안에서만 다룬다. 결과도 메모리에서 만들어 바로 저장한다.
import { ArrayBufferTarget, Muxer } from "mp4-muxer";
import { groupRuns } from "../../../desktop/video/exportPlan.js";
import { animate } from "../../../desktop/video/overlays.js";
import { turnedSize, turnOf } from "../../../desktop/video/project.js";
import { drawFrame, makeCanvas } from "./analysis.js";
import { decodeAudio, decodeVideo } from "./decode.js";
import { createLimiter, createLoudnessMeter, loudnessGain } from "./loudness.js";
import { createAligner, Resampler, toStereo } from "./pcm.js";

const SAMPLE_RATE = 48000;

export class LocalExportError extends Error {
  constructor(message, code = "EXPORT") {
    super(message);
    this.code = code;
  }
}

const checkAbort = (signal) => {
  if (signal?.aborted) throw new LocalExportError("내보내기를 취소했어요.", "CANCELLED");
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** H.264 수준: 화면 크기·초당 장면 수가 들어가는 가장 낮은 것 (High 프로필) */
export const avcCodecFor = (width, height, fps) => {
  const frameMbs = Math.ceil(width / 16) * Math.ceil(height / 16);
  const rate = frameMbs * fps;
  const levels = [
    [0x1f, 3600, 108000],
    [0x28, 8192, 245760],
    [0x2a, 8704, 522240],
    [0x32, 22080, 589824],
    [0x33, 36864, 983040],
    [0x34, 36864, 2073600],
    [0x3c, 139264, 4177920],
    [0x3d, 139264, 8355840],
    [0x3e, 139264, 16711680],
  ];
  const level = levels.find(([, frame, perSecond]) => frameMbs <= frame && rate <= perSecond)?.[0] ?? 0x3e;
  return `avc1.6400${level.toString(16).padStart(2, "0")}`;
};

/** 화질별 목표 비트레이트 (bps). 점 하나·장면 하나당 비트로 정한다 (desktop exportPlan.js maxBitrate의 웹판) */
export const targetBitrate = (quality, { width, height, fps }) => {
  const bitsPerPixel = { high: 0.08, normal: 0.045, small: 0.022 }[quality] ?? 0.045;
  const floor = { high: 4_000_000, normal: 2_000_000, small: 800_000 }[quality] ?? 2_000_000;
  return Math.max(floor, Math.round(width * height * fps * bitsPerPixel));
};

/** 이 브라우저가 만들 수 있는 영상·소리 형식 (H.264·AAC가 먼저) */
/** AAC-LC의 AudioSpecificConfig (ISO 14496-3): 객체 종류 2, 표본률 번호, 채널 수 */
export const aacAudioSpecificConfig = (sampleRate, channels) => {
  const rates = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
  const index = rates.indexOf(sampleRate);
  if (index < 0) throw new Error(`AAC 표본률이 아니에요: ${sampleRate}`);
  return new Uint8Array([(2 << 3) | (index >> 1), ((index & 1) << 7) | (channels << 3)]);
};

export const pickEncoders = async ({ width, height, fps, quality = "normal" }) => {
  if (typeof VideoEncoder === "undefined") return { video: null, audio: null };
  const bitrate = targetBitrate(quality, { width, height, fps });
  const videoCandidates = [
    { muxer: "avc", codec: avcCodecFor(width, height, fps), avc: { format: "avc" } },
    { muxer: "vp9", codec: "vp09.00.40.08" },
    { muxer: "av1", codec: "av01.0.08M.08" },
  ];
  let video = null;
  for (const candidate of videoCandidates) {
    for (const hardwareAcceleration of ["prefer-hardware", "no-preference"]) {
      const config = { codec: candidate.codec, width, height, bitrate, framerate: fps, bitrateMode: "variable", latencyMode: "quality", hardwareAcceleration, ...(candidate.avc ? { avc: candidate.avc } : {}) };
      try {
        if ((await VideoEncoder.isConfigSupported(config)).supported) {
          video = { muxer: candidate.muxer, config };
          break;
        }
      } catch {
        // 다음 것
      }
    }
    if (video) break;
  }
  let audio = null;
  if (typeof AudioEncoder !== "undefined") {
    for (const [muxer, codec] of [
      ["aac", "mp4a.40.2"],
      ["opus", "opus"],
    ]) {
      const config = { codec, sampleRate: SAMPLE_RATE, numberOfChannels: 2, bitrate: 192000 };
      try {
        if ((await AudioEncoder.isConfigSupported(config)).supported) {
          audio = { muxer, config };
          break;
        }
      } catch {
        // 다음 것
      }
    }
  }
  return { video, audio };
};

/**
 * 디코딩 차례로 나온 조각에 디코딩 시간 매기기 (B 장면을 쓰는 부호화기, 예: Firefox의 Windows H.264).
 * i번째 조각의 DTS = 보이는 시간(PTS)을 정렬한 i번째 값. 그러면 첫 DTS가 첫 PTS(0)와 같아 영상이 늦게 시작하지 않는다.
 * 대신 PTS - DTS(ctts)가 음수일 수 있어, 묶은 뒤 ctts를 부호 있는 판(version 1)으로 고친다 (signedCompositionOffsets).
 */
export const withDecodeTimes = (chunks) => {
  const pts = chunks.map(({ chunk }) => chunk.timestamp);
  const sorted = [...pts].sort((a, b) => a - b);
  return chunks.map(({ chunk, meta }, i) => ({ chunk, meta, timestamp: pts[i], offset: pts[i] - sorted[i] }));
};

/**
 * MP4의 ctts 상자를 version 1(부호 있는 32비트)로 바꾼다. mp4-muxer는 version 0으로 쓰지만 음수도 같은 비트로 적으므로
 * 판 표시만 고치면 된다 (ISO/IEC 14496-12 8.6.1.3). 음수가 없으면 그대로 둔다.
 * @param {ArrayBuffer} buffer
 */
export const signedCompositionOffsets = (buffer) => {
  const view = new DataView(buffer);
  const type = (at) => String.fromCharCode(view.getUint8(at + 4), view.getUint8(at + 5), view.getUint8(at + 6), view.getUint8(at + 7));
  const walk = (start, end) => {
    for (let at = start; at + 8 <= end; ) {
      let size = view.getUint32(at);
      let header = 8;
      if (size === 1) {
        size = Number(view.getBigUint64(at + 8));
        header = 16;
      } else if (size === 0) size = end - at;
      if (size < header) break;
      const name = type(at);
      if (["moov", "trak", "mdia", "minf", "stbl"].includes(name)) walk(at + header, at + size);
      else if (name === "ctts") {
        const count = view.getUint32(at + header + 4);
        let negative = false;
        for (let k = 0; k < count; k += 1) if (view.getInt32(at + header + 8 + k * 8 + 4) < 0) negative = true;
        if (negative) view.setUint8(at + header, 1);
      }
      at += size;
    }
  };
  walk(0, buffer.byteLength);
  return buffer;
};

/** 결과 영상의 묶음 계획 (장면 번호는 묶음 시작 S에서부터) */
export const planRuns = (project) => {
  const { fps } = project.output;
  const runs = [];
  let frameBase = 0;
  for (const run of groupRuns(project.clips)) {
    const S = run[0].in;
    const E = run.at(-1).out;
    const segments = run
      .map((clip) => ({ a: Math.round((clip.in - S) * fps), b: Math.round((clip.out - S) * fps), gain: clip.muted ? 0 : 10 ** ((clip.gain || 0) / 20) }))
      .filter((segment) => segment.b > segment.a);
    if (!segments.length) continue;
    const frames = segments.reduce((sum, segment) => sum + segment.b - segment.a, 0);
    runs.push({ media: run[0].media, S, E, segments, frames, frameBase });
    frameBase += frames;
  }
  return { runs, frames: frameBase };
};

/**
 * 한 묶음의 소리를 결과 순서로 흘려보낸다 (48kHz 두 채널, 장면 번호로 고른 표본, 클립 음량 반영)
 * @param {(channels: Float32Array[]) => Promise<void> | void} push
 */
const renderRunAudio = async (run, source, spf, push, signal) => {
  const total = run.segments.reduce((sum, segment) => sum + (segment.b - segment.a) * spf, 0);
  if (!source?.audio) {
    for (let left = total; left > 0; left -= SAMPLE_RATE) {
      const n = Math.min(SAMPLE_RATE, left);
      await push([new Float32Array(n), new Float32Array(n)]);
    }
    return;
  }
  // 묶음 시작 S에서부터의 48kHz 흐름 번호 → 남길 구간
  const ranges = run.segments.map((segment) => ({ from: segment.a * spf, to: segment.b * spf, gain: segment.gain }));
  let range = 0;
  let position = 0;
  let emitted = 0;
  const take = async (channels) => {
    const n = channels[0].length;
    const start = position;
    position += n;
    while (range < ranges.length && ranges[range].to <= start) range += 1;
    for (let r = range; r < ranges.length && ranges[r].from < start + n; r += 1) {
      const { from, to, gain } = ranges[r];
      const a = Math.max(from, start) - start;
      const b = Math.min(to, start + n) - start;
      if (b <= a) continue;
      const part = channels.map((plane) => {
        const piece = plane.slice(a, b);
        if (gain !== 1) for (let i = 0; i < piece.length; i += 1) piece[i] *= gain;
        return piece;
      });
      emitted += b - a;
      await push(part);
    }
  };
  let resampler = null;
  const aligner = createAligner(run.S, async (channels) => {
    const stereo = toStereo(channels);
    await take(resampler.push(stereo));
  });
  await decodeAudio(source, {
    from: run.S,
    to: run.E + 0.05,
    signal,
    onData: async (channels, rate, t) => {
      resampler ||= new Resampler(rate, SAMPLE_RATE, 2);
      await aligner.add(channels, rate, t);
    },
  });
  if (resampler) await take(resampler.flush());
  // 소리가 영상보다 짧으면 무음으로 채운다
  if (emitted < total) {
    const lastEnd = ranges.at(-1).to;
    for (let left = lastEnd - position; left > 0; left -= SAMPLE_RATE) {
      const n = Math.min(SAMPLE_RATE, left);
      await take([new Float32Array(n), new Float32Array(n)]);
    }
  }
};

/** 결과 소리 전체를 차례로 (묶음마다) */
const renderAudio = async ({ runs, sources, fps, signal, push, onRun }) => {
  const spf = SAMPLE_RATE / fps;
  for (const [index, run] of runs.entries()) {
    checkAbort(signal);
    await renderRunAudio(run, sources.get(run.media), spf, push, signal);
    onRun?.(index + 1, runs.length);
  }
};

/** 자막 장면 그림들: 지금 시각의 그림을 필요할 때 풀고, 지난 것은 닫는다 */
const createSubtitleTrack = (frames) => {
  const list = [...(frames || [])].sort((a, b) => a.start - b.start);
  let index = 0;
  const bitmaps = new Map();
  const bitmapOf = (i) => {
    if (!bitmaps.has(i)) bitmaps.set(i, createImageBitmap(new Blob([list[i].png], { type: "image/png" })));
    return bitmaps.get(i);
  };
  return {
    async at(t) {
      while (index < list.length && list[index].end <= t + 1e-6) {
        const done = bitmaps.get(index);
        bitmaps.delete(index);
        done?.then((bitmap) => bitmap.close?.());
        index += 1;
      }
      if (index >= list.length || list[index].start > t + 1e-6) return null;
      // 다음 것도 미리 푼다
      if (index + 1 < list.length) bitmapOf(index + 1);
      return bitmapOf(index);
    },
    close() {
      for (const job of bitmaps.values()) job.then((bitmap) => bitmap.close?.());
      bitmaps.clear();
    },
  };
};

/**
 * 내보내기
 * @param {{
 *   project: object, quality?: string,
 *   subtitleFrames: { start: number, end: number, png: Uint8Array }[],
 *   overlays: { image: CanvasImageSource, start, end, x, y, w, h, anim, flip }[],
 *   sources: Map<string, import("./mp4.js").Mp4Source>,
 *   onProgress?: (ratio: number) => void, signal?: AbortSignal,
 * }} request
 * @returns {Promise<{ buffer: ArrayBuffer, videoCodec: string, audioCodec: string, frames: number, duration: number, loudness: object | null }>}
 */
export const exportLocal = async ({ project, quality = "normal", subtitleFrames = [], overlays = [], sources, onProgress, signal }) => {
  const { width: W, height: H, fps } = project.output;
  if (!Number.isInteger(fps) || SAMPLE_RATE % fps) throw new LocalExportError(`초당 장면 수 ${fps}는 내보낼 수 없어요.`);
  const { runs, frames } = planRuns(project);
  if (!frames) throw new LocalExportError("내보낼 장면이 없어요.");
  const encoders = await pickEncoders({ width: W, height: H, fps, quality });
  if (!encoders.video) throw new LocalExportError("이 브라우저는 영상을 만들(부호화할) 수 없어요. 최신 Chrome·Edge·Firefox·Safari를 쓰거나 PC 설치형 wecut으로 내보내 주세요.", "UNSUPPORTED");
  if (!encoders.audio) throw new LocalExportError("이 브라우저는 소리를 만들(부호화할) 수 없어요. 최신 Chrome·Edge·Firefox·Safari를 쓰거나 PC 설치형 wecut으로 내보내 주세요.", "UNSUPPORTED");
  const audible = runs.some((run) => sources.get(run.media)?.audio);

  // 1) 소리 고르게: 결과 소리를 미리 한 번 잰다
  let loudness = null;
  let gainDb = 0;
  if (project.audio?.normalize && audible) {
    const meter = createLoudnessMeter(SAMPLE_RATE, 2);
    await renderAudio({ runs, sources, fps, signal, push: (channels) => meter.add(channels), onRun: (done, total) => onProgress?.(0.05 * (done / total)) });
    loudness = meter.result();
    const targetLufs = project.audio.target ?? -14;
    gainDb = loudnessGain(loudness.integrated, targetLufs);
    // 순간 큰 소리(바람·박수)가 많으면 리미터가 눌러 목표보다 작아진다: 리미터를 지난 소리를 한 번 더 재서 모자란 만큼 더 준다
    if (gainDb > 3) {
      const limiter = createLimiter({ gainDb, sampleRate: SAMPLE_RATE, channels: 2 });
      const after = createLoudnessMeter(SAMPLE_RATE, 2);
      await renderAudio({ runs, sources, fps, signal, push: (channels) => after.add(limiter.process(channels)), onRun: (done, total) => onProgress?.(0.05 + 0.03 * (done / total)) });
      const measured = after.result().integrated;
      if (Number.isFinite(measured) && measured < targetLufs - 0.5) gainDb = Math.min(30, gainDb + (targetLufs - measured));
      loudness = { ...loudness, afterLimiter: measured };
    }
  }

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: { codec: encoders.video.muxer, width: W, height: H, frameRate: fps },
    audio: { codec: encoders.audio.muxer, numberOfChannels: 2, sampleRate: SAMPLE_RATE },
    fastStart: "in-memory",
    firstTimestampBehavior: "offset",
  });
  let failure = null;

  // 2) 화면
  // 부호화기가 B 장면을 쓰면(Firefox 등) 조각이 디코딩 차례(보이는 시간이 뒤섞임)로 나온다. 모아 두었다가 디코딩 시간(DTS)을 매겨 넣는다
  const videoChunks = [];
  const videoEncoder = new VideoEncoder({ output: (chunk, meta) => videoChunks.push({ chunk, meta }), error: (error) => (failure = error) });
  videoEncoder.configure(encoders.video.config);
  const canvas = makeCanvas(W, H);
  const ctx = canvas.getContext("2d", { alpha: false });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  const subtitles = createSubtitleTrack(subtitleFrames);
  const keyEvery = fps * 2;
  let written = 0;
  const encodeFrame = async (picture, track, info, turn, g) => {
    if (failure) throw failure;
    const T = g / fps;
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, W, H);
    if (picture && info) {
      const { width, height } = turnedSize({ ...info, turn });
      const scale = Math.min(W / width, H / height);
      const dw = Math.min(W, Math.round(width * scale));
      const dh = Math.min(H, Math.round(height * scale));
      drawFrame(ctx, picture, (track.clockwise + turn) % 360, Math.round((W - dw) / 2), Math.round((H - dh) / 2), dw, dh);
    }
    for (const item of overlays) {
      if (!item.image || T < item.start - 1e-6 || T >= item.end - 1e-6) continue;
      const { alpha, dy } = animate(item.anim, T - item.start, item.end - T);
      if (alpha <= 0) continue;
      ctx.save();
      ctx.globalAlpha = alpha;
      const y = item.y + dy * H;
      if (item.flip) {
        ctx.translate(item.x + item.w, y);
        ctx.scale(-1, 1);
        ctx.drawImage(item.image, 0, 0, item.w, item.h);
      } else ctx.drawImage(item.image, item.x, y, item.w, item.h);
      ctx.restore();
    }
    const subtitle = await subtitles.at(T);
    if (subtitle) ctx.drawImage(subtitle, 0, 0, W, H);
    const frame = new VideoFrame(canvas, { timestamp: Math.round((g * 1e6) / fps), duration: Math.round(1e6 / fps) });
    try {
      videoEncoder.encode(frame, { keyFrame: g % keyEvery === 0 });
    } finally {
      frame.close();
    }
    written += 1;
    while (videoEncoder.encodeQueueSize > 4) await sleep(2);
    if (written % 15 === 0) onProgress?.(0.05 + 0.85 * (written / frames));
  };

  try {
    for (const run of runs) {
      checkAbort(signal);
      const source = sources.get(run.media);
      const track = source?.video;
      const info = source?.infoCache || source?.info();
      const turn = turnOf(project.media.find((item) => item.id === run.media));
      // 남길 장면 번호들 (묶음 시작 S에서부터)
      const targets = [];
      for (const segment of run.segments) for (let n = segment.a; n < segment.b; n += 1) targets.push(n);
      let next = 0;
      let held = null;
      const flushUntil = async (t) => {
        while (next < targets.length && run.S + targets[next] / fps < t - 1e-4) {
          await encodeFrame(held, track, info, turn, run.frameBase + next);
          next += 1;
        }
      };
      if (track) {
        await decodeVideo(source, {
          from: run.S,
          to: run.E + 1 / fps,
          signal,
          onFrame: async (frame, t) => {
            if (!held) {
              // 첫 장면 앞의 번호는 첫 장면으로
              held = frame;
              await flushUntil(t);
              return;
            }
            await flushUntil(t);
            held.close();
            held = frame;
          },
        });
      }
      // 남은 번호 (마지막 장면을 이어서)
      while (next < targets.length) {
        await encodeFrame(held, track, info, turn, run.frameBase + next);
        next += 1;
      }
      held?.close();
    }
    await videoEncoder.flush();
    if (failure) throw failure;
    for (const { chunk, meta, timestamp, offset } of withDecodeTimes(videoChunks)) muxer.addVideoChunk(chunk, meta, timestamp, offset);
  } finally {
    subtitles.close();
    if (videoEncoder.state !== "closed") videoEncoder.close();
  }

  // 3) 소리
  // 소리는 화면 길이까지만, 실제 소리 시간대로 담는다.
  // - Apple 부호화기(AudioToolbox: Mac·iPad의 Chromium·Safari)의 AAC는 앞에 준비(priming) 표본 2112개(48kHz에서 44ms)를 넣고도 첫 조각 시간을 0으로 매긴다.
  //   MP4에 편집 목록 없이 그대로 담으면 소리가 44ms 늦고 화면보다 길어진다(5.07초 영상이 5.14초). 그래서 부호화기에 넣는 소리의 앞 2112표본을 건너뛴다:
  //   풀면 준비 표본(무음) 뒤로 원래 시각의 소리가 이어진다 (맨 앞 44ms가 무음이 된다). 조각 시간을 당기고 앞 조각을 버리는 방법은
  //   앞 조각 없이 푼 소리가 어긋나 쓰지 않는다. 화면이 끝난 뒤의 채움 조각은 버린다(첫 조각의 부호화 정보는 넘겨 준다).
  //   길이를 알려 주지 않는 브라우저도 있어, 시간이 확실한 조각만 버린다.
  // - Safari(WebKit)의 AAC 부호화 정보는 그대로 MP4에 담으면 어떤 플레이어도 소리를 풀지 못한다(풀린 소리 0초). AudioSpecificConfig가 아니면 직접 만들어 넣는다.
  const endUs = Math.round((frames / fps) * 1e6);
  const isAac = encoders.audio.muxer === "aac";
  const applePriming = isAac && /Macintosh|Mac OS X|iPhone|iPad/.test(globalThis.navigator?.userAgent || "") ? 2112 : 0;
  let primingToSkip = applePriming;
  let pendingMeta = null;
  const audioLog = { kept: 0, dropped: 0, applePriming, madeDescription: false, head: [], tail: [] };
  // 받은 정보가 AudioSpecificConfig(앞 2바이트가 AAC-LC·48kHz·2채널)가 아니면(빈 것, Apple의 'magic cookie'처럼 다른 꼴) 직접 만든 것으로 바꾼다
  const ownConfig = isAac ? aacAudioSpecificConfig(SAMPLE_RATE, 2) : null;
  const withDescription = (meta) => {
    if (!isAac || !meta?.decoderConfig) return meta;
    const given = meta.decoderConfig.description;
    const bytes = given ? new Uint8Array(ArrayBuffer.isView(given) ? given.buffer.slice(given.byteOffset, given.byteOffset + given.byteLength) : given) : new Uint8Array(0);
    audioLog.description = [...bytes.slice(0, 24)].map((value) => value.toString(16).padStart(2, "0")).join("");
    if (bytes.length >= 2 && bytes[0] === ownConfig[0] && bytes[1] === ownConfig[1]) return meta;
    audioLog.madeDescription = true;
    return { ...meta, decoderConfig: { ...meta.decoderConfig, description: ownConfig } };
  };
  const onAudioChunk = (chunk, meta) => {
    const ts = chunk.timestamp;
    const dur = chunk.duration || 0;
    const entry = [chunk.timestamp, chunk.duration ?? null, chunk.byteLength];
    if (audioLog.head.length < 4) audioLog.head.push(entry);
    audioLog.tail = [...audioLog.tail, entry].slice(-3);
    const drop = Number.isFinite(ts) && ((ts >= endUs && audioLog.kept > 0) || (ts < 0 && dur > 0 && ts + dur <= 0));
    if (drop) {
      audioLog.dropped += 1;
      if (meta?.decoderConfig && !pendingMeta) pendingMeta = meta;
      return;
    }
    audioLog.kept += 1;
    muxer.addAudioChunk(chunk, withDescription(meta?.decoderConfig ? meta : pendingMeta || meta));
    pendingMeta = null;
  };
  const audioEncoder = new AudioEncoder({ output: onAudioChunk, error: (error) => (failure = error) });
  audioEncoder.configure(encoders.audio.config);
  const limiter = project.audio?.normalize && audible ? createLimiter({ gainDb, sampleRate: SAMPLE_RATE, channels: 2 }) : null;
  let audioFrames = 0;
  const encodeAudio = async (input) => {
    if (failure) throw failure;
    let channels = input;
    if (primingToSkip > 0) {
      const skip = Math.min(primingToSkip, channels[0].length);
      primingToSkip -= skip;
      channels = channels.map((channel) => channel.subarray(skip));
    }
    const n = channels[0].length;
    if (!n) return;
    const data = new Float32Array(n * 2);
    data.set(channels[0], 0);
    data.set(channels[1], n);
    const audioData = new AudioData({ format: "f32-planar", sampleRate: SAMPLE_RATE, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round((audioFrames * 1e6) / SAMPLE_RATE), data });
    try {
      audioEncoder.encode(audioData);
    } finally {
      audioData.close();
    }
    audioFrames += n;
    while (audioEncoder.encodeQueueSize > 16) await sleep(2);
  };
  // 부호화기에 너무 작은 조각을 넣지 않게 모아서
  let pending = [[], []];
  let pendingLength = 0;
  const flushPending = async () => {
    if (!pendingLength) return;
    const joined = pending.map((parts) => {
      const out = new Float32Array(pendingLength);
      let at = 0;
      for (const part of parts) {
        out.set(part, at);
        at += part.length;
      }
      return out;
    });
    pending = [[], []];
    pendingLength = 0;
    await encodeAudio(joined);
  };
  const pushAudio = async (channels) => {
    const out = limiter ? limiter.process(channels) : channels;
    if (!out[0].length) return;
    pending[0].push(out[0]);
    pending[1].push(out[1]);
    pendingLength += out[0].length;
    if (pendingLength >= 9600) await flushPending();
  };
  try {
    await renderAudio({ runs, sources, fps, signal, push: pushAudio, onRun: (done, total) => onProgress?.(0.9 + 0.09 * (done / total)) });
    if (limiter) {
      const tail = limiter.flush();
      pending[0].push(tail[0]);
      pending[1].push(tail[1]);
      pendingLength += tail[0].length;
    }
    await flushPending();
    await audioEncoder.flush();
    if (failure) throw failure;
  } finally {
    if (audioEncoder.state !== "closed") audioEncoder.close();
  }
  muxer.finalize();
  // 점검(npm run web:privacy)이 소리 조각의 시간을 볼 수 있게 (영상 내용·파일 이름은 없다)
  if (globalThis.__wnvExportDebug) console.info(`[wnv export audio] ${JSON.stringify({ codec: encoders.audio.config.codec, endUs, ...audioLog })}`);
  onProgress?.(1);
  return {
    buffer: signedCompositionOffsets(target.buffer),
    videoCodec: encoders.video.config.codec,
    audioCodec: encoders.audio.config.codec,
    hardware: encoders.video.config.hardwareAcceleration,
    frames,
    duration: frames / fps,
    loudness: loudness ? { ...loudness, gainDb } : null,
  };
};
