// 내보내기 계획: 프로젝트 → ffmpeg 인자와 필터 그래프 (한 번 실행으로 컷·음량·자막·캐릭터를 모두 입힌다).
//
// 원본에서 앞으로 이어지는 클립 묶음(run)마다 입력을 하나씩 연다(-ss로 그 부분만 읽는다). 영상은 초당 장면 수를 맞춘 뒤
// 남길 장면 번호만 고르고(select), 소리는 장면 하나 길이(48000/fps 표본)씩 묶어 같은 번호를 고른다(aselect).
// 그래서 컷이 수백 개여도 소리와 화면이 어긋나지 않는다. 음량은 장면 번호로 정한 배율이다(volume, eval=frame).
// 자막은 앱 화면이 그린 PNG를 시간표(ffconcat)로 이어 한 겹으로 얹고, 캐릭터·글자는 그림마다 한 겹씩 얹는다.
import { ffmpegDyExpr, fadeTimes } from "./overlays.js";
import { turnOf } from "./project.js";
import { EPS } from "./time.js";

export class ExportError extends Error {}

const SAMPLE_RATE = 48000;

/** 원본에서 앞으로 이어지는 클립 묶음 */
export const groupRuns = (clips) => {
  const runs = [];
  for (const clip of clips) {
    const run = runs.at(-1);
    if (run && run[0].media === clip.media && clip.in >= run.at(-1).out - EPS) run.push(clip);
    else runs.push([clip]);
  }
  return runs;
};

/**
 * 클립 경계를 결과 영상의 장면(1/fps초) 경계에 맞춘다. 내보내기는 장면 단위로 자르므로,
 * 자막·캐릭터 시간도 이렇게 맞춘 프로젝트로 계산해야 컷이 수백 개여도 영상과 어긋나지 않는다.
 */
export const snapToFrames = (project) => {
  const fps = project.output.fps;
  const snap = (value) => Math.round(value * fps) / fps;
  const clips = project.clips.map((clip) => ({ ...clip, in: snap(clip.in), out: snap(clip.out) })).filter((clip) => clip.out - clip.in > 1e-6);
  return { ...project, clips };
};

const gainFactor = (clip) => (clip.muted ? 0 : 10 ** ((clip.gain || 0) / 20));
const num = (value) => Number(value.toFixed(6)).toString();
/** ffconcat의 따옴표 글 (작은따옴표만 '\'' 로) */
const quote = (text) => `'${String(text).replace(/\\/g, "/").replace(/'/g, "'\\''")}'`;

/**
 * 그래픽 카드 인코더의 비트레이트 상한 (kbps). 품질 고정(cq) 방식은 상한이 없으면 큰 화면·잔무늬가 많은 화면(게임 녹화 등)에서
 * 파일이 지나치게 커진다 (3490×1842 50장에서 58Mbps). 화면 크기·초당 장면 수에 맞춰 점 하나당 비트로 막고, 작은 화면은 아래 값을 둔다.
 */
export const maxBitrate = (quality, { width, height, fps }) => {
  const bitsPerPixel = { high: 0.1, normal: 0.065, small: 0.035 }[quality] ?? 0.065;
  const floor = { high: 12000, normal: 8000, small: 4000 }[quality] ?? 8000;
  return Math.max(floor, Math.round((width * height * fps * bitsPerPixel) / 1000));
};

export const ENCODERS = {
  libx264: (quality) => ["-c:v", "libx264", "-preset", "medium", "-crf", String({ high: 18, normal: 21, small: 26 }[quality] ?? 21), "-pix_fmt", "yuv420p", "-profile:v", "high"],
  h264_nvenc: (quality, frame) => [
    ...["-c:v", "h264_nvenc", "-preset", "p5", "-rc", "vbr", "-cq", String({ high: 19, normal: 23, small: 28 }[quality] ?? 23), "-b:v", "0"],
    ...(frame ? ["-maxrate", `${maxBitrate(quality, frame)}k`, "-bufsize", `${maxBitrate(quality, frame) * 2}k`] : []),
    ...["-pix_fmt", "yuv420p"],
  ],
  h264_qsv: (quality) => ["-c:v", "h264_qsv", "-preset", "medium", "-global_quality", String({ high: 19, normal: 23, small: 28 }[quality] ?? 23), "-pix_fmt", "nv12"],
  h264_amf: (quality) => ["-c:v", "h264_amf", "-quality", "balanced", "-rc", "cqp", ...["-qp_i", "-qp_p"].flatMap((flag) => [flag, String({ high: 18, normal: 22, small: 27 }[quality] ?? 22)]), "-pix_fmt", "yuv420p"],
  h264_videotoolbox: (quality) => ["-c:v", "h264_videotoolbox", "-q:v", String({ high: 70, normal: 58, small: 45 }[quality] ?? 58), "-pix_fmt", "yuv420p"],
};

