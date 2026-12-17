// 화면 움직임(멈춘 화면 찾기·자르기): 음악만 깐 화면 녹화·게임 녹화를 다듬는다. ffmpeg가 있으면 실제 영상으로 잰다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { brightnessFromBytes, findStills, meanBrightness, motionFromBytes, movingRatio, pictureEnd, MOTION_RATE } from "../desktop/video/motion.js";
import { runCommand } from "../desktop/video/commands.js";
import { createProject } from "../desktop/video/project.js";
import { totalDuration } from "../desktop/video/timeline.js";
import { fakeLevels, project60 } from "./helpers.mjs";

const require = createRequire(import.meta.url);
const media = require("../desktop/main/media.cjs");

/**
 * 화면 움직임: [시작, 끝] 구간은 움직임(화면의 5%가 바뀜), 나머지는 멈춤(0.05%: 압축 잡음·포인터)
 * @param {number} length 화면이 있는 길이 (초)
 */
const fakeMotion = (length, moving) => {
  const motion = new Float32Array(Math.round(length * MOTION_RATE)).fill(0.0005);
  for (const [start, end] of moving) for (let i = Math.round(start * MOTION_RATE); i < Math.round(end * MOTION_RATE); i += 1) motion[i] = 0.05;
  return motion;
};

test("멈춘 화면 찾기: 앞뒤 틈을 남기고, 짧은 멈춤과 깜빡임은 두고, 처음·끝은 끝까지", () => {
  const motion = fakeMotion(30, [
    [2, 10],
    [10.5, 12], // 0.5초 멈칫: 두고
    [20, 25],
  ]);
  motion[150] = 0.05; // 멈춘 사이 0.1초 깜빡임
  const stills = findStills(motion, { minStill: 1.5, keep: 0.3, duration: 30 });
  assert.deepEqual(
    stills.map(({ start, end }) => [start, end]),
    [
      [0, 1.6],
      [12.2, 19.6],
      [25.2, 30],
    ]
  );
  assert.equal(stills[1].length, 8);
  assert.deepEqual(findStills(motion, { from: 14, to: 15, duration: 30 }).map(({ start, end }) => [start, end]), [[14, 15]]);
  assert.ok(movingRatio(motion, 2, 10) > 0.95);
  assert.ok(movingRatio(motion, 13, 19) < 0.05);
});

test("멈춘 화면 찾기: 화면이 소리보다 먼저 끝난 녹화의 꼬리도 멈춘 화면", () => {
  const motion = fakeMotion(20, [[0, 20]]);
  assert.equal(pictureEnd(motion), 20);
  const stills = findStills(motion, { duration: 60 });
  // 장면 없는 꼬리만 있으면 얼어붙은 마지막 장면을 남기지 않는다
  assert.deepEqual(stills.map(({ start, end, noPicture }) => [start, end, noPicture]), [[20, 60, true]]);
  // 마지막에 멈춘 화면과 이어지면 한 구간
  const ending = findStills(fakeMotion(20, [[0, 15]]), { duration: 60, keep: 0.3 });
  assert.deepEqual(ending.map(({ start, end }) => [start, end]), [[15.2, 60]]);
});

test("멈칫: 오래 멈춘 곳 사이·녹화 끝의 짧은 움직임은 함께 자르고, 긴 움직임은 둔다", () => {
  // 0~10 움직임 → 10~40 멈춤 → 40~41.5 멈칫 → 41.5~60 멈춤 → 60~65 장면 바뀜 → 65~90 멈춤 → 90~91.5 녹화 끝 흔들림
  const motion = fakeMotion(91.5, [
    [0, 10],
    [40, 41.5],
    [60, 65],
    [90, 91.5],
  ]);
  const stills = findStills(motion, { duration: 91.5 });
  assert.deepEqual(
    stills.map(({ start, end, twitches }) => [start, end, twitches]),
    [
      [10.2, 59.6, 1],
      [65.2, 91.5, 1],
    ]
  );
  // min_motion 0이면 멈칫을 두고 따로 자른다
  assert.equal(findStills(motion, { duration: 91.5, minMotion: 0 }).length, 3);
});

test("움직임 자료 바이트([바뀐 점 만분율, 밝기×10] Uint16 두 개씩) 읽기", () => {
  const bytes = new Uint8Array(Uint16Array.from([0, 0, 30, 1275, 10000, 2550]).buffer);
  assert.deepEqual([...motionFromBytes(bytes)].map((value) => Math.round(value * 10000)), [0, 30, 10000]);
  assert.deepEqual([...brightnessFromBytes(bytes)].map((value) => Math.round(value * 100)), [0, 50, 100]);
  assert.equal(meanBrightness(brightnessFromBytes(bytes), 0.1, 0.3), 0.75);
  assert.equal(meanBrightness(brightnessFromBytes(bytes), 5, 6), null);
});

const state = (project, motion, brightness = {}) => ({ project, transcripts: {}, levels: {}, motion, brightness, characters: [], title: "게임 녹화" });

