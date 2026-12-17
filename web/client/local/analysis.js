// 웹판의 영상 분석: 소리 크기(무음 찾기·파형), 타임라인 그림, 화면 움직임(멈춘 화면 찾기), 장면 하나.
// 데스크톱(desktop/main/media.cjs, ffmpeg)과 같은 모양의 자료를 브라우저 안에서 만든다. 파일은 밖으로 나가지 않는다.
import { decodeAudio, decodeVideo } from "./decode.js";
import { createAligner, createLevelMeter, downmix } from "./pcm.js";

export const MOTION_RATE = 10;
const MOTION_W = 192;
const MOTION_H = 108;
/** 한 점이 이만큼(0~255, 제한 범위 Y) 넘게 바뀌어야 바뀐 것으로 센다 — desktop media.cjs MOTION_PIXEL */
const MOTION_PIXEL = 12;

export const makeCanvas = (width, height) => {
  if (typeof OffscreenCanvas === "function") return new OffscreenCanvas(width, height);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
};

/**
 * 풀어 낸 장면을 보이는 모습(회전 반영)으로 그린다. (dx, dy, dw, dh)는 돌린 뒤의 자리.
 * @param {number} clockwise 시계 방향으로 돌릴 각도 (0·90·180·270)
 */
export const drawFrame = (ctx, frame, clockwise, dx, dy, dw, dh) => {
  if (!clockwise) {
    ctx.drawImage(frame, dx, dy, dw, dh);
    return;
  }
  ctx.save();
  ctx.translate(dx + dw / 2, dy + dh / 2);
  ctx.rotate((clockwise * Math.PI) / 180);
  const sideways = clockwise % 180 === 90;
  const w = sideways ? dh : dw;
  const h = sideways ? dw : dh;
  ctx.drawImage(frame, -w / 2, -h / 2, w, h);
  ctx.restore();
};

/** 소리 크기: 10ms마다 dBFS (Int8 바이트, 소리가 없으면 빈 자료) */
export const measureLevels = async (source, { signal, onProgress } = {}) => {
  if (!source.audio) return new Uint8Array(0);
  let meter = null;
  const aligner = createAligner(0, (channels) => meter.add(downmix(channels)));
  await decodeAudio(source, {
    signal,
    onProgress,
    onData: async (channels, rate, t) => {
      meter ||= createLevelMeter(rate);
      await aligner.add(channels, rate, t);
    },
  });
  if (!meter) return new Uint8Array(0);
  const levels = meter.finish();
  return new Uint8Array(levels.buffer, levels.byteOffset, levels.byteLength);
};

const jpegBlob = async (canvas, quality = 0.75) =>
  canvas.convertToBlob ? canvas.convertToBlob({ type: "image/jpeg", quality }) : new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));

/**
 * 타임라인 그림: interval초마다 한 장 (높이 72px JPEG, blob: 주소). 열쇠 장면만 풀어 빠르게 만든다.
 * @returns {Promise<{ interval: number, count: number, urls: string[] }>}
 */
export const makeThumbnails = async (source, info, { signal } = {}) => {
  if (!source.video) return { interval: 1, count: 0, urls: [] };
  const interval = Math.min(20, Math.max(1, Math.ceil(info.duration / 240)));
  const count = Math.max(1, Math.ceil(info.duration / interval));
  const height = 72;
  const width = Math.max(2, Math.round((height * info.width) / Math.max(1, info.height)));
  const canvas = makeCanvas(width, height);
  const ctx = canvas.getContext("2d");
  const urls = new Array(count).fill(null);
  // 칸마다 그 칸 시작보다 앞의 가장 가까운 열쇠 장면 (영상이 시작하는 칸은 첫 장면)
  const keys = [];
  await decodeVideo(source, {
    keyOnly: true,
    signal,
    onFrame: async (frame, t) => {
      try {
        ctx.fillStyle = "#000";
        ctx.fillRect(0, 0, width, height);
        drawFrame(ctx, frame, source.video.clockwise, 0, 0, width, height);
      } finally {
        frame.close();
      }
      keys.push({ t, blob: await jpegBlob(canvas, 0.7) });
    },
  });
  keys.sort((a, b) => a.t - b.t);
  let k = 0;
  let last = null;
  for (let i = 0; i < count; i += 1) {
    while (k < keys.length && keys[k].t <= i * interval + interval / 2) {
      last = keys[k];
      k += 1;
    }
    const pick = last || keys[0];
    if (!pick) break;
    pick.url ||= URL.createObjectURL(pick.blob);
    urls[i] = pick.url;
  }
  const filled = urls.filter(Boolean).length;
  return { interval, count: filled, urls: urls.slice(0, filled) };
};

/**
 * 화면 움직임: 0.1초마다 [앞 장면과 견주어 바뀐 점의 비율(만분율), 평균 밝기(제한 범위 Y의 10배)] Uint16 두 개씩 (desktop media.cjs motion과 같다).
 * 모든 장면을 풀어야 해서 무겁다 (멈춘 화면을 찾을 때만 한다).
 */
