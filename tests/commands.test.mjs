// AI 명령(commands.js): 읽기·자르기·무음·음량·자막·캐릭터. AI에게 돌려주는 말과 바뀐 프로젝트를 확인한다.
import test from "node:test";
import assert from "node:assert/strict";
import { runCommand, isEditCommand, READ_COMMANDS, EDIT_COMMANDS, sourceCutNote } from "../desktop/video/commands.js";
import { layout, moveClip, pieceNear, setAudio, splitAt, totalDuration, visiblePieces } from "../desktop/video/timeline.js";
import { addMedia, parseProject, serializeProject, turnedSize, turnOf } from "../desktop/video/project.js";
import { BUILTIN_CHARACTERS } from "../desktop/characters/catalog.js";
import { MARGIN, textBoxHeight } from "../desktop/video/overlays.js";
import { project60, sampleLevels, sampleProject, sampleTranscript, videoInfo } from "./helpers.mjs";

const state = (project = sampleProject(), extra = {}) => ({
  project,
  transcripts: { m1: sampleTranscript() },
  levels: { m1: sampleLevels() },
  characters: BUILTIN_CHARACTERS,
  title: "시험",
  dirty: false,
  ...extra,
});

const apply = (current, name, args) => {
  const result = runCommand(current, name, args);
  return { result, next: { ...current, project: result.project || current.project } };
};

test("명령 이름: 읽기와 편집", () => {
  assert.ok(isEditCommand("cut") && !isEditCommand("read_project"));
  for (const name of ["read_project", "read_transcript", "list_subtitles", "find_silences", "find_stills", "screen_overview", "audio_levels", "list_characters"]) assert.ok(READ_COMMANDS[name], name);
  for (const name of ["cut", "remove_silence", "remove_stills", "set_volume", "set_loudness", "make_subtitles", "add_subtitles", "edit_subtitles", "delete_subtitles", "set_subtitle_style", "add_character", "add_text", "update_overlay", "remove_overlays"]) {
    assert.ok(EDIT_COMMANDS[name], name);
  }
  assert.throws(() => runCommand(state(), "없는명령", {}), /알 수 없는 명령/);
});

test("읽기: 프로젝트·대본", () => {
  const project = runCommand(state(), "read_project", {}).text;
  assert.match(project, /결과 영상 길이: 0:31\.73/);
  assert.match(project, /대본: 있음 \(문장 4개\)/);
  const transcript = runCommand(state(), "read_transcript", {}).text;
  assert.match(transcript, /\[3\] 0:15\.52–0:19\.06  어, 그러니까, 음, 잠시만요\./);
  assert.match(runCommand(state(undefined, { transcripts: {} }), "read_transcript", {}).text, /transcribe/);
});

test("컷 편집: 대본 문장·낱말·시간 구간으로 자르고, 줄어든 길이를 알린다", () => {
  let current = state();
  let { result, next } = apply(current, "cut", { words: [{ segment: 3, text: "어, 그러니까," }] });
  assert.match(result.text, /낱말 \[3\] '어, 그러니까,'을\(를\) 잘랐어요/);
  assert.ok(totalDuration(next.project) < 31.73 - 1);
  assert.equal(result.marks.length, 1, "자른 자리 하나를 칠한다");
  ({ result, next } = apply(next, "cut", { segments: [1] }));
  assert.match(runCommand(next, "read_transcript", {}).text, /\[1\] \(모두 잘림\)/);
  ({ result, next } = apply(next, "cut", { ranges: [{ start: "0:01", end: "0:02.5" }] }));
  assert.match(result.text, /1\.5초 줄어/);
  assert.throws(() => runCommand(next, "cut", {}), /자를 것을 주세요/);
  assert.throws(() => runCommand(next, "cut", { ranges: [{ start: 0, end: 999 }] }), /모두 잘려요/);
  assert.throws(() => runCommand(next, "cut", { segments: [42] }), /\[42\] 문장이 없어요/);
});

test("무음: 찾기는 바꾸지 않고, 자르기는 말 앞뒤 틈을 남긴다", () => {
  const current = state();
  const found = runCommand(current, "find_silences", { min_silence: 1 });
  assert.equal(found.project, undefined);
  assert.match(found.text, /무음 구간 4개/);
  const { result, next } = apply(current, "remove_silence", { min_silence: 1, padding: 0.15 });
  assert.match(result.text, /무음 4곳/);
  const after = totalDuration(next.project);
  assert.ok(after > 18 && after < 22, `길이 ${after}`);
  // 대본의 말은 모두 남아 있다
  assert.doesNotMatch(runCommand(next, "read_transcript", {}).text.split("\n").slice(1).join("\n"), /~~/);
  assert.match(runCommand(next, "find_silences", { min_silence: 1 }).text, /넘는 무음이 없어요/);
  assert.match(runCommand(state(undefined, { levels: {} }), "find_silences", {}).text, /소리 분석이 아직/);
});

