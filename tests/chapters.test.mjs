// wecam 녹화 파일: 녹화 중 표시한 구간(MP4 장)과 따로 담은 마이크 트랙
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createProject } from "../desktop/video/project.js";
import { runCommand } from "../desktop/video/commands.js";
import { MOTION_RATE } from "../desktop/video/motion.js";
import { BUILTIN_CHARACTERS } from "../desktop/characters/catalog.js";

const require = createRequire(import.meta.url);
const media = require("../desktop/main/media.cjs");

const PROBE = `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from '게임.mp4':
  Duration: 00:01:00.00, start: 0.000000, bitrate: 1026 kb/s
  Chapters:
    Chapter #0:0: start 0.000000, end 20.000000
      Metadata:
        title           : 처음
    Chapter #0:1: start 20.000000, end 45.500000
      Metadata:
        title           : 표시 1
    Chapter #0:2: start 45.500000, end 60.000000
      Metadata:
        title           : 다시 녹화
  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(progressive), 1920x1080, 8000 kb/s, 30 fps, 30 tbr, 15360 tbn (default)
    Metadata:
      handler_name    : VideoHandler
  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo, fltp, 192 kb/s (default)
    Metadata:
      handler_name    : 섞은 소리
  Stream #0:2[0x3](und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, mono, fltp, 128 kb/s
    Metadata:
      handler_name    : 마이크
  Stream #0:3[0x4](und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo, fltp, 192 kb/s
    Metadata:
      handler_name    : 시스템 소리
`;

test("영상 정보: 장(녹화 중 표시)과 소리 트랙 이름, 마이크 트랙", () => {
  const info = media.parseProbe(PROBE);
  assert.deepEqual(info.chapters.map((item) => [item.start, item.end, item.title]), [[0, 20, "처음"], [20, 45.5, "표시 1"], [45.5, 60, "다시 녹화"]]);
  assert.deepEqual(info.audioTracks.map((item) => item.name), ["섞은 소리", "마이크", "시스템 소리"]);
  assert.equal(info.micTrack, 1);
  assert.equal(info.hasAudio, true);
  // 트랙이 하나면 마이크 이름이어도 고르지 않는다 (그냥 그 소리)
  const single = media.parseProbe(PROBE.replace(/  Stream #0:2[\s\S]*/, ""));
  assert.equal(single.micTrack, null);
  assert.deepEqual(media.parseProbe("Duration: 00:00:05.00\n  Stream #0:0: Video: h264, 640x360, 30 fps\n").chapters, []);
});

test("read_project·find_scenes가 녹화 중 표시한 구간을 결과 영상 시각으로 보여 준다 (잘린 곳은 빠진다)", () => {
  const info = { ...media.parseProbe(PROBE), path: "D:/게임.mp4", name: "게임.mp4", size: 1, mtimeMs: 1 };
  let project = createProject(info);
  assert.equal(project.media[0].chapters.length, 3);
  // 앞 10초를 자르면 20초 표시는 10초가 된다
  project = runCommand({ project, transcripts: {}, characters: BUILTIN_CHARACTERS }, "cut", { ranges: [{ start: 0, end: 10 }] }).project;
  const read = runCommand({ project, transcripts: {}, characters: BUILTIN_CHARACTERS }, "read_project", {});
  assert.match(read.text, /녹화 중 표시한 구간 2개 \(결과 영상 시각\): 0:10.00 표시 1 · 0:35.50 다시 녹화/);
  const motion = new Float32Array(60 * MOTION_RATE).fill(0.1);
  const scenes = runCommand({ project, transcripts: {}, motion: { m1: motion }, brightness: {}, characters: BUILTIN_CHARACTERS }, "find_scenes", {});
  assert.match(scenes.text, /0:10\.0 {2}녹화 중 표시 "표시 1"/);
});
