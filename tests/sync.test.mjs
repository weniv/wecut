// 컷을 많이 한 내보내기에서 소리와 화면이 어긋나지 않는지: 번쩍이는 장면과 삐 소리가 같은 순간에 있는 시험 영상을 만들어
// 수십 군데를 자르고 내보낸 뒤, 결과 영상에서 번쩍임과 삐 소리를 찾아 서로 한 장면(1/fps) 안에 있는지 잰다.
// 화면 녹화처럼 장면 간격이 고르지 않은 영상(VFR, 평균 fps가 tbr보다 낮다)과 회전 정보가 있는 휴대폰 영상도 같은 방법으로 본다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { buildExportPlan, snapToFrames } from "../desktop/video/exportPlan.js";
import { createProject } from "../desktop/video/project.js";
import { cutOutputRanges, totalDuration } from "../desktop/video/timeline.js";

const require = createRequire(import.meta.url);
const media = require("../desktop/main/media.cjs");

const PERIOD = 0.7;
const OFFSET = 0.1;
const W = 160;
const H = 90;

const haveFfmpeg = () => {
  try {
    media.ffmpegPath();
    return true;
  } catch {
    return false;
  }
};

/** 번쩍임(흰 장면 한 장)과 삐 소리(20ms)가 PERIOD초마다 같은 순간에 있는 영상 */
const makeSource = async (file, { rate = 30, duration = 12, extra = [], vf = null } = {}) => {
  const video = `color=c=black:s=${W}x${H}:r=${rate},format=gray,geq=lum='if(lt(mod(T-${OFFSET}\\,${PERIOD})\\,${1 / rate - 1e-4})\\,235\\,16)'`;
  const audio = `aevalsrc='if(lt(mod(t-${OFFSET}\\,${PERIOD})\\,0.02)\\,0.8*sin(2*PI*1000*t)\\,0)':s=48000`;
  const args = ["-v", "error", "-y", "-f", "lavfi", "-i", video, "-f", "lavfi", "-i", audio, "-t", String(duration)];
  if (vf) args.push("-vf", vf);
  args.push(...extra, "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", file);
  const made = await media.run(args);
  assert.equal(made.code, 0, made.stderr);
};

/** 결과 영상에서 번쩍이기 시작한 장면 시각들 (VFR 원본은 다음 장면이 올 때까지 흰 장면이 이어진다) */
const flashes = async (file, fps) => {
  const { stdout } = await media.run(["-v", "error", "-i", file, "-an", "-vf", "scale=8:8,format=gray", "-f", "rawvideo", "-"]);
  const times = [];
  let bright = false;
  for (let frame = 0; frame * 64 < stdout.length; frame += 1) {
    let sum = 0;
    for (let i = 0; i < 64; i += 1) sum += stdout[frame * 64 + i];
    const now = sum / 64 > 120;
    if (now && !bright) times.push(frame / fps);
    bright = now;
  }
  return times;
};

/** 결과 영상에서 삐 소리가 시작하는 시각들 */
const beeps = async (file) => {
  const { stdout } = await media.run(["-v", "error", "-i", file, "-vn", "-ac", "1", "-ar", "48000", "-f", "f32le", "-"]);
  const samples = new Float32Array(stdout.buffer, stdout.byteOffset, Math.floor(stdout.length / 4));
  const times = [];
  let last = -1;
  for (let i = 0; i < samples.length; i += 1) {
    if (Math.abs(samples[i]) > 0.2) {
      if (i - last > 48000 * 0.1) times.push(i / 48000);
      last = i;
    }
  }
  return times;
};

/** 결과 영상의 번쩍임마다 가장 가까운 삐 소리와의 차이 (초) */
const offsets = (flashTimes, beepTimes) => flashTimes.map((flash) => Math.min(...beepTimes.map((beep) => Math.abs(beep - flash))));

const exportProject = async (dir, project) => {
  const output = path.join(dir, `out-${Math.random().toString(36).slice(2)}.mp4`);
  const plan = buildExportPlan({ project: snapToFrames(project), output });
  const filterFile = path.join(dir, "filter.txt");
  fs.writeFileSync(filterFile, plan.filter);
  const result = await media.run(plan.args.map((arg) => (arg === "%FILTER%" ? filterFile : arg)).filter((arg) => !["-progress", "pipe:1"].includes(arg)));
  assert.equal(result.code, 0, result.stderr);
  return { output, plan };
};