/** 원본을 시계 방향으로 돌리는 ffmpeg 필터 (뒤에 쉼표까지). desktop/main/media.cjs의 TURN_FILTERS와 같다 */
const TURN_FILTERS = { 90: "transpose=clock,", 180: "hflip,vflip,", 270: "transpose=cclock," };

/**
 * @param {{
 *   project: object,
 *   output: string,
 *   subtitleTrack?: string | null,              ffconcat 파일 (전체 화면 크기 PNG들)
 *   overlays?: { file: string, start: number, end: number, x: number, y: number, w: number, h: number, anim: string, flip?: boolean }[],
 *   encoder?: string, quality?: "high" | "normal" | "small",
 * }} options  overlays의 start·end는 출력 시간, x·y·w·h는 픽셀(가만히 있을 때 왼쪽 위)
 * @returns {{ args: string[], filter: string, duration: number, frames: number }}
 */
export const buildExportPlan = ({ project, output, subtitleTrack = null, overlays = [], encoder = "libx264", quality = "normal" }) => {
  const { width: W, height: H, fps } = project.output;
  if (!Number.isInteger(fps) || SAMPLE_RATE % fps) throw new ExportError(`초당 장면 수 ${fps}는 내보낼 수 없어요.`);
  if (!project.clips.length) throw new ExportError("타임라인이 비었어요.");
  const spf = SAMPLE_RATE / fps;
  const mediaOf = new Map(project.media.map((item) => [item.id, item]));
  const inputs = [];
  const graph = [];
  const streams = [];
  let frames = 0;

  groupRuns(project.clips).forEach((run, k) => {
    const media = mediaOf.get(run[0].media);
    if (!media) throw new ExportError(`원본 영상(${run[0].media})을 찾지 못했어요.`);
    const S = run[0].in;
    const E = run.at(-1).out;
    inputs.push("-ss", num(S), "-t", num(E - S + 0.5), "-i", media.path);
    const segments = run
      .map((clip) => ({ a: Math.round((clip.in - S) * fps), b: Math.round((clip.out - S) * fps), gain: gainFactor(clip) }))
      .filter((segment) => segment.b > segment.a);
    if (!segments.length) return;
    const count = segments.reduce((sum, segment) => sum + segment.b - segment.a, 0);
    frames += count;
    const pick = segments.map((segment) => `between(n\\,${segment.a}\\,${segment.b - 1})`).join("+");
    graph.push(
      `[${k}:v]fps=${fps}:start_time=0,select='${pick}',setpts=N/${fps}/TB,${TURN_FILTERS[turnOf(media)] || ""}scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,format=yuv420p[v${k}]`
    );
    if (media.hasAudio) {
      const needsGain = segments.some((segment) => Math.abs(segment.gain - 1) > 1e-6);
      const volume = needsGain ? `,volume='${segments.map((segment) => `between(n\\,${segment.a}\\,${segment.b - 1})*${num(segment.gain)}`).join("+")}':eval=frame` : "";
      graph.push(
        `[${k}:a]aresample=${SAMPLE_RATE}:async=1:first_pts=0,aformat=sample_fmts=fltp:channel_layouts=stereo,asetnsamples=n=${spf}:p=1${volume},aselect='${pick}',asetpts=N/SR/TB[a${k}]`
      );
    } else {
      graph.push(`anullsrc=channel_layout=stereo:sample_rate=${SAMPLE_RATE},atrim=end_sample=${count * spf},asetpts=N/SR/TB[a${k}]`);
    }
    streams.push(k);
  });
  if (!frames) throw new ExportError("내보낼 장면이 없어요.");

  let video;
  let audio;
  if (streams.length === 1) {
    video = `v${streams[0]}`;
    audio = `a${streams[0]}`;
  } else {
    graph.push(`${streams.map((k) => `[v${k}][a${k}]`).join("")}concat=n=${streams.length}:v=1:a=1[vcat][acat]`);
    video = "vcat";
    audio = "acat";
  }

  let inputIndex = inputs.filter((item) => item === "-i").length;

  overlays.forEach((item, index) => {
    const length = Math.max(1 / fps, item.end - item.start);
    inputs.push("-loop", "1", "-framerate", String(fps), "-t", num(length), "-i", item.file);
    const { fadeIn, fadeOut } = fadeTimes(item.anim, length);
    const chain = [`scale=${Math.max(2, Math.round(item.w))}:${Math.max(2, Math.round(item.h))}`, "format=rgba"];
    if (item.flip) chain.push("hflip");
    if (fadeIn > 0) chain.push(`fade=t=in:st=0:d=${num(fadeIn)}:alpha=1`);
    if (fadeOut > 0) chain.push(`fade=t=out:st=${num(length - fadeOut)}:d=${num(fadeOut)}:alpha=1`);
    chain.push(`setpts=PTS-STARTPTS+${num(item.start)}/TB`);
    graph.push(`[${inputIndex}:v]${chain.join(",")}[o${index}]`);
    const dy = ffmpegDyExpr(item.anim, item.start, H);
    const y = dy === "0" ? `${Math.round(item.y)}` : `'${Math.round(item.y)}+${dy.replace(/,/g, "\\,")}'`;
    graph.push(`[${video}][o${index}]overlay=x=${Math.round(item.x)}:y=${y}:eof_action=pass:format=auto${dy === "0" ? "" : ":eval=frame"}[vo${index}]`);
    video = `vo${index}`;
    inputIndex += 1;
  });

  // 자막은 캐릭터·글자 위에 얹는다 (미리보기 drawScene과 같은 차례: 캐릭터가 자막을 가리지 않게)
  if (subtitleTrack) {
    inputs.push("-f", "concat", "-safe", "0", "-i", subtitleTrack);
    graph.push(`[${inputIndex}:v]format=rgba[subs]`, `[${video}][subs]overlay=0:0:eof_action=pass:format=auto[vsub]`);
    video = "vsub";
    inputIndex += 1;
  }

  graph.push(`[${video}]format=yuv420p[vout]`);
  // 소리 있는 원본이 하나도 없으면(무음만) 고르게 맞출 것이 없다: loudnorm은 짧은 무음에서 NaN을 내 AAC 인코더가 멈춘다
  const audible = project.clips.some((clip) => mediaOf.get(clip.media)?.hasAudio);
  if (project.audio?.normalize && audible) graph.push(`[${audio}]loudnorm=I=${num(project.audio.target ?? -14)}:TP=-1.5:LRA=11,aresample=${SAMPLE_RATE}[aout]`);
  else graph.push(`[${audio}]anull[aout]`);

  const makeEncoder = ENCODERS[encoder] || ENCODERS.libx264;
  const args = [
    "-hide_banner",
    "-nostdin",
    "-y",
    ...inputs,
    "-filter_complex_script",
    "%FILTER%",
    "-map",
    "[vout]",
    "-map",
    "[aout]",
    ...makeEncoder(quality, { width: W, height: H, fps }),
    "-r",
    String(fps),
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    "-ar",
    String(SAMPLE_RATE),
    "-movflags",
    "+faststart",
    "-progress",
    "pipe:1",
    "-nostats",
    "-loglevel",
    "error",
    output,
  ];
  return { args, filter: graph.join(";\n"), duration: frames / fps, frames };
};

/**
 * 자막 장면 시간표(ffconcat). 빈 곳은 투명 그림, 자막 있는 곳은 그 그림.
 * @param {{ start: number, end: number, file: string }[]} frames 출력 시간 순
 * @param {string} blank 투명 그림 파일
 * @param {number} total 결과 영상 길이
 */
export const subtitleConcat = (frames, blank, total) => {
  const lines = ["ffconcat version 1.0"];
  const entry = (file, duration) => {
    lines.push(`file ${quote(file)}`, `duration ${num(Math.max(0.001, duration))}`);
  };
  let cursor = 0;
  for (const frame of frames) {
    if (frame.start > cursor + 0.0005) entry(blank, frame.start - cursor);
    entry(frame.file, frame.end - Math.max(frame.start, cursor));
    cursor = frame.end;
  }
  entry(blank, Math.max(0.04, total - cursor + 1));
  // 마지막 항목의 길이를 지키려면 같은 파일을 한 번 더 적는다 (concat 형식의 약속)
  lines.push(`file ${quote(blank)}`);
  return `${lines.join("\n")}\n`;
};
