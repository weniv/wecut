// 브라우저 안에서 MP4·MOV 읽기 (mp4box.js, BSD-3-Clause). 영상 파일은 내 컴퓨터에서만 읽고 어디에도 보내지 않는다.
//
// 파일 앞부분부터 상자(box)를 읽어 moov(영상 정보·장면 목록)를 찾는다. 큰 mdat(장면 자료)는 건너뛰므로 moov가 파일 끝에 있어도
// 몇 MB만 읽는다. 장면 자료는 필요할 때 장면 목록의 자리(offset·size)로 File.slice해서 읽는다.
// 시간은 모두 "보이는 시간"(초)이다: 편집 목록(elst)의 시작 밀림(AAC 앞 무음·B 장면 지연)을 빼고, 빈 편집(지연)은 더한다.
import { createFile, DataStream, Log, MP4BoxBuffer } from "mp4box";

// 모르는 상자(©swr 등 휴대폰·편집 프로그램이 넣는 이름표)를 알리는 글은 끈다 (mp4box.js는 이것도 오류로 적는다)
Log.setLogLevel(Log.error);
const logError = Log.error.bind(Log);
Log.error = (module, message, ...rest) => {
  if (module === "BoxParser" && /^Invalid box type/.test(String(message))) return;
  logError(module, message, ...rest);
};

export class MediaReadError extends Error {
  constructor(message, code = "MEDIA") {
    super(message);
    this.code = code;
  }
}

const READ_CHUNK = 4 * 1024 * 1024;

/** 이 확장자만 브라우저에서 연다 (MP4 계열). 그 밖(mkv·webm·avi…)은 PC 설치형에서 */
export const BROWSER_EXTENSIONS = ["mp4", "mov", "m4v", "3gp"];
export const canReadInBrowser = (name) => BROWSER_EXTENSIONS.includes(String(name).split(".").pop().toLowerCase());

/**
 * 초당 장면 수: 평균(장면 수/길이)과 가장 흔한 장면 간격(tbr). 화면 녹화는 화면이 그대로면 장면을 적지 않아 평균이 낮다
 * (desktop/main/media.cjs parseProbe와 같은 규칙: tbr이 60 이하이고 평균보다 10% 넘게 크면 tbr).
 */
export const pickFps = (average, tbr) => (average && tbr && tbr <= 60 && tbr > average * 1.1 ? tbr : average || tbr || 0);

/** 가장 흔한 장면 간격 → 초당 장면 수 */
export const commonRate = (durations, timescale) => {
  const counts = new Map();
  for (const value of durations) if (value > 0) counts.set(value, (counts.get(value) || 0) + 1);
  let best = 0;
  let bestCount = 0;
  for (const [value, count] of counts) if (count > bestCount) [best, bestCount] = [value, count];
  return best ? Math.round((timescale / best) * 100) / 100 : 0;
};

/**
 * 변환 행렬(tkhd)의 회전 → ffmpeg가 말하는 회전(시계 반대 방향 +, 세로 휴대폰은 -90)과 화면에 보일 때 시계 방향으로 돌릴 각도
 * @param {number[]} matrix [a, b, u, c, d, v, x, y, w] (16.16 고정 소수)
 */
export const rotationOf = (matrix) => {
  if (!matrix || matrix.length < 5) return { rotation: 0, clockwise: 0 };
  const a = matrix[0] / 65536;
  const b = matrix[1] / 65536;
  const angle = Math.round((Math.atan2(b, a) * 180) / Math.PI / 90) * 90;
  const clockwise = ((angle % 360) + 360) % 360;
  const rotation = { 0: 0, 90: -90, 180: 180, 270: 90 }[clockwise];
  return { rotation, clockwise };
};

/**
 * 편집 목록 → 장면 시간을 보이는 시간으로 바꾸는 값: shown = (cts - mediaStart) / timescale + delay
 * @param {{ segment_duration: number, media_time: number }[]} edits
 */
export const editShift = (edits, movieTimescale) => {
  let delay = 0;
  let mediaStart = 0;
  for (const edit of edits || []) {
    if (edit.media_time === -1 || edit.media_time === 0xffffffff) {
      delay += edit.segment_duration / (movieTimescale || 1);
      continue;
    }
    mediaStart = edit.media_time;
    break;
  }
  return { delay, mediaStart };
};

/** 디코더 설명(avcC·hvcC·vpcC·av1C 상자 내용, 앞 8바이트 머리 빼고) */
const videoDescription = (entry) => {
  const box = entry.avcC || entry.hvcC || entry.vpcC || entry.av1C;
  if (!box) return undefined;
  const stream = new DataStream(undefined, 0, DataStream.BIG_ENDIAN);
  box.write(stream);
  return new Uint8Array(stream.buffer, 8);
};

/** AAC 디코더 설명 (esds의 DecoderSpecificInfo) */
const audioDescription = (entry) => {
  // QuickTime(.mov)는 esds가 wave 상자 안에 있다
  const esds = entry.esds || entry.wave?.esds;
  const descriptor = esds?.esd?.descs?.[0]?.descs?.[0];
  return descriptor?.data ? new Uint8Array(descriptor.data) : undefined;
};

/** ffmpeg가 부르는 이름으로 (desktop probe와 같게) */
const CODEC_NAMES = { avc1: "h264", avc3: "h264", hvc1: "hevc", hev1: "hevc", vp09: "vp9", av01: "av1", mp4a: "aac", Opus: "opus", opus: "opus" };

const readSlice = async (file, start, end) => new Uint8Array(await file.slice(start, end).arrayBuffer());

/**
 * 파일을 열어 영상 정보와 장면 목록을 읽는다
 * @param {Blob & { name?: string, lastModified?: number }} file
 * @returns {Promise<Mp4Source>}
 */