/** 번쩍임 사이사이(번쩍임은 건드리지 않게) 수십 군데를 자른다: 길이와 자리가 장면 경계에 맞지 않는 컷 */
const manyCuts = (project, duration) => {
  const ranges = [];
  for (let k = 0; OFFSET + (k + 1) * PERIOD < duration; k += 1) {
    const flash = OFFSET + k * PERIOD;
    const start = flash + 0.137 + (k % 5) * 0.031;
    const length = 0.07 + (k % 7) * 0.043;
    if (start + length < flash + PERIOD - 0.08) ranges.push({ start, end: start + length });
  }
  // 결과 영상 시간으로 자르므로 뒤에서부터 (앞을 자르면 뒤가 당겨진다)
  let next = project;
  for (const range of ranges.reverse()) next = cutOutputRanges(next, [range]);
  return { project: next, cuts: ranges.length };
};

const checkSync = async (t, { source, rate, label }) => {
  const info = await media.probe(source);
  let project = createProject(info);
  const result = manyCuts(project, info.duration);
  project = result.project;
  assert.ok(result.cuts >= 14, `컷 ${result.cuts}개`);
  const dir = path.dirname(source);
  const { output, plan } = await exportProject(dir, project);
  const fps = project.output.fps;
  const flashTimes = await flashes(output, fps);
  const beepTimes = await beeps(output);
  assert.ok(flashTimes.length >= 14, `${label}: 번쩍임 ${flashTimes.length}개`);
  assert.equal(beepTimes.length, flashTimes.length, `${label}: 삐 소리 ${beepTimes.length}개 = 번쩍임 ${flashTimes.length}개`);
  const worst = Math.max(...offsets(flashTimes, beepTimes));
  // 화면은 장면 단위(1/fps)로 보이므로 한 장면 안이면 맞는 것이다
  assert.ok(worst <= 1 / fps + 0.005, `${label}: 소리와 화면 차이 최대 ${(worst * 1000).toFixed(1)}ms (한 장면 ${(1000 / fps).toFixed(1)}ms)`);
  const out = await media.probe(output);
  assert.ok(Math.abs(out.duration - plan.duration) < 0.05, `${label}: 길이 ${out.duration} = 계획 ${plan.duration}`);
  assert.ok(Math.abs(plan.duration - totalDuration(snapToFrames(project))) < 1e-6);
  return { info, project };
};

test("소리·화면 맞춤: 고른 25fps 영상을 수십 군데 자른 뒤에도 번쩍임과 삐 소리가 한 장면 안", async (t) => {
  if (!haveFfmpeg()) return t.skip("ffmpeg 없음");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wnv-sync-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, "고른 영상.mp4");
  await makeSource(source, { rate: 25 });
  const { project } = await checkSync(t, { source, rate: 25, label: "25fps" });
  assert.equal(project.output.fps, 25);
});

test("소리·화면 맞춤: 화면 녹화처럼 장면이 빠진 VFR 영상(평균 fps < tbr)도 녹화한 초당 장면 수로 내보내고 어긋나지 않는다", async (t) => {
  if (!haveFfmpeg()) return t.skip("ffmpeg 없음");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wnv-sync-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, "화면 녹화.mp4");
  // 번쩍임이 아닌 장면을 많이 빼서(화면이 그대로일 때 장면을 적지 않는 녹화 프로그램처럼) 평균 장면 수를 낮춘다
  await makeSource(source, { rate: 30, vf: `select='lt(mod(t-${OFFSET}\\,${PERIOD})\\,0.03)+not(between(mod(n\\,30)\\,8\\,24))'`, extra: ["-fps_mode", "vfr"] });
  const info = await media.probe(source);
  assert.ok(info.fps === 30, `평균은 낮아도 녹화는 30장 (${info.fps})`);
  const { project } = await checkSync(t, { source, rate: 30, label: "VFR" });
  assert.equal(project.output.fps, 30);
});

test("소리·화면 맞춤: 세로로 찍은(회전 정보 -90°) 휴대폰 영상은 세로로 내보내고 어긋나지 않는다", async (t) => {
  if (!haveFfmpeg()) return t.skip("ffmpeg 없음");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wnv-sync-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const plain = path.join(dir, "가로.mp4");
  await makeSource(plain, { rate: 30 });
  const source = path.join(dir, "세로.mov");
  const rotated = await media.run(["-v", "error", "-y", "-display_rotation", "90", "-i", plain, "-c", "copy", source]);
  assert.equal(rotated.code, 0, rotated.stderr);
  const info = await media.probe(source);
  assert.equal(Math.abs(info.rotation), 90);
  assert.deepEqual([info.width, info.height], [H, W], "돌린 크기");
  const { project } = await checkSync(t, { source, rate: 30, label: "회전" });
  const out = await media.probe(path.join(dir, fs.readdirSync(dir).find((name) => name.startsWith("out-"))));
  assert.deepEqual([out.width, out.height, out.rotation], [project.output.width, project.output.height, 0], "결과 영상은 세로이고 회전 정보가 없다");
  assert.ok(out.height > out.width);
});