test("음량: 구간을 키우고, 소리를 끄고, 전체를 고르게", () => {
  let { result, next } = apply(state(), "set_volume", { start: 8, end: 13, gain_db: 6 });
  assert.match(result.text, /0:08\.00–0:13\.00의 음량을 \+6dB/);
  assert.deepEqual(
    next.project.clips.map((clip) => clip.gain),
    [0, 6, 0]
  );
  ({ result, next } = apply(next, "set_volume", { mute: true }));
  assert.match(result.text, /영상 전체의 소리를 껐어요/);
  assert.ok(next.project.clips.every((clip) => clip.muted));
  ({ next } = apply(next, "set_loudness", { target_lufs: -16 }));
  assert.deepEqual(next.project.audio, { normalize: true, target: -16 });
  assert.match(runCommand(state(), "audio_levels", {}).text, /말소리 -\d/);
  assert.throws(() => runCommand(state(), "set_volume", {}), /gain_db/);
});

test("자막: 대본으로 만들기 → 고치기 → 모양 → 지우기", () => {
  let { result, next } = apply(state(), "make_subtitles", { max_chars: 20 });
  assert.match(result.text, /자막 8개를 만들었어요/);
  const list = runCommand(next, "list_subtitles", {}).text;
  assert.match(list, /\[1\] 0:00\.08–0:01\.00  안녕하세요/);
  ({ next } = apply(next, "edit_subtitles", { items: [{ id: 1, text: "안녕하세요!" }, { id: 2, start: 2, end: 4.5 }] }));
  assert.equal(next.project.subtitles.find((cue) => cue.id === 1).text, "안녕하세요!");
  const moved = visiblePieces(layout(next.project), next.project.subtitles.find((cue) => cue.id === 2))[0];
  assert.deepEqual([moved.start, moved.end], [2, 4.5]);
  ({ next } = apply(next, "add_subtitles", { items: [{ start: 30, end: 31, text: "끝" }] }));
  assert.equal(next.project.subtitles.length, 9);
  ({ result, next } = apply(next, "set_subtitle_style", { preset: "weniv", size: 7, position: "top" }));
  assert.equal(next.project.subtitleStyle.box, true);
  assert.equal(next.project.subtitleStyle.size, 0.07);
  assert.equal(next.project.subtitleStyle.position, "top");
  ({ next } = apply(next, "delete_subtitles", { from: 29, to: 32 }));
  assert.equal(next.project.subtitles.length, 8);
  ({ next } = apply(next, "delete_subtitles", { all: true }));
  assert.equal(next.project.subtitles.length, 0);
  assert.throws(() => runCommand(next, "edit_subtitles", { items: [{ id: 77, text: "x" }] }), /\[77\]/);
});

test("캐릭터·글자: 이름으로 넣고, 자리·움직임을 고치고, 지운다", () => {
  let { result, next } = apply(state(), "add_character", { character: "라이캣", start: 2, duration: 3 });
  assert.match(result.text, /\[1\] 라이캣 얼굴 0:02\.00–0:05\.00, 오른쪽 아래/);
  const licat = next.project.overlays[0];
  assert.ok(licat.x > 0.8 && licat.y > 0.7 && licat.anim === "bounce");
  ({ result, next } = apply(next, "add_character", { character: "binky", start: "0:10", end: "0:12", position: "bottom-left", size: 30, animation: "slide", flip: true }));
  assert.match(result.text, /빙키 0:10\.00–0:12\.00, 왼쪽 아래.*크기 30%, 아래에서 올라오기, 좌우 뒤집음/);
  ({ result, next } = apply(next, "add_text", { text: "1부 시작", start: 0, end: 3 }));
  assert.match(result.text, /글자 "1부 시작"/);
  ({ result, next } = apply(next, "update_overlay", { id: 1, position: "top-right", animation: "fade" }));
  assert.match(result.text, /오른쪽 위/);
  assert.match(runCommand(next, "read_project", {}).text, /\[2\] 빙키/);
  ({ next } = apply(next, "remove_overlays", { ids: [2, 3] }));
  assert.equal(next.project.overlays.length, 1);
  assert.throws(() => runCommand(next, "add_character", { character: "피카츄", start: 1 }), /캐릭터가 없어요.*라이캣/);
  assert.throws(() => runCommand(next, "add_character", { character: "라이캣", start: 1, position: "아래" }), /position은/);
  assert.match(runCommand(next, "list_characters", {}).text, /라이캣 얼굴/);
});

