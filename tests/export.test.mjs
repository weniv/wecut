// 내보내기 계획(exportPlan.js)과 프로젝트 파일(project.js). ffmpeg가 있으면 짧은 영상을 실제로 만들어 길이를 잰다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { buildExportPlan, groupRuns, subtitleConcat } from "../desktop/video/exportPlan.js";
import { runCommand } from "../desktop/video/commands.js";
import { addMedia, createProject, parseProject, serializeProject } from "../desktop/video/project.js";
import { cutOutputRanges, moveClip, setAudio, splitAt } from "../desktop/video/timeline.js";
import { project60, videoInfo } from "./helpers.mjs";

const require = createRequire(import.meta.url);
const media = require("../desktop/main/media.cjs");

test("클립 묶음: 원본에서 앞으로 이어지면 한 입력", () => {
  let project = cutOutputRanges(project60(), [{ start: 10, end: 12 }, { start: 30, end: 40 }]);
  assert.equal(groupRuns(project.clips).length, 1);
  project = moveClip(splitAt(project, 5), 1, 99);
  assert.equal(groupRuns(project.clips).length, 2, "순서를 바꾸면 두 묶음");
});

test("계획: 장면 번호로 고르고, 소리도 같은 번호, 음량은 장면 번호별 배율", () => {
  let project = cutOutputRanges(project60(), [{ start: 10, end: 12 }]);
  project = setAudio(project, 0, 5, { gain: 6 });
  const plan = buildExportPlan({ project, output: "out.mp4" });
  assert.equal(project.output.fps, 30);
  assert.equal(plan.frames, 58 * 30);
  assert.equal(plan.duration, 58);
  assert.match(plan.filter, /\[0:v\]fps=30:start_time=0,select='between\(n\\,0\\,149\)\+between\(n\\,150\\,299\)\+between\(n\\,360\\,1799\)'/);
  assert.match(plan.filter, /asetnsamples=n=1600:p=1,volume='between\(n\\,0\\,149\)\*1\.995262/);
  assert.match(plan.filter, /\[a0\]anull\[aout\]/);
  assert.ok(plan.args.includes("-filter_complex_script"));
  assert.deepEqual(plan.args.slice(plan.args.indexOf("-ss"), plan.args.indexOf("-ss") + 6), ["-ss", "0", "-t", "60.5", "-i", "C:\\영상\\강의.mp4"]);
});

test("계획: 여러 영상·소리 없는 영상·자막·캐릭터·소리 고르게", () => {
  let project = project60();
  ({ project } = addMedia(project, videoInfo({ path: "C:\\영상\\화면녹화.mp4", name: "화면녹화.mp4", duration: 10, hasAudio: false })));
  project = { ...project, audio: { normalize: true, target: -14 } };
  const plan = buildExportPlan({
    project,
    output: "out.mp4",
    subtitleTrack: "subs.ffconcat",
    overlays: [{ file: "licat.png", start: 1, end: 3, x: 100, y: 200, w: 300, h: 400, anim: "bounce", flip: true }],
    encoder: "h264_nvenc",
  });
  assert.match(plan.filter, /anullsrc=channel_layout=stereo:sample_rate=48000,atrim=end_sample=480000/);
  assert.match(plan.filter, /\[v0\]\[a0\]\[v1\]\[a1\]concat=n=2:v=1:a=1\[vcat\]\[acat\]/);
  assert.match(plan.filter, /\[2:v\]scale=300:400,format=rgba,hflip,fade=t=in/);
  // 자막은 캐릭터 위에 (미리보기와 같은 차례)
  assert.match(plan.filter, /\[3:v\]format=rgba\[subs\];\n\[vo0\]\[subs\]overlay=0:0/);
  assert.match(plan.filter, /overlay=x=100:y='200\+if\(lt\(t-1\.000\\,0\.45\)/);
  assert.match(plan.filter, /loudnorm=I=-14/);
  assert.ok(plan.args.includes("h264_nvenc"));
  // 그래픽 카드 인코더는 비트레이트 상한을 둔다 (1080p 30장은 아래 값 8Mbps)
  assert.deepEqual(plan.args.slice(plan.args.indexOf("-maxrate"), plan.args.indexOf("-maxrate") + 4), ["-maxrate", "8000k", "-bufsize", "16000k"]);
  assert.equal(plan.duration, 70);
});

test("비트레이트 상한: 큰 화면·많은 장면일수록 크게, 작은 화면은 아래 값", async () => {
  const { maxBitrate } = await import("../desktop/video/exportPlan.js");
  assert.equal(maxBitrate("normal", { width: 1920, height: 1080, fps: 30 }), 8000);
  assert.equal(maxBitrate("normal", { width: 3490, height: 1842, fps: 50 }), 20893);
  assert.equal(maxBitrate("high", { width: 3490, height: 1842, fps: 50 }), 32143);
  assert.equal(maxBitrate("small", { width: 1280, height: 720, fps: 30 }), 4000);
});

test("자막 시간표(ffconcat): 빈 곳은 투명 그림, 마지막 항목은 두 번", () => {
  const text = subtitleConcat([{ start: 1, end: 2, file: "C:\\임시\\a.png" }, { start: 2, end: 3.5, file: "b'.png" }], "blank.png", 5);
  assert.equal(
    text,
    "ffconcat version 1.0\nfile 'blank.png'\nduration 1\nfile 'C:/임시/a.png'\nduration 1\nfile 'b'\\''.png'\nduration 1.5\nfile 'blank.png'\nduration 2.5\nfile 'blank.png'\n"
  );
});

test("프로젝트 파일: 저장하고 다시 읽기, 상대 경로, 잘못된 파일", () => {
  let project = cutOutputRanges(project60(), [{ start: 1, end: 2 }]);
  project = { ...project, subtitles: [{ id: 1, media: "m1", start: 3, end: 4, text: "자막" }], overlays: [{ id: 1, kind: "character", character: "licat", media: "m1", start: 5, end: 9, x: 0.8, y: 0.7, size: 0.4, anim: "fade" }] };
  const transcripts = { m1: { media: "m1", segments: [{ id: 1, start: 0, end: 1, text: "가", words: [] }] }, m9: { segments: [] } };
  const text = serializeProject(project, transcripts, "C:\\영상\\프로젝트\\강의.wnv");
  const saved = JSON.parse(text);
  assert.equal(saved.media[0].relativePath, "../강의.mp4");
  assert.deepEqual(Object.keys(saved.transcripts), ["m1"], "프로젝트에 없는 영상의 대본은 빼고 저장");
  const back = parseProject(text);
  assert.deepEqual(back.project, project);
  assert.equal(back.relatives.m1, "../강의.mp4");
  assert.throws(() => parseProject("{}"), /프로젝트 파일이 아니에요/);
  assert.throws(() => parseProject('{"format":"wecut","version":99,"media":[]}'), /더 새로운/);
  assert.throws(() => createProject(videoInfo({ hasVideo: false })), /영상이 들어 있는 파일만/);
  assert.deepEqual(createProject(videoInfo({ width: 3840, height: 2160, fps: 59.94 })).output, { width: 3840, height: 2160, fps: 60 });
  assert.deepEqual(createProject(videoInfo({ width: 1081, height: 1921, fps: 24 })).output, { width: 1082, height: 1922, fps: 24 });
});

test("ffmpeg 안내 글 읽기 (세로 휴대폰 영상은 돌려서)", () => {
  const info = media.parseProbe(`Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'a.mov':
  Duration: 00:01:02.50, start: 0.000000, bitrate: 10000 kb/s
  Stream #0:0[0x1](und): Video: hevc (Main) (hvc1 / 0x31637668), yuv420p(tv, bt709), 1920x1080, 9000 kb/s, 29.97 fps, 29.97 tbr, 600 tbn (default)
      Side data:
        displaymatrix: rotation of -90.00 degrees
  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 44100 Hz, stereo, fltp, 256 kb/s (default)`);
  assert.deepEqual(
    { duration: info.duration, width: info.width, height: info.height, fps: info.fps, rotation: info.rotation, hasAudio: info.hasAudio, videoCodec: info.videoCodec },
    { duration: 62.5, width: 1080, height: 1920, fps: 29.97, rotation: -90, hasAudio: true, videoCodec: "hevc" }
  );
});

test("ffmpeg로 실제로 만들기: 컷·음량·캐릭터를 넣은 영상의 길이가 계획과 같다", async (t) => {
  let ffmpeg;
  try {
    ffmpeg = media.ffmpegPath();
  } catch {
    t.skip("ffmpeg 없음");
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wnv-export-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, "원본 영상.mp4");
  const made = await media.run(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=25", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100", "-t", "6", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", source]);
  assert.equal(made.code, 0, made.stderr);
  const info = await media.probe(source);
  assert.equal(info.duration, 6);
  let project = createProject(info);
  project = cutOutputRanges(project, [{ start: 1, end: 2.5 }]);
  project = setAudio(project, 0, 1, { gain: -6 });
  const output = path.join(dir, "결과.mp4");
  const plan = buildExportPlan({ project, output, overlays: [{ file: fileURLToPath(new URL("../desktop/characters/licat.png", import.meta.url)), start: 0.5, end: 2, x: 200, y: 100, w: 80, h: 100, anim: "slide" }] });
  const filterFile = path.join(dir, "filter.txt");
  fs.writeFileSync(filterFile, plan.filter);
  const result = await media.run(plan.args.map((arg) => (arg === "%FILTER%" ? filterFile : arg)).filter((arg) => !["-progress", "pipe:1"].includes(arg)));
  assert.equal(result.code, 0, result.stderr);
  const out = await media.probe(output);
  assert.equal(out.duration, plan.duration, "장면 단위로 맞춘 길이 (25fps에서 112장)");
  assert.equal(plan.frames, 112);
  assert.equal(out.fps, 25);
  assert.equal(out.hasAudio, true);
});

test("내보내기 전 장면 경계 맞추기: 클립 경계가 1/fps의 배수가 되고 계획과 길이가 같다", async () => {
  const { snapToFrames } = await import("../desktop/video/exportPlan.js");
  let project = cutOutputRanges(project60(), [{ start: 1.013, end: 2.507 }, { start: 10.001, end: 10.02 }]);
  project = snapToFrames(project);
  for (const clip of project.clips) for (const value of [clip.in, clip.out]) assert.ok(Math.abs(value * 30 - Math.round(value * 30)) < 1e-6, String(value));
  const plan = buildExportPlan({ project, output: "out.mp4" });
  const total = project.clips.reduce((sum, clip) => sum + clip.out - clip.in, 0);
  assert.ok(Math.abs(plan.duration - total) < 1e-6);
});

test("소리 고르게: 소리 없는 영상만이면 loudnorm을 쓰지 않고, 짧은 완전 무음에서도 내보내기가 멈추지 않는다", async (t) => {
  const silentOnly = { ...createProject(videoInfo({ hasAudio: false, duration: 2 })), audio: { normalize: true, target: -14 } };
  const plan = buildExportPlan({ project: silentOnly, output: "out.mp4" });
  assert.doesNotMatch(plan.filter, /loudnorm/);
  assert.match(plan.filter, /\[a0\]anull\[aout\]/);
  let ffmpeg;
  try {
    ffmpeg = media.ffmpegPath();
  } catch {
    t.skip("ffmpeg 없음");
    return;
  }
  // 소리 트랙은 있지만 2초 내내 완전 무음 (마이크를 끈 화면 녹화): loudnorm이 NaN을 내면 고르게 맞추지 않고 다시 만든다
  const { exportVideo } = require("../desktop/main/exporter.cjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wnv-loud-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, "무음.mp4");
  const made = await media.run(["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=gray:s=160x90:r=30", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", "2", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", source]);
  assert.equal(made.code, 0, made.stderr);
  const project = { ...createProject(await media.probe(source)), audio: { normalize: true, target: -14 } };
  const output = path.join(dir, "결과.mp4");
  const result = await exportVideo({ project, output, encoder: "libx264", subtitleFrames: [], overlays: [] }, { tempRoot: dir });
  assert.equal(result.path, output);
  const out = await media.probe(output);
  assert.ok(Math.abs(out.duration - 2) < 0.1 && out.hasAudio, JSON.stringify(out));
});

test("ffmpeg 안내 글 읽기: 화면 녹화(VFR)는 평균 fps가 아니라 녹화한 초당 장면 수(tbr)로", () => {
  const line = (rates) => media.parseProbe(`  Duration: 00:08:34.70, start: 0.000000, bitrate: 1283 kb/s
  Stream #0:0[0x1](eng): Video: h264 (Constrained Baseline) (avc1 / 0x31637661), yuv420p(progressive), 3840x2160, 1085 kb/s, ${rates} (default)`);
  // 반디캠 4K 녹화: 화면이 멈춘 동안 장면을 적지 않아 평균이 19.95
  assert.equal(line("19.95 fps, 30 tbr, 30k tbn").fps, 30);
  assert.equal(createProject(videoInfo({ fps: line("19.95 fps, 30 tbr, 30k tbn").fps })).output.fps, 30, "24장이 아니라 30장으로 내보낸다");
  assert.equal(createProject(videoInfo({ fps: line("29.41 fps, 30 tbr, 30k tbn").fps })).output.fps, 30);
  // 휴대폰의 흔한 값은 그대로, tbr이 엉뚱하게 크면(90k) 평균을 쓴다
  assert.equal(line("29.97 fps, 29.97 tbr, 600 tbn").fps, 29.97);
  assert.equal(line("30.01 fps, 30 tbr, 600 tbn").fps, 30.01);
  assert.equal(line("29.5 fps, 90k tbr, 90k tbn").fps, 29.5);
  assert.equal(line("24.5 fps, 120 tbr, 90k tbn").fps, 24.5);
  assert.equal(line("50 tbr, 1k tbn").fps, 50, "fps가 없으면 tbr");
});

test("ffmpeg로 실제로 만들기: 클립 순서를 바꾸고 복제해 넣은 영상이 그 순서의 장면을 담는다", async (t) => {
  try {
    media.ffmpegPath();
  } catch {
    t.skip("ffmpeg 없음");
    return;
  }
  const { insertClips } = await import("../desktop/video/timeline.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wnv-export-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // 장면 밝기가 시간을 말한다: 0초 16 → 4초 216
  const source = path.join(dir, "밝기.mp4");
  const made = await media.run(["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=black:s=64x36:r=25,format=gray,geq=lum='16+50*T'", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100", "-t", "4", "-c:v", "libx264", "-preset", "ultrafast", "-qp", "0", "-pix_fmt", "yuv420p", "-c:a", "aac", source]);
  assert.equal(made.code, 0, made.stderr);
  let project = createProject(await media.probe(source));
  project = splitAt(splitAt(project, 1), 2); // [0,1] [1,2] [2,4]
  project = moveClip(project, project.clips[2].id, 0); // [2,4] [0,1] [1,2]
  project = insertClips(project, [{ media: "m1", in: 3, out: 3.4 }], 2.5).project; // 첫 클립을 2.5초 자리에서 나누고 3~3.4초를 한 번 더
  const output = path.join(dir, "결과.mp4");
  const plan = buildExportPlan({ project, output, overlays: [] });
  const filterFile = path.join(dir, "filter.txt");
  fs.writeFileSync(filterFile, plan.filter);
  const result = await media.run(plan.args.map((arg) => (arg === "%FILTER%" ? filterFile : arg)).filter((arg) => !["-progress", "pipe:1"].includes(arg)));
  assert.equal(result.code, 0, result.stderr);
  const { stdout } = await media.run(["-v", "error", "-i", output, "-an", "-vf", "scale=1:1,format=gray", "-f", "rawvideo", "-"]);
  const brightness = [...stdout];
  // 출력 시각별 기대 원본 시각
  const expected = (at) => {
    let t0 = 0;
    for (const clip of project.clips) {
      const length = clip.out - clip.in;
      if (at < t0 + length) return clip.in + (at - t0);
      t0 += length;
    }
    return null;
  };
  for (const at of [0.1, 1.9, 2.1, 2.7, 3.0, 3.5, 4.2]) {
    const frame = brightness[Math.round(at * 25)];
    const want = 16 + 50 * expected(at);
    assert.ok(Math.abs(frame - want) < 9, `${at}초: 밝기 ${frame}, 원본 ${expected(at).toFixed(2)}초면 ${want.toFixed(0)}`);
  }
  assert.equal(brightness.length, plan.frames, "계획한 장면 수만큼");
});

test("ffmpeg로 실제로 만들기: 돌린 영상은 그 방향으로 서서 나오고, AI가 보는 장면도 같은 방향이다", async (t) => {
  try {
    media.ffmpegPath();
  } catch {
    t.skip("ffmpeg 없음");
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wnv-turn-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // 왼쪽 위 구석만 흰 가로 영상: 시계 방향 90°면 오른쪽 위, 180°면 오른쪽 아래, 반시계 90°면 왼쪽 아래로 간다
  const source = path.join(dir, "누운 영상.mp4");
  const made = await media.run(["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=black:s=320x180:r=30,drawbox=x=0:y=0:w=iw/2:h=ih/2:color=white:t=fill", "-t", "1", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", source]);
  assert.equal(made.code, 0, made.stderr);
  const plain = createProject(await media.probe(source));
  const corners = async (args) => [...(await media.run(["-v", "error", ...args, "-frames:v", "1", "-vf", "scale=2:2:flags=area,format=gray", "-f", "rawvideo", "-"])).stdout].map((value) => value > 128);
  for (const [degrees, want, size] of [
    [90, [false, true, false, false], [180, 320]],
    [180, [false, false, false, true], [320, 180]],
    [-90, [false, false, true, false], [180, 320]],
  ]) {
    const { project } = runCommand({ project: plain }, "rotate_video", { degrees });
    const output = path.join(dir, `결과${degrees}.mp4`);
    const plan = buildExportPlan({ project, output });
    const filterFile = path.join(dir, "filter.txt");
    fs.writeFileSync(filterFile, plan.filter);
    const result = await media.run(plan.args.map((arg) => (arg === "%FILTER%" ? filterFile : arg)).filter((arg) => !["-progress", "pipe:1"].includes(arg)));
    assert.equal(result.code, 0, result.stderr);
    const info = await media.probe(output);
    assert.deepEqual([info.width, info.height, info.rotation], [...size, 0], `${degrees}° 크기`);
    assert.deepEqual(await corners(["-i", output]), want, `${degrees}° 내보낸 방향`);
    const still = path.join(dir, `장면${degrees}.jpg`);
    fs.writeFileSync(still, await media.frame(source, 0.3, 160, null, project.media[0].turn));
    assert.deepEqual(await corners(["-i", still]), want, `${degrees}° 장면 방향`);
  }
});