test("AI 명령: find_stills는 바꾸지 않고, remove_stills는 멈춘 곳만 자른다", () => {
  const project = project60({ name: "게임 녹화.mp4" });
  const motion = { m1: fakeMotion(45, [[0, 10], [20, 40]]) };
  const found = runCommand(state(project, motion), "find_stills", {});
  assert.equal(found.project, undefined);
  assert.match(found.text, /화면이 멈춘 구간 2개, 합계 27\.2초 \(.*끝 장면 2\.0초 남김\)/);
  assert.match(found.text, /화면이 원본 0:45\.00에서 끝나고 뒤 15\.0초는 소리만 있어요/);
  assert.equal(found.marks.length, 2);
  const result = runCommand(state(project, motion), "remove_stills", {});
  assert.match(result.text, /멈춘 화면 2곳, 27\.2초를 잘랐어요/);
  assert.ok(Math.abs(totalDuration(result.project) - 32.8) < 0.01, `${totalDuration(result.project)}`);
  // 끝 장면을 남긴 뒤 다시 찾아도 그 끝 장면은 자르지 않는다
  assert.match(runCommand(state(result.project, motion), "find_stills", {}).text, /멈춘 화면이 없어요/);
  assert.match(runCommand(state(project, motion), "find_stills", { hold_end: 0 }).text, /합계 29\.2초/);
  assert.equal(result.label, "멈춘 화면 자르기");
  // 장면 없는 꼬리를 잘랐으면 더 알리지 않는다
  assert.doesNotMatch(runCommand(state(result.project, motion), "find_stills", {}).text, /소리만 있어요/);
  // 범위를 주면 그 안만 (마지막 장면을 남길 때)
  const partial = runCommand(state(project, motion), "remove_stills", { to: 30 });
  assert.match(partial.text, /멈춘 화면 1곳/);
  assert.match(runCommand(state(project, {}), "find_stills", {}).text, /화면 분석이 아직/);
  assert.match(runCommand(state(project, { m1: fakeMotion(60, [[0, 60]]) }), "find_stills", {}).text, /멈춘 화면이 없어요/);
  assert.throws(() => runCommand(state(project, { m1: fakeMotion(60, []) }), "remove_stills", { hold_end: 0 }), /모두 잘려요/);
});

test("AI 명령: 화면이 멈춰도 말하는 곳은 자르지 않는다 (강의 화면 녹화)", () => {
  // 60초 내내 화면이 멈춘 강의 녹화. 말은 5~20초, 30~50초에 하고 사이는 쉼(녹음 프로그램이 조용한 곳을 완전 무음으로 만든다)
  const project = project60({ name: "강의 녹화.mp4" });
  const motion = { m1: fakeMotion(60, []) };
  const speech = [];
  for (const [from, to] of [[5, 20], [30, 50]]) for (let s = from; s < to; s += 1.5) speech.push([s, s + 1.1]);
  const levels = { m1: fakeLevels(60, speech) };
  // 대본이 없으면: 말소리처럼 자주 끊기는 소리라 알리고, 자르지 않는다
  const found = runCommand({ ...state(project, motion), levels }, "find_stills", {});
  assert.match(found.text, /말소리처럼 자주 끊기는 소리가 있어요.*transcribe/);
  assert.throws(() => runCommand({ ...state(project, motion), levels }, "remove_stills", {}), /말소리처럼 자주 끊기는 소리/);
  // 말까지 자르겠다고 하면 자른다 (끝 장면 2초만 남는다)
  const forced = runCommand({ ...state(project, motion), levels }, "remove_stills", { keep_speech: false });
  assert.ok(Math.abs(totalDuration(forced.project) - 2) < 0.01);
  assert.match(forced.text, /끝 장면 2\.0초 남김/, "영상 전체가 멈춘 구간이면 끝 장면을 남겼다고 알린다");
  // 대본이 있으면: 말하는 곳(낱말 앞뒤 0.2초)은 남기고 말 없는 곳만
  const segments = [
    { id: 1, start: 5, end: 20, text: "첫 문장", words: speech.filter(([s]) => s < 20).map(([s, e]) => ({ w: "말", s, e })) },
    { id: 2, start: 30, end: 50, text: "둘째 문장", words: speech.filter(([s]) => s >= 30).map(([s, e]) => ({ w: "말", s, e })) },
  ];
  const withTranscript = { ...state(project, motion), levels, transcripts: { m1: { media: "m1", segments } } };
  const result = runCommand(withTranscript, "remove_stills", {});
  assert.match(result.text, /대본에서 말하는 곳 .*초는 화면이 멈춰도 남겼어요/);
  const laidOut = result.project.clips.map((clip) => [clip.in, clip.out]);
  for (const [s, e] of speech) assert.ok(laidOut.some(([a, b]) => a <= s && b >= e), `말 ${s}–${e}이 남았다 ${JSON.stringify(laidOut)}`);
  // 0~4.8초(말 앞), 20.3~29.8초(쉼), 50.3초~끝(끝 장면 2초 남김)이 잘린다
  assert.ok(Math.abs(totalDuration(result.project) - (60 - 4.8 - 9.5 - (60 - 50.3 - 2))) < 0.15, `${totalDuration(result.project)}`);
});