test("무음: 소리 트랙이 거의 빈 영상은 통째로 자르지 않는다", () => {
  const silent = new Float32Array(3173).fill(-100);
  const result = runCommand(state(undefined, { levels: { m1: silent } }), "remove_silence", {});
  assert.equal(result.project, undefined);
  assert.match(result.text, /소리가 거의 없어 무음 자르기에서 뺐어요/);
});

// ── 손 편집과 같은 문으로 들어오는 명령 (0.9.0) ─────────────────────────

test("클립 옮기기: 번호로 자리를 바꾸고, 자막은 원본에 붙어 함께 간다", () => {
  let current = state(splitAt(splitAt(sampleProject(), 10), 20));
  ({ next: current } = apply(current, "add_subtitles", { items: [{ start: 1, end: 3, text: "앞 자막" }] }));
  const { result, next } = apply(current, "move_clip", { clip: 1, to: 3 });
  assert.deepEqual(next.project.clips.map((clip) => [clip.in, clip.out]), [[10, 20], [20, 31.73], [0, 10]]);
  assert.match(result.text, /클립 1.*3번째 자리/);
  const cue = next.project.subtitles[0];
  assert.deepEqual(visiblePieces(layout(next.project), cue).map((piece) => [Math.round(piece.start * 100) / 100, Math.round(piece.end * 100) / 100]), [[22.73, 24.73]]);
  assert.equal(totalDuration(next.project), totalDuration(current.project));
  assert.equal(runCommand(current, "move_clip", { clip: 2, to: 2 }).project, undefined, "제자리는 바꾸지 않는다");
  assert.throws(() => runCommand(current, "move_clip", { clip: 9, to: 1 }), /클립 번호\(1~3\)/);
  assert.throws(() => runCommand(current, "move_clip", { clip: 1, to: 0 }), /to는/);
});

test("클립 넣기: 원본 구간을 재생 위치에 끼워 넣어 복제·붙여넣기·되살리기를 한다", () => {
  const cutDone = runCommand(state(), "cut", { ranges: [{ start: 5, end: 8 }] }).project;
  // 잘린 5~8초를 그 자리(5초)에 되살린다
  const { result, next } = apply(state(cutDone), "insert_clips", { items: [{ media: "m1", start: 5, end: 8 }], at: 5 });
  assert.match(result.text, /0:05\.00에 넣었어요 \(3\.0초\)/);
  assert.deepEqual(next.project.clips.map((clip) => [clip.in, clip.out]), [[0, 5], [5, 8], [8, 31.73]]);
  assert.equal(totalDuration(next.project), 31.73);
  // 클립 가운데에 넣으면 거기서 나눈다. 음량도 함께 넣는다. 이름으로도 원본을 고른다
  const inside = runCommand(state(), "insert_clips", { items: [{ media: "sample.mp4", start: 0, end: 2, gain_db: -6 }], at: 10 }).project;
  assert.deepEqual(inside.clips.map((clip) => [clip.in, clip.out, clip.gain || 0]), [[0, 10, 0], [0, 2, -6], [10, 31.73, 0]]);
  assert.equal(new Set(inside.clips.map((clip) => clip.id)).size, 3, "번호가 겹치지 않는다");
  // 같은 원본이 두 번 나오면 그 자리에 붙은 자막도 두 번 보인다 (화면과 내보내기가 같은 계산)
  const withCue = runCommand(state(inside), "add_subtitles", { items: [{ start: 0.5, end: 1.5, text: "두 번" }] }).project;
  assert.equal(visiblePieces(layout(withCue), withCue.subtitles[0]).length, 2);
  // 맨 끝 (at 없음)
  assert.equal(runCommand(state(), "insert_clips", { items: [{ media: "m1", start: 0, end: 1 }] }).project.clips.at(-1).out, 1);
  assert.throws(() => runCommand(state(), "insert_clips", { items: [{ media: "m9", start: 0, end: 1 }] }), /원본이 아니에요/);
  assert.throws(() => runCommand(state(), "insert_clips", { items: [{ media: "m1", start: 40, end: 41 }] }), /원본 밖/);
});

test("음량: clip 번호를 주면 그 클립만 바꾸고 나눈 자리를 지킨다", () => {
  const split = splitAt(sampleProject(), 10);
  const once = runCommand(state(split), "set_volume", { clip: 2, gain_db: 4 }).project;
  assert.deepEqual(once.clips.map((clip) => clip.gain || 0), [0, 4]);
  const back = runCommand(state(once), "set_volume", { clip: 2, gain_db: 0 }).project;
  assert.equal(back.clips.length, 2, "0dB로 돌려도 이웃과 합치지 않는다");
  const muted = runCommand(state(once), "set_volume", { clip: "1", mute: true });
  assert.match(muted.text, /클립 1.*소리를 껐어요/);
  assert.equal(muted.project.clips[0].muted, true);
});

