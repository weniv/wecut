// 웹판의 브라우저 안 영상 처리(web/client/local) 중 Node에서도 도는 부분: MP4 읽기(ffmpeg와 같은 정보), 표본 수 바꾸기,
// 소리 크기 재기(BS.1770, ffmpeg ebur128과 견줌)·리미터, 내보내기 계획, B 장면 디코딩 시간, 음성 인식 결과 바꾸기.
// 브라우저에서만 되는 부분(WebCodecs 풀기·만들기)은 scripts/web-privacy.mjs가 세 브라우저에서 본다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { commonRate, editShift, openMp4, pickFps, rotationOf } from "../web/client/local/mp4.js";
import { createAligner, createLevelMeter, downmix, Resampler } from "../web/client/local/pcm.js";
import { createLimiter, createLoudnessMeter, loudnessGain } from "../web/client/local/loudness.js";
import { aacAudioSpecificConfig, avcCodecFor, planRuns, signedCompositionOffsets, withDecodeTimes } from "../web/client/local/exporter.js";
import { chunksToWhisperJson } from "../web/client/local/stt.js";
import { parseWhisper } from "../desktop/video/transcript.js";
import { createProject } from "../desktop/video/project.js";
import { cutOutputRanges, setAudio } from "../desktop/video/timeline.js";
import { buildExportPlan, snapToFrames } from "../desktop/video/exportPlan.js";
import { videoInfo } from "./helpers.mjs";

const require = createRequire(import.meta.url);
const media = require("../desktop/main/media.cjs");

const haveFfmpeg = () => {
  try {
    media.ffmpegPath();
    return true;
  } catch {
    return false;
  }
};

const sine = (rate, seconds, frequency, amplitude = 0.5) => Float32Array.from({ length: Math.round(rate * seconds) }, (_, i) => amplitude * Math.sin((2 * Math.PI * frequency * i) / rate));