export const measureMotion = async (source, { signal, onProgress } = {}) => {
  if (!source.video) return new Uint8Array(0);
  const canvas = makeCanvas(MOTION_W, MOTION_H);
  // willReadFrequently를 쓰지 않는다: 그러면 캔버스가 CPU에 있어 4K 장면을 통째로 읽어 와야 한다. 그래픽 카드에서 작게 줄인 뒤 작은 그림만 읽는다
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  const size = MOTION_W * MOTION_H;
  const out = [];
  let previous = null;
  let held = null;
  let heldEnd = 0;
  let next = 0;
  const sample = () => {
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, MOTION_W, MOTION_H);
    drawFrame(ctx, held, source.video.clockwise, 0, 0, MOTION_W, MOTION_H);
    const rgba = ctx.getImageData(0, 0, MOTION_W, MOTION_H).data;
    const gray = new Uint8Array(size);
    let sum = 0;
    let changed = 0;
    for (let i = 0; i < size; i += 1) {
      // BT.709 밝기 → 제한 범위 Y (16~235): ffmpeg format=gray가 yuv420p에서 Y를 그대로 쓰는 것과 맞춘다
      const y = 16 + (219 * (0.2126 * rgba[4 * i] + 0.7152 * rgba[4 * i + 1] + 0.0722 * rgba[4 * i + 2])) / 255;
      const value = Math.round(y);
      gray[i] = value;
      sum += value;
      if (previous && Math.abs(value - previous[i]) > MOTION_PIXEL) changed += 1;
    }
    out.push(Math.round((changed / size) * 10000), Math.round((sum / size) * 10));
    previous = gray;
  };
  await decodeVideo(source, {
    signal,
    onProgress,
    onFrame: async (frame, t) => {
      // ffmpeg fps=10처럼: k번째 칸(k/10초)은 보이는 시간이 그 칸에 가장 가까운 장면 (k/10 ± 0.05초). 반 칸 어긋나면 움직임이 0.1초씩 밀린다
      if (held) {
        while ((next + 0.5) / MOTION_RATE <= t + 1e-4) {
          sample();
          next += 1;
        }
        held.close();
      }
      held = frame;
      heldEnd = t + (frame.duration ? frame.duration / 1e6 : 0.0333);
    },
  });
  if (held) {
    while (next < Math.round(heldEnd * MOTION_RATE)) {
      sample();
      next += 1;
    }
    held.close();
  }
  const words = Uint16Array.from(out);
  return new Uint8Array(words.buffer);
};

/**
 * 화면에 보일 크기 (첫 열쇠 장면을 풀어 디코더가 알려 주는 크기, 회전 반영). MP4 머리(tkhd)의 크기는 잘라 낸 줄(SPS crop)을
 * 모를 때가 있어(맥 화면 기록: 머리 1079, 실제 1078) ffmpeg와 같은 값을 얻으려고 한다. 풀지 못하면 null.
 */
export const measureDisplaySize = async (source) => {
  if (!source.video) return null;
  let size = null;
  try {
    await decodeVideo(source, {
      from: 0,
      to: 0,
      keyOnly: true,
      onFrame: (frame) => {
        if (!size) size = { width: frame.displayWidth, height: frame.displayHeight };
        frame.close();
      },
    });
  } catch {
    return null;
  }
  if (!size) return null;
  return source.video.clockwise % 180 === 90 ? { width: size.height, height: size.width } : size;
};

/** 장면 하나 (JPEG 바이트, width 픽셀 너비). turn: 시계 방향으로 더 돌릴 각도, width는 돌린 뒤의 너비 */
export const grabFrame = async (source, info, time, width = 960, turn = 0) => {
  if (!source.video) throw new Error("영상이 없어요.");
  const w = Math.round(width / 2) * 2;
  const ratio = turn % 180 === 90 ? info.width / Math.max(1, info.height) : info.height / Math.max(1, info.width);
  const h = Math.max(2, Math.round((w * ratio) / 2) * 2);
  const canvas = makeCanvas(w, h);
  const ctx = canvas.getContext("2d");
  let best = null;
  await decodeVideo(source, {
    from: time,
    to: time + 0.05,
    onFrame: (frame, t) => {
      if (t <= time + 1e-3 || !best) {
        best?.close();
        best = frame;
      } else frame.close();
    },
  });
  if (!best) throw new Error("장면을 뽑지 못했어요.");
  try {
    drawFrame(ctx, best, (source.video.clockwise + turn) % 360, 0, 0, w, h);
  } finally {
    best.close();
  }
  return new Uint8Array(await (await jpegBlob(canvas, 0.85)).arrayBuffer());
};

/** 브라우저 안 음성 인식에 넣을 소리: 16kHz 한 채널 */
export const extractSpeechAudio = async (source, { signal, onProgress, resamplerFor } = {}) => {
  const parts = [];
  let length = 0;
  let resampler = null;
  const aligner = createAligner(0, (channels) => {
    const mono = resampler.push([downmix(channels)])[0];
    parts.push(mono);
    length += mono.length;
  });
  await decodeAudio(source, {
    signal,
    onProgress,
    onData: async (channels, rate, t) => {
      resampler ||= resamplerFor(rate, 16000, 1);
      await aligner.add(channels, rate, t);
    },
  });
  if (resampler) {
    const tail = resampler.flush()[0];
    parts.push(tail);
    length += tail.length;
  }
  const audio = new Float32Array(length);
  let at = 0;
  for (const part of parts) {
    audio.set(part, at);
    at += part.length;
  }
  return audio;
};