test("자막 나누기·합치기: 시각과 글자 자리로 나누고, 같은 원본끼리 합친다", () => {
  let current = state();
  ({ next: current } = apply(current, "add_subtitles", { items: [{ start: 2, end: 6, text: "안녕하세요 반갑습니다" }, { start: 6, end: 8, text: "오늘은" }] }));
  // 시각만 주면 글은 비율에 가까운 띄어쓰기에서
  let { result, next } = apply(current, "split_subtitle", { id: 1, at: 4 });
  assert.match(result.text, /\[1\] "안녕하세요" \/ \[3\] "반갑습니다"/);
  const [first, second] = [next.project.subtitles.find((cue) => cue.id === 1), next.project.subtitles.find((cue) => cue.id === 3)];
  assert.deepEqual([first.start, first.end, second.start, second.end], [2, 4, 4, 6]);
  // 글자 자리만 주면 시간은 비율로
  const byIndex = runCommand(current, "split_subtitle", { id: 1, split_at: 2 }).project.subtitles;
  assert.deepEqual(byIndex.filter((cue) => cue.start < 6).map((cue) => cue.text), ["안녕", "하세요 반갑습니다"]);
  assert.throws(() => runCommand(current, "split_subtitle", { id: 1, at: 7 }), /보이지 않아요/);
  assert.throws(() => runCommand(current, "split_subtitle", { id: 2, split_at: 9 }), /split_at은/);
  // 합치기: 나눈 둘과 다음 자막
  ({ result, next } = apply(next, "merge_subtitles", { ids: [3, 1, 2] }));
  assert.match(result.text, /\[1\] "안녕하세요 반갑습니다 오늘은"/);
  assert.equal(next.project.subtitles.length, 1);
  assert.deepEqual([next.project.subtitles[0].start, next.project.subtitles[0].end], [2, 8]);
  assert.throws(() => runCommand(next, "merge_subtitles", { ids: [1] }), /두 개/);
  assert.throws(() => runCommand(next, "merge_subtitles", { ids: [1, 99] }), /\[99\]/);
});

test("캐릭터·글자 복제: overlayAsArgs로 같은 모양을 다시 넣는다", async () => {
  const { overlayAsArgs } = await import("../desktop/video/overlays.js");
  let current = state();
  ({ next: current } = apply(current, "add_character", { character: "라이캣", start: 2, duration: 3, position: "top-left", size: 25, animation: "slide", flip: true }));
  ({ next: current } = apply(current, "add_text", { text: "제목", start: 0, end: 2, x: 0.3, y: 0.4, color: "#ff0000", box: false }));
  for (const original of current.project.overlays) {
    const { kind, args } = overlayAsArgs(original);
    const copy = runCommand(current, kind === "character" ? "add_character" : "add_text", { ...args, start: 10, end: 12 }).project.overlays.at(-1);
    for (const key of ["kind", "character", "text", "x", "y", "size", "anim", "flip", "color", "box", "boxColor"]) assert.deepEqual(copy[key], original[key], `${original.kind} ${key}`);
  }
});

test("타임라인 계산: 편집점, 달라붙기, 구간을 원본 조각으로", async () => {
  const { editPoints, snapTo, piecesOf } = await import("../desktop/video/timeline.js");
  const project = setAudio(splitAt(sampleProject(), 10), 0, 10, { gain: -3 });
  assert.deepEqual(editPoints(project), [0, 10, 31.73]);
  assert.equal(snapTo(10.04, [0, 10, 20], 0.1), 10);
  assert.equal(snapTo(10.3, [0, 10, 20], 0.1), null);
  assert.equal(snapTo(15.04, [15, 15.1], 0.2), 15);
  assert.deepEqual(piecesOf(project, 8, 12), [{ media: "m1", in: 8, out: 10, gain: -3 }, { media: "m1", in: 10, out: 12 }]);
});

// ── 순서를 바꾸고 복제한 프로젝트에서 자막·캐릭터 (검토 261110: 원본 순서 = 화면 순서, 원본은 한 번만 나온다는 전제가 깨진 곳) ──

const reordered = () => {
  // 60초 영상: [30,60] [0,30] — 뒤 절반을 맨 앞으로
  let p = project60();
  p = splitAt(p, 30);
  return moveClip(p, p.clips[1].id, 0);
};
const plain = (p) => ({ project: p, transcripts: {}, levels: {}, characters: BUILTIN_CHARACTERS, title: "t", dirty: false });

