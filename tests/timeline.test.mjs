// 타임라인 계산: 출력 시간 ↔ 원본 시간, 자르기, 나누기, 음량, 원본에 붙은 것(자막)의 보이는 자리
import test from "node:test";
import assert from "node:assert/strict";
import {
  cutOutputRanges,
  cutSourceRanges,
  layout,
  locate,
  mergeNeighbours,
  moveClip,
  outputToSource,
  setAudio,
  sourceToOutput,
  splitAt,
  subtractRanges,
  totalDuration,
  trimClip,
  visiblePieces,
} from "../desktop/video/timeline.js";
import { formatTime, parseTime, formatSrtTime } from "../desktop/video/time.js";
import { project60 } from "./helpers.mjs";

test("시간 읽기·쓰기", () => {
  assert.equal(parseTime("1:02.5"), 62.5);
  assert.equal(parseTime("01:00:02,250"), 3602.25);
  assert.equal(parseTime(" 12.5 "), 12.5);
  assert.equal(parseTime(7), 7);
  assert.throws(() => parseTime("1분"), /읽지 못했어요/);
  assert.equal(formatTime(62.456), "1:02.46");
  assert.equal(formatTime(3725), "1:02:05.00");
  assert.equal(formatSrtTime(62.4567), "00:01:02,457");
});

test("구간 빼기", () => {
  assert.deepEqual(subtractRanges(0, 10, [{ start: 2, end: 3 }, { start: 8, end: 12 }]), [
    { start: 0, end: 2 },
    { start: 3, end: 8 },
  ]);
  assert.deepEqual(subtractRanges(0, 10, [{ start: -1, end: 11 }]), []);
});

test("출력 구간을 자르면 뒤가 당겨지고 원본 시간이 이어진다", () => {
  const project = cutOutputRanges(project60(), [{ start: 10, end: 15 }, { start: 30, end: 31 }]);
  assert.equal(totalDuration(project), 54);
  assert.deepEqual(
    project.clips.map((clip) => [clip.in, clip.out]),
    [
      [0, 10],
      [15, 30],
      [31, 60],
    ]
  );
  assert.equal(new Set(project.clips.map((clip) => clip.id)).size, 3, "번호가 겹치지 않는다");
  // 출력 12초 = 원본 17초
  assert.equal(locate(project, 12).src, 17);
  assert.equal(locate(project, 54).src, 60, "맨 끝은 마지막 클립의 끝");
  assert.deepEqual(sourceToOutput(project, "m1", 12), [], "잘린 곳은 보이지 않는다");
  assert.deepEqual(sourceToOutput(project, "m1", 20), [15]);
  // 출력 8~12초 = 원본 8~10 + 15~17 → 앞으로 이어지므로 한 구간
  assert.deepEqual(outputToSource(project, 8, 12), [{ media: "m1", start: 8, end: 17 }]);
});

test("원본에 붙은 것(자막)은 컷을 따라가고, 잘린 부분은 안 보인다", () => {
  const project = cutOutputRanges(project60(), [{ start: 10, end: 15 }]);
  const laid = layout(project);
  assert.deepEqual(visiblePieces(laid, { media: "m1", start: 8, end: 20 }), [{ start: 8, end: 15 }]);
  assert.deepEqual(visiblePieces(laid, { media: "m1", start: 11, end: 14 }), []);
  assert.deepEqual(visiblePieces(laid, { media: "m2", start: 0, end: 5 }), []);
});

test("원본 구간 자르기 (무음·대본)는 그 원본을 쓰는 클립 모두에서 뺀다", () => {
  let project = splitAt(project60(), 20);
  project = moveClip(project, project.clips[1].id, 0); // 원본 20~60이 앞으로
  project = cutSourceRanges(project, "m1", [{ start: 5, end: 6 }, { start: 25, end: 27 }]);
  assert.deepEqual(
    project.clips.map((clip) => [clip.in, clip.out]),
    [
      [20, 25],
      [27, 60],
      [0, 5],
      [6, 20],
    ]
  );
  assert.equal(totalDuration(project), 57);
});

test("나누기·음량: 구간 경계에서 나누고 안쪽만 바꾼 뒤, 같은 설정의 이웃은 다시 합친다", () => {
  const split = splitAt(project60(), 20);
  assert.equal(split.clips.length, 2);
  assert.deepEqual(splitAt(split, 20).clips.length, 2, "이미 경계면 그대로");
  let project = setAudio(project60(), 10, 20, { gain: 6 });
  assert.deepEqual(
    project.clips.map((clip) => [clip.in, clip.out, clip.gain]),
    [
      [0, 10, 0],
      [10, 20, 6],
      [20, 60, 0],
    ]
  );
  project = setAudio(project, 10, 20, { gain: 0 });
  assert.equal(project.clips.length, 1, "다시 0dB면 하나로 합친다");
  project = setAudio(project, 0, 60, { muted: true });
  assert.equal(project.clips[0].muted, true);
  assert.equal(mergeNeighbours(project).clips.length, 1);
});

test("클립 가장자리 다듬기는 원본 길이 안에서만", () => {
  const project = trimClip(project60(), 1, "out", 99, 60);
  assert.equal(project.clips[0].out, 60);
  assert.equal(trimClip(project60(), 1, "in", 70, 60).clips[0].in, 59.96);
});
