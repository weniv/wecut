// 시험용 프로젝트·소리 크기·대본. 실제 영상 대신 엔진에 필요한 값만 만든다.
import fs from "node:fs";
import { createProject } from "../desktop/video/project.js";
import { levelsFromBytes } from "../desktop/video/levels.js";
import { parseWhisper } from "../desktop/video/transcript.js";

export const fixture = (name) => new URL(`./fixtures/${name}`, import.meta.url);

/** 영상 정보 (main/media.cjs probe 결과 모양) */
export const videoInfo = (overrides = {}) => ({
  path: "C:\\영상\\강의.mp4",
  name: "강의.mp4",
  duration: 60,
  width: 1920,
  height: 1080,
  fps: 29.97,
  hasVideo: true,
  hasAudio: true,
  size: 1000,
  mtimeMs: 1,
  ...overrides,
});

export const project60 = (overrides) => createProject(videoInfo(overrides));

/**
 * 소리 크기: [시작, 끝] 구간은 말소리(-18dB), 나머지는 조용함(-70dB)
 * @param {number} duration 초
 * @param {[number, number][]} speech
 */
export const fakeLevels = (duration, speech) => {
  const levels = new Float32Array(Math.round(duration * 100)).fill(-70);
  for (const [start, end] of speech) for (let i = Math.round(start * 100); i < Math.round(end * 100); i += 1) levels[i] = -18 + (i % 7);
  return levels;
};

/** 실제 시험 영상(한국어 음성, 31.7초)의 소리 크기와 whisper.cpp 결과 */
export const sampleLevels = () => levelsFromBytes(fs.readFileSync(fixture("sample-levels.bin")));
export const sampleWhisper = () => JSON.parse(fs.readFileSync(fixture("whisper-ko.json"), "utf8"));
export const sampleTranscript = () => ({ media: "m1", language: "ko", model: "large-v3-turbo", segments: parseWhisper(sampleWhisper(), { duration: 31.73, levels: sampleLevels() }) });
export const sampleProject = () => createProject(videoInfo({ path: "C:\\영상\\sample.mp4", name: "sample.mp4", duration: 31.73, width: 1280, height: 720, fps: 30 }));

/** 1×1 투명 PNG */
export const TINY_PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="), (ch) => ch.charCodeAt(0));