test("순서를 바꾼 뒤 자막 합치기: 원본에서 떨어진 두 자막·사이에 다른 자막이 있는 둘은 합치지 않는다", () => {
  let p = runCommand(plain(reordered()), "add_subtitles", { items: [{ start: 28, end: 29.5, text: "뒤쪽 끝" }, { start: 30.5, end: 32, text: "앞쪽 처음" }, { start: 40, end: 42, text: "가운데" }] }).project;
  // 화면에서는 [1](원본 58초)과 [2](원본 0.5초)가 이웃이지만 원본에서는 0.5–59.5초를 덮게 된다
  const ids = (text) => p.subtitles.find((cue) => cue.text === text).id;
  assert.throws(() => runCommand(plain(p), "merge_subtitles", { ids: [ids("뒤쪽 끝"), ids("앞쪽 처음")] }), /사이에 다른 자막|떨어져 있어요/);
  // 같은 클립 안에서 원본 순서대로 이웃한 둘은 사이의 쉼까지 그 자리에서 이어 보이므로 합친다
  assert.equal(runCommand(plain(p), "merge_subtitles", { ids: [ids("앞쪽 처음"), ids("가운데")] }).project.subtitles.length, 2);
  // 원본에서 이웃이고 사이(쉼)가 그 자리에 보이는 둘은 합친다
  p = runCommand(plain(p), "add_subtitles", { items: [{ start: 42.5, end: 44, text: "바로 뒤" }] }).project;
  const merged = runCommand(plain(p), "merge_subtitles", { ids: [ids("가운데"), ids("바로 뒤")] }).project;
  const cue = merged.subtitles.find((item) => item.text === "가운데 바로 뒤");
  assert.deepEqual([cue.start, cue.end], [10, 14]);
  // 사이에 다른 자막이 있으면 (AI가 건너뛰고 고름)
  const three = runCommand(plain(project60()), "add_subtitles", { items: [{ start: 1, end: 2, text: "가" }, { start: 3, end: 4, text: "나" }, { start: 5, end: 6, text: "다" }] }).project;
  assert.throws(() => runCommand(plain(three), "merge_subtitles", { ids: [1, 3] }), /사이에 다른 자막 \[2\] "나"/);
  // 잘라 낸 곳을 사이에 둔 이웃(원본 틈은 화면에 안 보임)은 합친다
  const cut = runCommand(plain(three), "cut", { ranges: [{ start: 2, end: 3 }] }).project;
  assert.equal(runCommand(plain(cut), "merge_subtitles", { ids: [1, 2] }).project.subtitles.length, 2);
});

test("복제한 클립: 자막은 두 곳에 보이고, 목록·캐릭터 설명·대본은 자리마다 적는다", () => {
  // 60초, 10~20초 클립을 복제해 20초 자리에 하나 더
  let p = runCommand(plain(splitAt(splitAt(project60(), 10), 20)), "insert_clips", { items: [{ media: "m1", start: 10, end: 20 }], at: 20 }).project;
  p = runCommand(plain(p), "add_subtitles", { items: [{ start: 15, end: 17, text: "두 번" }] }).project;
  p = runCommand(plain(p), "add_character", { character: "라이캣", start: 12, duration: 2 }).project;
  const laid = layout(p);
  assert.deepEqual(visiblePieces(laid, p.subtitles[0]).map((piece) => [piece.start, piece.end]), [[15, 17], [25, 27]]);
  assert.match(runCommand(plain(p), "list_subtitles", {}).text, /\[1\] 0:15\.00–0:17\.00, 0:25\.00–0:27\.00  두 번/);
  assert.match(runCommand(plain(p), "read_project", {}).text, /라이캣 얼굴 0:12\.00–0:14\.00, 0:22\.00–0:24\.00/);
  // 범위로 찾기·고르기는 어느 한 자리만 걸쳐도 된다 (첫·끝 자리 사이의 빈 곳으로 재지 않는다)
  assert.match(runCommand(plain(p), "list_subtitles", { from: 21, to: 24 }).text, /자막 1개/);
  assert.doesNotMatch(runCommand(plain(p), "list_subtitles", { from: 21, to: 24 }).text, /두 번/, "18~24초 사이에는 보이지 않는다");
  assert.equal(runCommand(plain(p), "replace_in_subtitles", { find: "두", replace: "세", from: 21, to: 24 }).project, undefined);
  // 시작만 고치면 끝은 그 자리(조각)의 끝 — 다른 자리의 끝(27초)까지 늘어나지 않는다
  const moved = runCommand(plain(p), "edit_subtitles", { items: [{ id: 1, start: 15.5 }] }).project.subtitles[0];
  assert.deepEqual([moved.start, moved.end], [15.5, 17]);
  // 복사·복제 길이는 고른 조각 하나 (Editor.copyOf가 쓰는 pieceNear)
  const piece = pieceNear(visiblePieces(laid, p.subtitles[0]), 26);
  assert.deepEqual([piece.start, piece.end], [25, 27]);
  const dup = runCommand(plain(p), "add_subtitles", { items: [{ start: piece.end, end: piece.end + (piece.end - piece.start), text: "두 번" }] }).project.subtitles.at(-1);
  assert.equal(Math.round((dup.end - dup.start) * 1000) / 1000, 2, "2초 자막의 복제는 2초");
});

