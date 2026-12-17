// 브라우저 안에서 영상·소리 풀기 (WebCodecs VideoDecoder·AudioDecoder). 장면 자료는 mp4.js가 내 컴퓨터의 파일에서 읽는다.
import { MediaReadError } from "./mp4.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const checkAbort = (signal) => {
  if (signal?.aborted) throw new DOMException("취소했어요.", "AbortError");
};

/**
 * 디코더가 밀린 일을 줄일 때까지 기다린다. 기다리는 동안에도 나온 장면을 넘긴다: 그래픽 카드 디코더는 장면 그릇이 몇 개뿐이라
 * 나온 장면을 닫지 않으면 더 풀지 않는다(서로 기다리다 멈춘다).
 */
const backpressure = async (codec, queue, drain, { limit, keep }) => {
  while (codec.state === "configured" && (codec.decodeQueueSize > limit || queue.length > keep)) {
    if (queue.length) await drain();
    else await Promise.race([new Promise((resolve) => codec.addEventListener?.("dequeue", resolve, { once: true })), sleep(4)]);
  }
};

/** 끝까지 풀기 (flush): 그동안 나오는 장면도 계속 넘긴다 (안 그러면 장면 그릇이 차서 flush가 끝나지 않는다) */
const flushDraining = async (codec, drain) => {
  let done = false;
  let failure = null;
  const flushing = codec.flush().then(
    () => (done = true),
    (error) => {
      failure = error;
      done = true;
    }
  );
  while (!done) {
    await drain();
    await Promise.race([flushing, sleep(4)]);
  }
  await drain();
  if (failure) throw failure;
};

const CHUNK_BATCH = 120;

/**
 * 디코더에 넣는 시간에 더하는 값 (초). 편집 목록으로 앞부분을 건너뛰는 영상(맥 화면 기록 등)은 앞 표본의 보이는 시간이 음수인데,
 * Chromium의 AudioDecoder는 음수 시간을 0으로 바꾸고 그 뒤를 이어 세어 소리가 통째로 늦어진다(실제 맥 화면 기록에서 0.87초).
 * 그래서 늘 양수로 넣고 나온 뒤에 뺀다.
 */
export const TIME_BASE = 1000;
const toChunkTime = (seconds) => Math.round((seconds + TIME_BASE) * 1e6);
const fromChunkTime = (microseconds) => microseconds / 1e6 - TIME_BASE;

export const videoConfig = (track) => ({
  codec: track.codec,
  codedWidth: track.codedWidth,
  codedHeight: track.codedHeight,
  ...(track.description ? { description: track.description } : {}),
});

/** 이 브라우저가 이 영상을 풀 수 있는가 */
export const canDecodeVideo = async (track) => {
  if (typeof VideoDecoder === "undefined") return false;
  try {
    return !!(await VideoDecoder.isConfigSupported(videoConfig(track))).supported;
  } catch {
    return false;
  }
};

/**
 * 영상 장면을 보이는 시간 순서로 하나씩 넘긴다. onFrame(frame, t)는 frame을 다 쓰면 닫아야 한다(close).
 * @param {import("./mp4.js").Mp4Source} source
 * @param {{ from?: number, to?: number, keyOnly?: boolean, onFrame: (frame: VideoFrame, t: number) => Promise<void> | void, signal?: AbortSignal, onProgress?: (t: number) => void }} options
 *   keyOnly: 열쇠 장면만 푼다 (타임라인 그림처럼 대강 보면 될 때, 훨씬 빠르다)
 */
export const decodeVideo = async (source, { from = 0, to = Infinity, keyOnly = false, onFrame, signal, onProgress }) => {
  const track = source.video;
  if (!track) return;
  if (!(await canDecodeVideo(track))) throw new MediaReadError(`이 브라우저는 이 영상(${track.codec})을 풀지 못해요. PC 설치형 wecut에서는 열 수 있어요.`, "CODEC");
  const queue = [];
  let failure = null;
  const decoder = new VideoDecoder({ output: (frame) => queue.push(frame), error: (error) => (failure = error) });
  decoder.configure({ ...videoConfig(track), optimizeForLatency: false });
  const drain = async () => {
    while (queue.length) {
      const frame = queue.shift();
      const t = fromChunkTime(frame.timestamp);
      if (t < from - 0.5 || t > to + 0.5) {
        frame.close();
        continue;
      }
      await onFrame(frame, t);
    }
  };
  const samples = track.samples;
  let index = source.keyIndexBefore(track, from);
  try {
    while (index < samples.length) {
      checkAbort(signal);
      if (failure) throw failure;
      const last = Math.min(samples.length - 1, index + CHUNK_BATCH - 1);
      const batch = await source.readSamples(track, index, last);
      let stop = false;
      for (const { sample, data } of batch) {
        const shown = track.shown(sample);
        // B 장면이 있으면 보이는 차례가 디코딩 차례와 달라 조금 더 넣는다
        if (shown > to + 1.5 && sample.is_sync) {
          stop = true;
          break;
        }
        if (keyOnly && !sample.is_sync) continue;
        decoder.decode(new EncodedVideoChunk({ type: sample.is_sync ? "key" : "delta", timestamp: toChunkTime(shown), duration: Math.round((sample.duration / track.timescale) * 1e6), data }));
        await backpressure(decoder, queue, drain, { limit: 16, keep: 4 });
      }
      await drain();
      onProgress?.(track.shown(samples[last]));
      if (stop) break;
      index = last + 1;
    }
    if (failure) throw failure;
    await flushDraining(decoder, drain);
  } finally {
    for (const frame of queue) frame.close();
    if (decoder.state !== "closed") decoder.close();
  }
  if (failure) throw new MediaReadError(`영상을 풀지 못했어요: ${failure.message || failure}`, "DECODE");
};

