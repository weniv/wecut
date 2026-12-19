// .wnv 읽기: 읽지 못한 편집은 세어서 알리고, 깨진 파일은 열지 않으며, 겹친 번호는 새로 매기고, 바뀐 원본을 알아본다
import test from "node:test";
import assert from "node:assert/strict";
import { droppedNote, mediaChangeNote, parseProject, serializeProject } from "../desktop/video/project.js";
import { project60 } from "./helpers.mjs";

const base = () => JSON.parse(serializeProject(project60()));

test("읽지 못한 클립·자막은 dropped로 세고, 저장 전에 알릴 말이 있다", () => {
  const data = base();
  const media = data.media[0].id;
  data.clips.push({ id: 9, media, in: 5, out: null }, { id: 10, media, in: 8, out: 3 }, null);
  data.subtitles = [{ id: 1, media, start: 1, end: 2, text: "가" }, { id: 2, media, start: 5, end: 4, text: "나" }];
  const result = parseProject(JSON.stringify(data));
  assert.equal(result.project.clips.length, 1);
  assert.equal(result.dropped, 4);
  assert.match(droppedNote(result.dropped), /4개를 건너뛰었어요/);
  assert.equal(droppedNote(0), null);
});

test("클립 목록이 없거나 하나도 못 읽으면 열지 않고, 일부러 비운 목록은 연다", () => {
  const data = base();
  const media = data.media[0].id;
  const noClips = { ...data };
  delete noClips.clips;
  assert.throws(() => parseProject(JSON.stringify(noClips)), /클립/);
  assert.throws(() => parseProject(JSON.stringify({ ...data, clips: [{ id: 1, media, in: 5, out: null }, { id: 2, media, in: 9, out: 2 }] })), /하나도 읽지 못했어요/);
  assert.equal(parseProject(JSON.stringify({ ...data, clips: [] })).project.clips.length, 0);
});

test("겹치는 클립·자막 번호는 새 번호로 바꾸고, 저장했다 다시 열어도 그대로다", () => {
  const data = base();
  const media = data.media[0].id;
  data.clips = [{ id: 1, media, in: 0, out: 5 }, { id: 1, media, in: 10, out: 15 }, { id: 3, media, in: 20, out: 25 }];
  const first = parseProject(JSON.stringify(data)).project;
  const ids = first.clips.map((clip) => clip.id);
  assert.equal(new Set(ids).size, 3);
  assert.deepEqual(ids.slice(0, 1), [1]);
  const again = parseProject(serializeProject(first));
  assert.deepEqual(again.project.clips, first.clips);
  assert.equal(again.dropped, 0);
});

test("원본 영상이 달라 보이면 알린다 (길이가 다르거나 클립이 실제 길이를 넘을 때)", () => {
  const project = project60();
  const item = project.media[0];
  assert.equal(mediaChangeNote(project, item, { duration: 60.1 }), null);
  assert.match(mediaChangeNote(project, item, { duration: 30 }), /달라진 것 같아요/);
  assert.match(mediaChangeNote(project, item, { duration: 90 }), /달라진 것 같아요/);
  assert.equal(mediaChangeNote(project, item, null), null);
});

test("손으로 고친 파일의 '0:05' 같은 문자열 시각은 0으로 읽지 않고 버려서 센다 (숫자 글자는 그대로 읽는다)", () => {
  const data = base();
  const media = data.media[0].id;
  data.clips.push({ id: 9, media, in: "0:05", out: 20 }, { id: 10, media, in: "5", out: "8" });
  data.subtitles = [{ id: 1, media, start: "0:01", end: 4, text: "가" }, { id: 2, media, start: 1, end: 2, text: "나" }];
  const result = parseProject(JSON.stringify(data));
  assert.equal(result.dropped, 2);
  assert.deepEqual(result.project.clips.filter((clip) => clip.id === 10).map((clip) => [clip.in, clip.out]), [[5, 8]]);
  assert.equal(result.project.clips.some((clip) => clip.id === 9), false);
  assert.deepEqual(result.project.subtitles.map((cue) => cue.text), ["나"]);
});

test("손수 쓴 프로젝트에서 in·start를 생략해도 0으로 읽고, 문자열 시각은 여전히 버려요", () => {
  const base = JSON.parse(serializeProject(project60()));
  base.clips = [{ id: 1, media: base.media[0].id, out: 5 }];
  base.subtitles = [{ id: 1, media: base.media[0].id, end: 2, text: "가" }, { id: 2, media: base.media[0].id, start: "0:05", end: 9, text: "나" }];
  const { project } = parseProject(JSON.stringify(base));
  assert.equal(project.clips.length, 1);
  assert.equal(project.clips[0].in, 0);
  assert.deepEqual(project.subtitles.map((cue) => cue.text), ["가"]);
});