test("대본: 순서를 바꾼 클립에 걸친 문장은 보이는 자리마다 적고, from·to는 자리마다 본다", () => {
  const p = reordered();
  const transcript = { media: "m1", segments: [{ id: 0, start: 28, end: 32, text: "걸친 문장", words: [{ w: "걸친", s: 28, e: 29.5, p: 0.9 }, { w: "문장", s: 30.5, e: 32, p: 0.9 }] }] };
  const text = runCommand({ ...plain(p), transcripts: { m1: transcript } }, "read_transcript", {}).text;
  assert.match(text, /\[0\] 0:00\.00–0:02\.00, 0:58\.00–1:00\.00  걸친 문장/);
  assert.doesNotMatch(runCommand({ ...plain(p), transcripts: { m1: transcript } }, "read_transcript", { from: 10, to: 20 }).text, /걸친/);
});

test("자막·캐릭터를 클립 경계에 걸치게 놓으면 가장 긴 원본 조각에 붙고, 0.1초도 안 남으면 알린다", () => {
  let p = addMedia(project60(), videoInfo({ path: "C:\영상\두번째.mp4", name: "두번째.mp4", duration: 20 })).project;
  p = runCommand(plain(p), "add_subtitles", { items: [{ start: 10, end: 12, text: "끌 자막" }] }).project;
  const cue = runCommand(plain(p), "edit_subtitles", { items: [{ id: 1, start: 59.95, end: 61.95 }] }).project.subtitles[0];
  assert.deepEqual([cue.media, cue.start, cue.end], ["m2", 0, 1.95], "m1의 0.05초 대신 m2의 1.95초");
  const overlay = runCommand(plain(p), "add_character", { character: "라이캣", start: 59.95, end: 61.95 }).project.overlays[0];
  assert.equal(overlay.media, "m2");
  // SRT·붙여넣기(add_subtitles)도 경계의 부스러기 조각은 만들지 않는다
  const pasted = runCommand(plain(p), "add_subtitles", { items: [{ start: 59.97, end: 61, text: "붙임" }] }).project.subtitles.filter((item) => item.text === "붙임");
  assert.deepEqual(pasted.map((item) => item.media), ["m2"]);
});

test("작은 고침: 소리만 켜기 글, 글자 크기 2%", () => {
  const muted = runCommand(plain(project60()), "set_volume", { mute: true }).project;
  assert.match(runCommand(plain(muted), "set_volume", { mute: false }).text, /소리를 켰어요/);
  assert.match(runCommand(plain(muted), "set_volume", { clip: 1, mute: false }).text, /클립 1.*소리를 켰어요/);
  const text = runCommand(plain(project60()), "add_text", { text: "작게", start: 0, size: 0.02 }).project.overlays[0];
  assert.equal(text.size, 0.02);
});

// ── 재검토 261111: 잘려서 안 보이는 자막, 두 곳에 보이는 자막 지우기·한쪽 끝, 함께 바뀌는 자리 알리기 ──

const twice = () => {
  // 60초 영상, 원본 0–10초를 20초 자리에 한 번 더 → 원본 5–7초 자막이 0:05와 0:25에 보인다
  let p = runCommand(plain(project60()), "insert_clips", { items: [{ media: "m1", start: 0, end: 10 }], at: 20 }).project;
  return runCommand(plain(p), "add_subtitles", { items: [{ start: 5, end: 7, text: "두 곳" }] }).project;
};

test("합치기: 잘려서 안 보이는 자막을 사이에 둔 두 자막은 합친다", () => {
  let p = runCommand(plain(project60()), "add_subtitles", { items: [{ start: 1, end: 2, text: "앞" }, { start: 3, end: 4, text: "NG" }, { start: 5, end: 6, text: "뒤" }] }).project;
  p = runCommand(plain(p), "cut", { ranges: [{ start: 2.5, end: 4.5 }] }).project;
  const merged = runCommand(plain(p), "merge_subtitles", { ids: [1, 3] });
  assert.ok(merged.project.subtitles.some((cue) => cue.text === "앞 뒤"));
});