const audioCodecOf = (track) => {
  const codec = track.codec;
  if (/^mp4a\.40/.test(codec)) return codec;
  if (/^mp4a\.6b$|^mp4a\.69$|^mp3$/i.test(codec)) return "mp3";
  if (/^opus$/i.test(codec)) return "opus";
  return codec;
};

export const audioConfig = (track) => ({
  codec: audioCodecOf(track),
  sampleRate: track.sampleRate,
  numberOfChannels: track.channels,
  ...(track.description ? { description: track.description } : {}),
});

export const canDecodeAudio = async (track) => {
  if (typeof AudioDecoder === "undefined") return false;
  try {
    return !!(await AudioDecoder.isConfigSupported(audioConfig(track))).supported;
  } catch {
    return false;
  }
};

/**
 * 소리를 풀어 보이는 시간 순서로 넘긴다: onData(channels: Float32Array[], sampleRate, t) — t는 첫 표본의 보이는 시간(초).
 * 0초보다 앞(AAC 앞 무음)과 to 뒤는 잘라 낸다.
 */
export const decodeAudio = async (source, { from = 0, to = Infinity, onData, signal, onProgress }) => {
  const track = source.audio;
  if (!track) return;
  if (!(await canDecodeAudio(track))) throw new MediaReadError(`이 브라우저는 이 소리(${track.codec})를 풀지 못해요. PC 설치형 wecut에서는 돼요.`, "CODEC");
  const queue = [];
  let failure = null;
  const decoder = new AudioDecoder({ output: (data) => queue.push(data), error: (error) => (failure = error) });
  decoder.configure(audioConfig(track));
  const drain = async () => {
    while (queue.length) {
      const data = queue.shift();
      try {
        const rate = data.sampleRate;
        let t = fromChunkTime(data.timestamp);
        let frames = data.numberOfFrames;
        const channels = [];
        for (let c = 0; c < data.numberOfChannels; c += 1) {
          const plane = new Float32Array(frames);
          data.copyTo(plane, { planeIndex: c, format: "f32-planar" });
          channels.push(plane);
        }
        let skip = 0;
        if (t < Math.max(0, from)) skip = Math.min(frames, Math.round((Math.max(0, from) - t) * rate));
        let keep = frames - skip;
        if (t + frames / rate > to) keep = Math.max(0, Math.round((to - t) * rate) - skip);
        if (keep > 0) await onData(skip || keep < frames ? channels.map((plane) => plane.subarray(skip, skip + keep)) : channels, rate, t + skip / rate);
      } finally {
        data.close();
      }
    }
  };
  const samples = track.samples;
  // 소리 표본은 모두 열쇠 표본이다: from 조금 앞부터 (AAC는 앞 표본이 있어야 첫 표본이 제대로 나온다)
  let index = 0;
  while (index < samples.length - 1 && track.shown(samples[index + 1]) < from - 0.2) index += 1;
  try {
    while (index < samples.length) {
      checkAbort(signal);
      if (failure) throw failure;
      const last = Math.min(samples.length - 1, index + CHUNK_BATCH * 4 - 1);
      const batch = await source.readSamples(track, index, last);
      let stop = false;
      for (const { sample, data } of batch) {
        const shown = track.shown(sample);
        if (shown > to + 0.2) {
          stop = true;
          break;
        }
        decoder.decode(new EncodedAudioChunk({ type: "key", timestamp: toChunkTime(shown), duration: Math.round((sample.duration / track.timescale) * 1e6), data }));
        await backpressure(decoder, queue, drain, { limit: 32, keep: 16 });
      }
      await drain();
      onProgress?.(track.shown(samples[last]));
      if (stop) break;
      index = last + 1;
    }
    if (failure) throw failure;
    await flushDraining(decoder, drain);
  } finally {
    for (const data of queue) data.close();
    if (decoder.state !== "closed") decoder.close();
  }
  if (failure) throw new MediaReadError(`소리를 풀지 못했어요: ${failure.message || failure}`, "DECODE");
};