export const openMp4 = async (file) => {
  const iso = createFile();
  let movie = null;
  let failure = null;
  iso.onReady = (info) => (movie = info);
  iso.onError = (module, message) => (failure = `${module}: ${message}`);
  let position = 0;
  let reads = 0;
  while (!movie && !failure && position < file.size && reads < 4096) {
    const end = Math.min(file.size, position + READ_CHUNK);
    const buffer = MP4BoxBuffer.fromArrayBuffer((await readSlice(file, position, end)).buffer, position);
    const next = iso.appendBuffer(buffer, end >= file.size);
    reads += 1;
    position = next > position ? next : end;
  }
  if (!movie) {
    iso.flush();
    if (!movie) throw new MediaReadError(`MP4·MOV 형식이 아니거나 망가진 파일이에요.${failure ? ` (${failure})` : ""}`, "NOT_MP4");
  }
  return new Mp4Source(file, iso, movie);
};

export class Mp4Source {
  constructor(file, iso, movie) {
    this.file = file;
    this.iso = iso;
    this.movie = movie;
    this.video = this.#track(movie.videoTracks?.[0]);
    this.audio = this.#track(movie.audioTracks?.[0]);
    if (!this.video && !this.audio) throw new MediaReadError("영상이나 소리가 들어 있지 않은 파일이에요.", "NOT_MEDIA");
  }

  #track(track) {
    if (!track) return null;
    const trak = this.iso.getTrackById(track.id);
    const samples = trak?.samples || [];
    if (!samples.length) return null;
    const entry = trak.mdia.minf.stbl.stsd.entries[0];
    const { delay, mediaStart } = editShift(track.edits, this.movie.timescale);
    const timescale = track.timescale;
    const shown = (sample) => (sample.cts - mediaStart) / timescale + delay;
    const out = { id: track.id, codec: track.codec, timescale, samples, shown, entry };
    if (track.video || track.type === "video" || entry.avcC || entry.hvcC) {
      out.kind = "video";
      out.codedWidth = entry.width || track.video?.width || track.track_width;
      out.codedHeight = entry.height || track.video?.height || track.track_height;
      out.description = videoDescription(entry);
      Object.assign(out, rotationOf(track.matrix));
      // 화면에 보일 크기: 픽셀 비율(pasp)을 반영한 트랙 크기 (없으면 부호화 크기)
      const width = Math.round(track.track_width) || out.codedWidth;
      const height = Math.round(track.track_height) || out.codedHeight;
      out.displayWidth = width;
      out.displayHeight = height;
      const durations = [];
      for (let i = 1; i < Math.min(samples.length, 5000); i += 1) durations.push(samples[i].dts - samples[i - 1].dts);
      out.tbr = commonRate(durations, timescale);
    } else {
      out.kind = "audio";
      out.sampleRate = entry.samplerate || track.audio?.sample_rate || 48000;
      out.channels = entry.channel_count || track.audio?.channel_count || 2;
      out.description = audioDescription(entry);
    }
    return out;
  }

  /** desktop/main/media.cjs probe와 같은 모양의 영상 정보 */
  info() {
    const { video, audio } = this;
    const lengthOf = (track) => {
      if (!track) return 0;
      const last = track.samples.reduce((max, sample) => Math.max(max, track.shown(sample) + sample.duration / track.timescale), 0);
      return last;
    };
    const duration = Math.max(this.movie.duration / (this.movie.timescale || 1) || 0, 0) || Math.max(lengthOf(video), lengthOf(audio));
    const info = { duration: Math.round(duration * 1000) / 1000, width: 0, height: 0, fps: 0, rotation: 0, hasVideo: !!video, hasAudio: !!audio, videoCodec: "", audioCodec: "", sampleRate: 0 };
    if (video) {
      const length = lengthOf(video) - video.shown(video.samples[0]);
      const average = length > 0 ? Math.round((video.samples.length / length) * 100) / 100 : 0;
      info.fps = pickFps(average, video.tbr);
      info.videoCodec = CODEC_NAMES[video.codec.split(".")[0]] || video.codec.split(".")[0];
      info.rotation = video.rotation;
      const [w, h] = [video.displayWidth, video.displayHeight];
      [info.width, info.height] = video.clockwise % 180 === 90 ? [h, w] : [w, h];
    }
    if (audio) {
      info.audioCodec = CODEC_NAMES[audio.codec.split(".")[0]] || audio.codec.split(".")[0];
      info.sampleRate = audio.sampleRate;
    }
    return info;
  }

  /** 장면 자료 읽기: [first, last] 번째 장면을 한 번에 (붙어 있는 것끼리 묶어 읽는다) */
  async readSamples(track, first, last) {
    const out = [];
    let index = first;
    while (index <= last) {
      const start = track.samples[index].offset;
      let end = start + track.samples[index].size;
      let stop = index;
      while (stop + 1 <= last && track.samples[stop + 1].offset === end && end - start < READ_CHUNK) {
        stop += 1;
        end += track.samples[stop].size;
      }
      const bytes = await readSlice(this.file, start, end);
      for (let i = index; i <= stop; i += 1) {
        const sample = track.samples[i];
        out.push({ sample, data: bytes.subarray(sample.offset - start, sample.offset - start + sample.size) });
      }
      index = stop + 1;
    }
    return out;
  }

  /** 보이는 시간 t 앞의 가장 가까운 열쇠 장면 번호 (디코딩 차례) */
  keyIndexBefore(track, t) {
    let best = 0;
    for (let i = 0; i < track.samples.length; i += 1) {
      const sample = track.samples[i];
      if (sample.is_sync && track.shown(sample) <= t + 1e-6) best = i;
      if (track.shown(sample) > t + 2) break;
    }
    return best;
  }
}