test("지우기 from·to: 두 곳에 보이는 자막은 한 자리만 덮어도 지우고, 다른 자리에서도 사라졌다고 알린다", () => {
  const p = twice();
  const result = runCommand(plain(p), "delete_subtitles", { from: 0, to: 10 });
  assert.equal(result.project.subtitles.length, 0);
  assert.match(result.text, /자막 1개를 지웠어요/);
  assert.match(result.text, /자막 \[1\]은\(는\) 복제한 클립처럼 같은 원본을 쓰는 2곳\(0:05\.00, 0:25\.00\)에 보여서, 그 자리들도 함께 사라졌어요/);
  // 구간 경계에 걸쳐 남긴 자막은 까닭을 적는다
  const straddle = runCommand(plain(p), "delete_subtitles", { from: 6, to: 10 });
  assert.equal(straddle.project.subtitles.length, 1);
  assert.match(straddle.text, /자막 0개를 지웠어요[\s\S]*걸친 자막 \[1\]은\(는\) 남겼어요/);
});

test("한쪽 끝만: 두 곳에 보이는 자막의 end만 고치면 그 끝에 맞는 자리를 쓴다", () => {
  const p = twice();
  const cue = runCommand(plain(p), "edit_subtitles", { items: [{ id: 1, end: 27.5 }] }).project.subtitles[0];
  assert.deepEqual([cue.start, cue.end], [5, 7.5], "0:25 자리의 끝을 27.5로 늘림 = 원본 7.5");
  const early = runCommand(plain(p), "edit_subtitles", { items: [{ id: 1, end: 21 }] }).project.subtitles[0];
  assert.ok(early.end > early.start, "시작보다 앞인 자리를 고르지 않는다");
  assert.equal(pieceNear([{ start: 5, end: 7 }, { start: 25, end: 27 }], 21, "end").start, 5);
  assert.equal(pieceNear([{ start: 5, end: 7 }, { start: 25, end: 27 }], 21, "start").start, 25);
});