test("AI 명령: 음악만 깐 녹화는 쉼이 없어 그대로 자르고, 대본이 없다는 것만 알린다", () => {
  const project = project60({ name: "게임 녹화.mp4" });
  const motion = { m1: fakeMotion(60, [[0, 10]]) };
  const levels = { m1: fakeLevels(60, [[0, 60]]) };
  const result = runCommand({ ...state(project, motion), levels }, "remove_stills", {});
  assert.match(result.text, /멈춘 화면 1곳/);
  assert.match(result.text, /대본이 없어 멈춘 화면에 말소리가 있는지는 몰라요/);
});

test("AI 명령: screen_overview는 구간별 움직임·밝기·멈춤·화면 없음·이음매를 보여 준다", () => {
  const project = project60({ name: "게임 녹화.mp4" });
  const brightness = new Float32Array(450).map((_, index) => (index < 200 ? 0.1 : 0.6));
  const state1 = state(project, { m1: fakeMotion(45, [[0, 10], [20, 40]]) }, { m1: brightness });
  const text = runCommand(state1, "screen_overview", { section: 10 }).text;
  assert.match(text, /0:00\.00–0:10\.00  움직임 100% · 밝기 10 어두움  ← m1 0:00\.00–0:10\.00/);
  assert.match(text, /0:10\.00–0:20\.00  움직임 0% · 밝기 10 어두움 · 멈춤/);
  assert.match(text, /0:20\.00–0:30\.00  움직임 100% · 밝기 60 밝음 · 밝아짐/);
  assert.match(text, /0:50\.00–1:00\.00  움직임 0% · 밝기 - · 멈춤, 화면 없음 10\.0초/);
  assert.match(runCommand(state(project, {}), "screen_overview", {}).text, /화면 분석이 아직/);
});

test("AI 명령: 대본 없이 무음을 찾으면 음악만 깐 영상일 수 있다고 알린다", () => {
  const levels = new Float32Array(6000).map((_, index) => (Math.floor(index / 200) % 2 ? -20 : -70));
  const text = runCommand({ ...state(project60(), {}), levels: { m1: levels } }, "find_silences", {}).text;
  assert.match(text, /음악만 깐 영상.*find_stills/);
});

test("ffmpeg로 실제 화면 움직임 재기: 움직이는 곳·멈춘 곳·서서히 어두워지는 곳", async (t) => {
  try {
    media.ffmpegPath();
  } catch {
    t.skip("ffmpeg 없음");
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wnv-motion-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, "게임 녹화.mp4");
  // 0~3초 움직임 → 3~7초 멈춤(밝기만 서서히 어두워짐) → 7~9초 움직임. 소리는 9초 내내.
  const made = await media.run([
    "-v", "error", "-y",
    "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=30:d=9",
    "-f", "lavfi", "-i", "sine=frequency=330:duration=9",
    "-filter_complex", "[0:v]split[a][b];[a]trim=0:3,setpts=PTS-STARTPTS[m1];[b]trim=7:9,setpts=PTS-STARTPTS[m2];[0:v]trim=3:3.04,setpts=PTS-STARTPTS,loop=119:1:0,eq=brightness='-0.02*t':eval=frame[still];[m1][still][m2]concat=n=3:v=1:a=0[v]",
    "-map", "[v]", "-map", "1:a", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", source,
  ]);
  assert.equal(made.code, 0, made.stderr);
  const info = await media.probe(source);
  const bytes = await media.motion(info, dir);
  const motion = motionFromBytes(bytes);
  const brightness = brightnessFromBytes(bytes);
  // 멈춘 동안 서서히 어두워진다
  assert.ok(meanBrightness(brightness, 3.2, 3.8) - meanBrightness(brightness, 6.2, 6.8) > 0.03, "어두워짐");
  assert.ok(Math.abs(pictureEnd(motion) - 9) < 0.2, `화면 길이 ${pictureEnd(motion)}`);
  const stills = findStills(motion, { minStill: 1.5, minMotion: 0, keep: 0, duration: info.duration });
  assert.equal(stills.length, 1, JSON.stringify(stills));
  assert.ok(Math.abs(stills[0].start - 3) < 0.25 && Math.abs(stills[0].end - 7) < 0.25, JSON.stringify(stills));
  // 다시 부르면 저장해 둔 것
  assert.ok(fs.readdirSync(dir).some((name) => name.endsWith(".motion2")));
  const project = createProject(info);
  assert.match(runCommand(state(project, { m1: motion }), "find_stills", {}).text, /화면이 멈춘 구간 1개/);
});