test("MP4 읽기: ffmpeg와 같은 길이·크기·초당 장면·회전·소리 (moov가 끝에 있어도, MOV, 편집 목록)", async (t) => {
  if (!haveFfmpeg()) return t.skip("ffmpeg 없음");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wnv-local-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const plain = path.join(dir, "a.mp4");
  let made = await media.run(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30", "-f", "lavfi", "-i", "sine=440:sample_rate=44100", "-t", "4", "-c:v", "libx264", "-bf", "2", "-pix_fmt", "yuv420p", "-c:a", "aac", plain]);
  assert.equal(made.code, 0, made.stderr);
  const rotated = path.join(dir, "세로.mov");
  made = await media.run(["-v", "error", "-y", "-display_rotation", "-90", "-i", plain, "-c", "copy", rotated]);
  assert.equal(made.code, 0, made.stderr);
  const silent = path.join(dir, "소리없음.mp4");
  made = await media.run(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=160x90:rate=25", "-t", "2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart", silent]);
  assert.equal(made.code, 0, made.stderr);
  for (const file of [plain, rotated, silent]) {
    const source = await openMp4(new Blob([fs.readFileSync(file)])).catch((error) => {
      throw new Error(`${path.basename(file)}: ${error.message}`);
    });
    const ours = source.info();
    const theirs = await media.probe(file);
    for (const key of ["width", "height", "fps", "hasVideo", "hasAudio", "videoCodec"]) assert.equal(ours[key], theirs[key], `${path.basename(file)} ${key}: ${ours[key]} / ffmpeg ${theirs[key]}`);
    assert.equal(ours.rotation, theirs.rotation, `${path.basename(file)} 회전`);
    assert.ok(Math.abs(ours.duration - theirs.duration) < 0.05, `${path.basename(file)} 길이 ${ours.duration} / ${theirs.duration}`);
    if (source.audio) {
      // AAC 앞 무음(1024표본)은 편집 목록으로 보이는 시간 0 앞에 있다
      assert.ok(source.audio.shown(source.audio.samples[0]) < 0, "AAC 앞 무음은 0초 앞");
      assert.ok(source.audio.description?.length >= 2, "AAC 설명 (MOV는 wave 상자 안)");
    }
    assert.ok(source.video.description?.length > 10, "H.264 설명 (avcC)");
    // 장면 자료는 파일에서 바로 (H.264 길이 머리)
    const [first] = await source.readSamples(source.video, 0, 0);
    assert.equal(first.data.length, first.sample.size);
  }
  // 영상이 아닌 파일
  await assert.rejects(() => openMp4(new Blob([new Uint8Array(1000)])), /MP4·MOV 형식이 아니거나/);
});

test("MP4 읽기 규칙: 화면 녹화(VFR)의 초당 장면, 회전 행렬, 편집 목록의 밀림·지연", () => {
  assert.equal(pickFps(19.95, 30), 30);
  assert.equal(pickFps(29.97, 29.97), 29.97);
  assert.equal(pickFps(29.5, 90), 29.5);
  assert.equal(commonRate([1000, 1000, 2000, 1000], 30000), 30);
  assert.deepEqual(rotationOf([0, 65536, 0, -65536, 0, 0, 0, 0, 1073741824]), { rotation: -90, clockwise: 90 });
  assert.deepEqual(rotationOf([0, -65536, 0, 65536, 0, 0, 0, 0, 1073741824]), { rotation: 90, clockwise: 270 });
  assert.deepEqual(rotationOf([-65536, 0, 0, 0, -65536, 0, 0, 0, 1073741824]), { rotation: 180, clockwise: 180 });
  assert.deepEqual(editShift([{ segment_duration: 1000, media_time: 2048 }], 1000), { delay: 0, mediaStart: 2048 });
  assert.deepEqual(editShift([{ segment_duration: 500, media_time: -1 }, { segment_duration: 1000, media_time: 0 }], 1000), { delay: 0.5, mediaStart: 0 });
});

test("표본 수 바꾸기: 44.1kHz → 48kHz·16kHz에서 소리 높이·크기가 그대로이고, 조각으로 넣어도 한 번에 넣은 것과 같다", () => {
  const input = sine(44100, 1, 1000);
  for (const to of [48000, 16000]) {
    const whole = new Resampler(44100, to, 1);
    const once = [...whole.push([input])[0], ...whole.flush()[0]];
    const parts = new Resampler(44100, to, 1);
    const pieces = [];
    for (let i = 0; i < input.length; i += 997) pieces.push(...parts.push([input.subarray(i, i + 997)])[0]);
    pieces.push(...parts.flush()[0]);
    assert.equal(pieces.length, once.length);
    for (let i = 0; i < once.length; i += 1) assert.ok(Math.abs(pieces[i] - once[i]) < 1e-5);
    assert.ok(Math.abs(once.length - to) <= 20, `${to}: ${once.length}표본`);
    // 가운데 부분: 같은 사인파 (시간이 밀리지 않는다)
    let error = 0;
    for (let i = 1000; i < to - 1000; i += 1) error = Math.max(error, Math.abs(once[i] - 0.5 * Math.sin((2 * Math.PI * 1000 * i) / to)));
    assert.ok(error < 0.01, `${to}: 최대 차이 ${error}`);
  }
  // 같은 비율은 그대로
  const same = new Resampler(48000, 48000, 2);
  const stereo = [sine(48000, 0.1, 440), sine(48000, 0.1, 880)];
  assert.equal(same.push(stereo), stereo);
  // 넘치는 고음은 걸러진다 (48k의 20kHz → 16k에서는 사라진다)
  const high = new Resampler(48000, 16000, 1);
  const out = [...high.push([sine(48000, 0.5, 20000)])[0], ...high.flush()[0]];
  assert.ok(Math.max(...out.slice(100, -100).map(Math.abs)) < 0.02);
});

test("소리 잇기·크기: 빈틈은 0으로, 겹친 곳은 버리고, 10ms마다 dB (desktop levels와 같은 값)", async () => {
  const chunks = [];
  const aligner = createAligner(1, (channels) => chunks.push(channels[0]));
  await aligner.add([new Float32Array(100).fill(0.5)], 1000, 1.0);
  await aligner.add([new Float32Array(100).fill(0.25)], 1000, 1.15); // 50표본 빈틈
  await aligner.add([new Float32Array(100).fill(0.75)], 1000, 1.2); // 50표본 겹침
  assert.deepEqual(chunks.map((chunk) => [chunk.length, chunk[0]]), [[100, 0.5], [50, 0], [100, 0.25], [50, 0.75]]);
  assert.equal(aligner.position, 300);
  const meter = createLevelMeter(48000);
  meter.add(downmix([new Float32Array(4800).fill(0.1), new Float32Array(4800).fill(0.1)]));
  meter.add(new Float32Array(960));
  const levels = meter.finish();
  assert.deepEqual([...levels], [...Array(10).fill(-20), -100, -100]);
});

test("소리 크기 재기(BS.1770): ffmpeg ebur128과 0.3 LU 안에서 같고, 이득을 주면 목표에 맞는다", async (t) => {
  // 1kHz 두 채널, 진폭 0.1 (-20 dBFS): 이론값 -20 LUFS 근처
  const meter = createLoudnessMeter(48000, 2);
  meter.add([sine(48000, 5, 1000, 0.1), sine(48000, 5, 1000, 0.1)]);
  const { integrated, peak } = meter.result();
  assert.ok(Math.abs(integrated - -20) < 0.3, `${integrated}`);
  assert.ok(Math.abs(peak - -20) < 0.1);
  assert.equal(loudnessGain(integrated, -14).toFixed(1), (-14 - integrated).toFixed(1));
  assert.equal(loudnessGain(-Infinity), 0);
  if (!haveFfmpeg()) return;
  // 말소리처럼 크기가 오르내리는 소리: ffmpeg와 견준다
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wnv-loud-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "speechy.wav");
  const made = await media.run(["-v", "error", "-y", "-f", "lavfi", "-i", "aevalsrc='0.3*sin(2*PI*220*t)*(0.5+0.5*sin(2*PI*1.3*t))*lt(mod(t\\,2)\\,1.4)+0.05*sin(2*PI*3000*t)':s=48000:c=stereo", "-t", "8", "-c:a", "pcm_f32le", file]);
  assert.equal(made.code, 0, made.stderr);
  const { stdout } = await media.run(["-v", "error", "-i", file, "-f", "f32le", "-"]);
  const all = new Float32Array(stdout.buffer, stdout.byteOffset, stdout.length / 4);
  const left = new Float32Array(all.length / 2);
  const right = new Float32Array(all.length / 2);
  for (let i = 0; i < left.length; i += 1) {
    left[i] = all[2 * i];
    right[i] = all[2 * i + 1];
  }
  const ours = createLoudnessMeter(48000, 2);
  for (let i = 0; i < left.length; i += 4800) ours.add([left.subarray(i, i + 4800), right.subarray(i, i + 4800)]);
  const { stderr } = await media.run(["-hide_banner", "-i", file, "-af", "ebur128", "-f", "null", "-"]);
  const ffmpeg = Number((stderr.match(/I:\s+(-?[\d.]+) LUFS/g) || []).pop().match(/-?[\d.]+/)[0]);
  assert.ok(Math.abs(ours.result().integrated - ffmpeg) < 0.3, `우리 ${ours.result().integrated.toFixed(2)} / ffmpeg ${ffmpeg}`);
});

test("리미터: 이득을 준 뒤 -1.5 dBFS를 넘지 않고, 길이·시간은 그대로, 조용한 곳은 건드리지 않는다", () => {
  const limiter = createLimiter({ ceilingDb: -1.5, gainDb: 12, sampleRate: 48000, channels: 2 });
  const quiet = sine(48000, 0.5, 440, 0.05); // +12dB → 0.2, 그대로
  const loud = sine(48000, 0.5, 440, 0.5); // +12dB → 2.0, 눌러야 한다
  const input = new Float32Array(quiet.length + loud.length);
  input.set(quiet);
  input.set(loud, quiet.length);
  const out = [];
  for (let i = 0; i < input.length; i += 1000) out.push(...limiter.process([input.subarray(i, i + 1000), input.subarray(i, i + 1000)])[0]);
  out.push(...limiter.flush()[0]);
  assert.equal(out.length, input.length);
  const ceiling = 10 ** (-1.5 / 20);
  assert.ok(Math.max(...out.map(Math.abs)) <= ceiling + 1e-6);
  // 조용한 앞부분(0.1~0.3초)은 정확히 4배 (지연 없음)
  for (let i = 4800; i < 14400; i += 1) assert.ok(Math.abs(out[i] - quiet[i] * 10 ** (12 / 20)) < 1e-4, `${i}`);
});

test("내보내기 계획(웹): 장면 번호가 데스크톱 ffmpeg 계획과 같다 (묶음·구간·음량)", () => {
  let project = createProject(videoInfo({ duration: 60, fps: 30 }));
  project = cutOutputRanges(project, [{ start: 10.013, end: 12.5 }, { start: 30, end: 31.234 }]);
  project = setAudio(project, 0, 5, { gain: 6 });
  project = snapToFrames(project);
  const { runs, frames } = planRuns(project);
  const desktop = buildExportPlan({ project, output: "out.mp4" });
  assert.equal(frames, desktop.frames);
  assert.equal(runs.length, 1);
  const pick = runs[0].segments.map((segment) => `between(n\\,${segment.a}\\,${segment.b - 1})`).join("+");
  assert.ok(desktop.filter.includes(`select='${pick}'`), "같은 장면 번호를 고른다");
  assert.ok(Math.abs(runs[0].segments[0].gain - 10 ** (6 / 20)) < 1e-9);
  assert.equal(avcCodecFor(1920, 1080, 30), "avc1.640028");
  assert.equal(avcCodecFor(1920, 1080, 60), "avc1.64002a");
  assert.equal(avcCodecFor(3840, 2160, 30), "avc1.640033");
  assert.equal(avcCodecFor(3840, 2160, 60), "avc1.640034");
});

test("B 장면: 디코딩 차례 조각에 DTS를 매기고(첫 DTS = 첫 PTS), 음수 ctts는 version 1로", () => {
  // I P B B (보이는 시간 0 3 1 2)
  const chunks = [0, 3, 1, 2].map((n) => ({ chunk: { timestamp: n * 1000 }, meta: {} }));
  const out = withDecodeTimes(chunks);
  assert.deepEqual(out.map(({ timestamp, offset }) => [timestamp, timestamp - offset]), [[0, 0], [3000, 1000], [1000, 2000], [2000, 3000]]);
  // ctts 상자: moov > trak > mdia > minf > stbl > ctts (음수가 있으면 version 1)
  const box = (type, body) => {
    const out = new Uint8Array(8 + body.length);
    new DataView(out.buffer).setUint32(0, out.length);
    out.set([...type].map((ch) => ch.charCodeAt(0)), 4);
    out.set(body, 8);
    return out;
  };
  const ctts = new Uint8Array(4 + 4 + 8);
  const view = new DataView(ctts.buffer);
  view.setUint32(4, 1);
  view.setUint32(8, 2);
  view.setInt32(12, -1000);
  const file = box("moov", box("trak", box("mdia", box("minf", box("stbl", box("ctts", ctts))))));
  const patched = new Uint8Array(signedCompositionOffsets(file.slice().buffer));
  const at = patched.length - ctts.length;
  assert.equal(patched[at], 1, "version 1");
  assert.equal(new DataView(patched.buffer).getInt32(at + 12), -1000);
});

test("음성 인식(웹) 결과 → whisper.cpp 모양 → 대본 다듬기: 문장은 마침표·긴 쉼에서 나뉘고 낱말 시간은 그 낱말", () => {
  const chunks = [
    { text: " 안녕하세요.", timestamp: [0.2, 0.9] },
    { text: " 오늘은", timestamp: [1.0, 1.4] },
    { text: " 자막을", timestamp: [1.4, 1.9] },
    { text: " 만들어요", timestamp: [1.9, 2.5] },
    { text: " 다음", timestamp: [4.0, 4.4] },
    { text: " 문장", timestamp: [4.4, null] },
  ];
  const json = chunksToWhisperJson(chunks, 6);
  assert.deepEqual(json.transcription.map((item) => item.text.trim()), ["안녕하세요.", "오늘은 자막을 만들어요", "다음 문장"]);
  const segments = parseWhisper(json, { duration: 6 });
  assert.deepEqual(segments.map((segment) => segment.words.map((word) => word.w)), [["안녕하세요."], ["오늘은", "자막을", "만들어요"], ["다음", "문장"]]);
  assert.equal(segments[1].start, 1);
  assert.equal(segments[2].end, 4.8, "끝 시각이 없으면 0.4초");
  assert.ok(segments[1].words[1].s >= 1.2 && segments[1].words[1].e <= 2.2);
});

test("AAC 부호화 정보를 주지 않는 브라우저(Safari)를 위한 AudioSpecificConfig", () => {
  assert.deepEqual([...aacAudioSpecificConfig(48000, 2)], [0x11, 0x90]);
  assert.deepEqual([...aacAudioSpecificConfig(44100, 2)], [0x12, 0x10]);
  assert.throws(() => aacAudioSpecificConfig(12345, 2));
});