test("함께 바뀌는 자리 알리기: 고치기·캐릭터 지우기·대본으로 자르기 (한 곳이면 알리지 않는다)", () => {
  const p = twice();
  const edited = runCommand(plain(p), "edit_subtitles", { items: [{ id: 1, text: "고침" }] });
  assert.match(edited.text, /그 자리들도 함께 바뀌었어요/);
  assert.match(edited.shared, /2곳/);
  const single = runCommand(plain(project60()), "add_subtitles", { items: [{ start: 1, end: 2, text: "한 곳" }] }).project;
  const plainEdit = runCommand(plain(single), "edit_subtitles", { items: [{ id: 1, text: "고침" }] });
  assert.equal(plainEdit.shared, undefined);
  assert.doesNotMatch(plainEdit.text, /함께/);
  const withCharacter = runCommand(plain(p), "add_character", { character: "라이캣", start: 5, duration: 2 }).project;
  assert.match(runCommand(plain(withCharacter), "remove_overlays", { ids: [1] }).text, /캐릭터·글자 \[1\].*함께 사라졌어요/);
  // 대본으로 자르기: 원본 5.5–6초가 두 곳에서 잘린다
  const transcript = { media: "m1", segments: [{ id: 0, start: 5, end: 7, text: "음 안녕", words: [{ w: "음", s: 5.5, e: 6, p: 0.9 }, { w: "안녕", s: 6.1, e: 6.8, p: 0.9 }] }] };
  const cut = runCommand({ ...plain(p), transcripts: { m1: transcript } }, "cut", { words: [{ segment: 0, text: "음" }] });
  assert.match(cut.text, /다른 자리에서도 함께 잘랐어요 \(모두 2곳/);
  assert.equal(sourceCutNote(single, [{ media: "m1", ranges: [{ start: 5.5, end: 6 }] }]), null);
});

test("화면 돌리기: 첫 영상을 90° 돌리면 결과 화면도 세로, 네 번이면 처음으로, 저장했다 열어도 남는다", () => {
  let { result, next } = apply(state(), "rotate_video", {});
  assert.match(result.text, /시계 방향으로 90° 돌렸어요\. 결과 화면은 720×1280\(세로\)/);
  assert.equal(next.project.media[0].turn, 90);
  assert.deepEqual(next.project.output, { width: 720, height: 1280, fps: 30 });
  assert.deepEqual(turnedSize(next.project.media[0]), { width: 720, height: 1280 });
  assert.match(runCommand(next, "read_project", {}).text, /1280×720 → 시계 방향 90° 돌려 720×1280/);
  const opened = parseProject(serializeProject(next.project)).project;
  assert.equal(opened.media[0].turn, 90);
  assert.deepEqual(opened.output, next.project.output);
  ({ result, next } = apply(next, "rotate_video", { degrees: 180 }));
  assert.equal(next.project.media[0].turn, 270);
  assert.equal(next.project.output.height, 1280, "180°는 가로·세로가 그대로");
  ({ next } = apply(next, "rotate_video", { degrees: 90 }));
  assert.deepEqual(next.project, sampleProject(), "한 바퀴면 처음 그대로 (turn도 남기지 않는다)");
  for (const degrees of [0, 45, 360, "옆으로"]) assert.throws(() => runCommand(state(), "rotate_video", { degrees }), /degrees/);
  assert.equal(turnOf({ turn: -90 }), 270);
  assert.equal(turnOf({ turn: "이상한 값" }), 0);
});

test("화면 돌리기: 영상이 여럿이면 clip의 원본만 돌리고, 결과 화면은 첫 영상을 따른다", () => {
  const two = addMedia(sampleProject(), videoInfo({ path: "C:\\영상\\휴대폰.mp4", name: "휴대폰.mp4", duration: 10 })).project;
  const second = runCommand(state(two), "rotate_video", { clip: 2, degrees: -90 });
  assert.match(second.text, /'휴대폰\.mp4'을\(를\) 반시계 방향으로 90° 돌렸어요.*1280×720 그대로/);
  assert.deepEqual(second.project.media.map(turnOf), [0, 270]);
  assert.deepEqual(second.project.output, two.output);
  const all = runCommand(state(two), "rotate_video", {});
  assert.deepEqual(all.project.media.map(turnOf), [90, 90]);
  assert.equal(all.project.output.height, 1280);
  // 나눈 클립은 같은 원본이라 함께 선다
  const split = runCommand(state(splitAt(sampleProject(), 10)), "rotate_video", { clip: 2 });
  assert.equal(split.project.output.width, 720);
  assert.equal(split.marks.length, 2);
});

test("화면 돌리기: 넣어 둔 캐릭터·글자는 점 크기를 지키고 새 화면 밖으로 나가지 않는다", () => {
  let current = state();
  current = apply(current, "add_character", { character: "라이캣", start: 0, duration: 3 }).next;
  current = apply(current, "add_text", { text: "아주 긴 제목 글자를 위에 놓아 둡니다", start: 0, end: 3, position: "top" }).next;
  const before = current.project.overlays;
  const after = apply(current, "rotate_video", {}).next.project;
  const [character, text] = after.overlays;
  assert.ok(Math.abs(character.size * 1280 - before[0].size * 720) < 1, "캐릭터 높이(점)는 그대로");
  assert.ok(Math.abs((1 - character.y) * 1280 - (1 - before[0].y) * 720) < 2, "아래 가장자리에서 떨어진 만큼도 그대로");
  const { width, height } = BUILTIN_CHARACTERS.find((item) => item.id === character.character);
  const half = (character.size * 1280 * (width / height)) / 720 / 2;
  assert.ok(character.x + half <= 1.002 && character.x - half >= -0.002, "캐릭터가 화면 안");
  assert.ok(text.size * 1280 <= before[1].size * 720 + 1 && text.x === 0.5);
});

test("글자 넣기: 큰 제목과 두 줄 제목도 위·아래 끝에서 여백을 두고 화면 안에 놓인다", () => {
  for (const [text, size] of [["주문 확인 방법", 9], ["주문 확인 방법\n월요일 아침", 12]]) {
    for (const position of ["top", "bottom"]) {
      const item = apply(state(), "add_text", { text, size, start: 0, end: 3, position }).next.project.overlays[0];
      const half = textBoxHeight(item.text, item.size, item.box) / 2;
      const gap = position === "top" ? item.y - half : 1 - item.y - half;
      assert.ok(Math.abs(gap - MARGIN) < 0.002, `${text.length}자 ${position}: 여백 ${gap}`);
    }
  }
});

test("AI 명령: 배열 항목이 null이면 영어 오류 대신 쉬운 말로 거절하고, 빈 글자 자막은 넣지 않는다", () => {
  const state = { project: project60() };
  const bad = (name, args, pattern) => assert.throws(() => runCommand(state, name, args), (error) => !(error instanceof TypeError) && pattern.test(error.message), name);
  bad("cut", { ranges: [null] }, /1번째 항목이 올바르지 않아요/);
  bad("insert_clips", { items: [{ media: "m1", start: 1, end: 3 }, null] }, /2번째 항목이 올바르지 않아요/);
  bad("add_subtitles", { items: [null] }, /1번째 항목이 올바르지 않아요/);
  bad("add_subtitles", { items: [{ start: 1, end: 2, text: "" }] }, /글자가 비었어요/);
  bad("add_subtitles", { items: [{ start: 1, end: 2, text: "   " }] }, /글자가 비었어요/);
  const added = runCommand(state, "add_subtitles", { items: [{ start: 1, end: 2, text: "안녕" }] });
  bad("edit_subtitles", { items: [null] }, /1번째 항목이 올바르지 않아요/);
  const next = { project: added.project };
  assert.throws(() => runCommand(next, "edit_subtitles", { items: [{ id: added.project.subtitles[0].id, text: " " }] }), /글자가 비었어요/);
  assert.equal(next.project.subtitles.length, 1);
});
