// 음성 인식 다듬기: 그래픽 카드 엔진 고르기·단어장·구간 다시 인식·자신 없는 낱말, 남은 시간 어림, 지어낸 자막 거르기, 자막 찾아 바꾸기
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { createEta, formatRemaining, overallRatio } from "../desktop/video/eta.js";
import { cleanCues, describeCleaning, replaceInCues, subtitlesFromTranscript } from "../desktop/video/subtitles.js";
import { describeTranscript, parseWhisper, replaceSegments, shiftWhisper } from "../desktop/video/transcript.js";
import { layout } from "../desktop/video/timeline.js";
import { runCommand } from "../desktop/video/commands.js";
import { BUILTIN_CHARACTERS } from "../desktop/characters/catalog.js";
import { sampleProject, sampleTranscript } from "./helpers.mjs";

const require = createRequire(import.meta.url);
const stt = require("../desktop/main/stt.cjs");

test("쓰레드는 8개까지 (CPU가 뜨거워지지 않게)", () => {
  assert.equal(stt.threadCount(32), 8);
  assert.equal(stt.threadCount(6), 4);
  assert.equal(stt.threadCount(2), 2);
});

test("단어장 → 앞 문장: 쉼표·줄바꿈으로 나누고 겹친 낱말·따옴표를 뺀다, 200자까지", () => {
  assert.equal(stt.promptFromVocabulary('한칸, 헐크,에임\n징검다리, 헐크, "따옴"'), "한칸, 헐크, 에임, 징검다리, 따옴");
  assert.equal(stt.promptFromVocabulary(["한칸", " 헐크 "]), "한칸, 헐크");
  assert.equal(stt.promptFromVocabulary(""), "");
  assert.ok(stt.promptFromVocabulary(Array.from({ length: 100 }, (_, i) => `낱말${i}`)).length <= 200);
});

test("whisper 인자: 단어장·구간·CPU로", () => {
  const args = stt.whisperArgs({ userDataDir: "C:/u", wav: "C:/u/work/a.wav", model: "small", prompt: "한칸, 헐크", offset: 30, duration: 20.5, gpu: false, threads: 4 });
  assert.deepEqual(args.slice(args.indexOf("--prompt"), args.indexOf("--prompt") + 3), ["--prompt", "한칸, 헐크", "--carry-initial-prompt"]);
  assert.ok(!args.includes("-mc"), "단어장이 있으면 문맥을 끄지 않는다 (끄면 단어장도 버려진다)");
  assert.ok(args.includes("-ng"));
  assert.equal(args[args.indexOf("-ot") + 1], "30000");
  assert.equal(args[args.indexOf("-d") + 1], "20500");
  const plain = stt.whisperArgs({ userDataDir: "C:/u", wav: "C:/u/work/a.wav", model: "small" });
  assert.ok(!plain.includes("--prompt") && !plain.includes("-ng") && !plain.includes("-ot"));
  assert.equal(plain[plain.indexOf("-mc") + 1], "0", "단어장이 없으면 앞 문맥을 끈다 (되풀이 고리 막기)");
});

test("엔진이 고른 장치를 표준 오류에서 읽는다", () => {
  const vulkan = "ggml_vulkan: Found 2 Vulkan devices:\nggml_vulkan: 0 = NVIDIA GeForce RTX 5070 (NVIDIA) | uma: 0\nggml_vulkan: 1 = Intel(R) UHD Graphics 770 (Intel Corporation) | uma: 1\nwhisper_backend_init_gpu: using Vulkan0 backend\n";
  assert.deepEqual(stt.parseDevice(vulkan), { gpu: true, name: "NVIDIA GeForce RTX 5070" });
  assert.deepEqual(stt.parseDevice("whisper_backend_init_gpu: device 0: CPU (type: 0)\nwhisper_backend_init_gpu: no GPU found\n"), { gpu: false, name: "CPU" });
  assert.equal(stt.parseDevice("load_backend: loaded CPU backend"), null);
});

test("엔진 정보: VERSION.txt의 utf8 표시가 있어야 Windows에서 단어장을 넘긴다", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wnv-engine-"));
  const exe = path.join(dir, "whisper-cli.exe");
  fs.writeFileSync(path.join(dir, "VERSION.txt"), "whisper.cpp b5454 vulkan utf8 (MIT)\n");
  assert.deepEqual({ ...stt.engineInfo(exe, "win32"), version: undefined }, { version: undefined, gpu: true, utf8: true });
  fs.writeFileSync(path.join(dir, "VERSION.txt"), "whisper.cpp b5454 cpu (MIT)\n");
  assert.equal(stt.engineInfo(exe, "win32").utf8, false);
  assert.equal(stt.engineInfo(exe, "win32").gpu, false);
  assert.equal(stt.engineInfo(exe, "darwin").utf8, true);
  fs.rmSync(dir, { recursive: true, force: true });
});

/** 가짜 whisper-cli: 그래픽 카드로 돌면 멈추고(-ng 없음), CPU로는 결과를 쓴다 */
const fakeSpawn = (calls) => (engine, args, options) => {
  calls.push(args);
  const child = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stderr.setEncoding = () => {};
  child.kill = () => {};
  setImmediate(() => {
    if (!args.includes("-ng")) {
      child.stderr.emit("data", "ggml_vulkan: 0 = Broken GPU (X) | uma: 0\nwhisper_backend_init_gpu: using Vulkan0 backend\n");
      child.emit("close", 3221225477);
      return;
    }
    child.stderr.emit("data", "whisper_backend_init_gpu: no GPU found\nprogress = 50%\n");
    const base = path.join(options.cwd, args[args.indexOf("-of") + 1]);
    fs.writeFileSync(`${base}.json`, JSON.stringify({ transcription: [] }));
    child.emit("close", 0);
  });
  return child;
};

test("그래픽 카드에서 엔진이 멈추면 CPU로 한 번 더 한다", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wnv-stt-"));
  fs.mkdirSync(path.join(dir, "work"));
  const calls = [];
  const devices = [];
  const json = await stt.runWhisper({ engine: path.join(dir, "whisper-cli.exe"), userDataDir: dir, wav: path.join(dir, "work", "a.wav"), model: "small", spawnImpl: fakeSpawn(calls), onDevice: (device) => devices.push(device) });
  assert.deepEqual(json, { transcription: [] });
  assert.equal(calls.length, 2);
  assert.ok(!calls[0].includes("-ng") && calls[1].includes("-ng"));
  assert.deepEqual(devices.map((item) => [item.gpu, !!item.fallback]), [[true, false], [false, true], [false, false]]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("남은 시간: 준비하는 동안(진행률 0)은 재지 않고, 움직인 뒤 빠르기로 잰다", () => {
  const eta = createEta({ minElapsed: 4, minProgress: 0.01 });
  // 처음 60초 동안 0% (준비) → 그 뒤 10초에 10%
  assert.equal(eta.update(0, 0), null);
  assert.equal(eta.update(0, 60_000), null);
  assert.equal(eta.update(0.02, 61_000), null);
  const left = eta.update(0.12, 71_000);
  assert.ok(Math.abs(left - 88) < 1, `남은 ${left}초`);
  assert.equal(eta.update(1, 80_000), 0);
  assert.equal(formatRemaining(null), "");
  assert.equal(formatRemaining(42), "약 40초");
  assert.equal(formatRemaining(330), "약 6분");
  assert.equal(formatRemaining(3900), "약 1시간 5분");
});

test("여러 영상 전체 진행률: 영상 길이로 무게를 둔다 (거꾸로 가지 않는다)", () => {
  const items = [{ duration: 87 }, { duration: 894 }];
  assert.equal(Math.round(overallRatio(items, 0, 1) * 100), 9);
  assert.equal(Math.round(overallRatio(items, 1, 0) * 100), 9);
  assert.equal(Math.round(overallRatio(items, 1, 0.5) * 100), 54);
  assert.equal(overallRatio(items, 1, 1), 1);
});

test("지어낸 자막 거르기: 되풀이·말할 수 없이 짧은 조각·감탄사뿐, 너무 긴 짧은 글은 끝을 당긴다", () => {
  const cues = [
    { media: "m1", start: 1, end: 3, text: "안녕하세요 여러분" },
    { media: "m1", start: 5, end: 5.1, text: "네임 연습을 할 수 있어요" },
    { media: "m1", start: 6, end: 8, text: "네임 연습을 할 수 있어요" },
    { media: "m1", start: 9, end: 10, text: "네임 연습을 할 수 있어요." },
    { media: "m1", start: 11, end: 12, text: "으으으…읍" },
    { media: "m1", start: 13, end: 13.5, text: "뾰~" },
    { media: "m1", start: 127, end: 138.5, text: "여기있다" },
    { media: "m1", start: 140, end: 141, text: "네" },
    // 다른 영상의 같은 문장, 15초가 지난 같은 문장은 남긴다
    { media: "m2", start: 7, end: 9, text: "네임 연습을 할 수 있어요" },
    { media: "m1", start: 30, end: 32, text: "네임 연습을 할 수 있어요" },
  ];
  const result = cleanCues(cues);
  assert.deepEqual(result.removed.map((item) => item.reason), ["너무 짧음", "되풀이", "소리", "소리"]);
  assert.deepEqual(result.cues.map((cue) => [cue.media, cue.start, cue.text]), [
    ["m1", 1, "안녕하세요 여러분"],
    ["m1", 6, "네임 연습을 할 수 있어요"],
    ["m1", 127, "여기있다"],
    ["m1", 140, "네"],
    ["m2", 7, "네임 연습을 할 수 있어요"],
    ["m1", 30, "네임 연습을 할 수 있어요"],
  ]);
  assert.ok(result.cues[2].end < 131, "여기있다는 짧게");
  assert.equal(describeCleaning(result), "너무 짧음 1, 되풀이 1, 소리 2, 길이 줄임 1");
});

test("자막 만들기는 짧은 자막을 늘리기 전에 거른다 (0.1초 조각이 0.7초로 늘어 살아남지 않게)", () => {
  const project = sampleProject();
  const transcript = {
    media: "m1",
    segments: [
      { id: 1, start: 1, end: 3, text: "첫 문장입니다.", words: [{ w: "첫", s: 1, e: 1.5 }, { w: "문장입니다.", s: 1.5, e: 3 }] },
      { id: 2, start: 4, end: 4.1, text: "에이아이도 있어요", words: [{ w: "에이아이도", s: 4, e: 4.05 }, { w: "있어요", s: 4.05, e: 4.1 }] },
    ],
  };
  const { cues, removed } = subtitlesFromTranscript(project, transcript, {});
  assert.deepEqual(cues.map((cue) => cue.text), ["첫 문장입니다"]);
  assert.equal(removed.length, 1);
  assert.equal(subtitlesFromTranscript(project, transcript, { clean: false }).cues.length, 2);
});

test("자막 찾아 바꾸기: 붙은 조사까지, 낱말 전체만, 정규식, 범위", () => {
  const subtitles = [
    { id: 1, text: "헬크가 나와요" },
    { id: 2, text: "헬크 헬크" },
    { id: 3, text: "무사연볼트" },
  ];
  assert.deepEqual(replaceInCues(subtitles, { find: "헬크", replace: "헐크" }).changed.map((item) => item.after), ["헐크가 나와요", "헐크 헐크"]);
  assert.deepEqual(replaceInCues(subtitles, { find: "헬크", replace: "헐크", wholeWord: true }).changed.map((item) => item.id), [2]);
  assert.deepEqual(replaceInCues(subtitles, { find: "무사연(볼트)", replace: "우사인 $1", regex: true }).changed[0].after, "우사인 볼트");
  assert.deepEqual(replaceInCues(subtitles, { find: "헬크", replace: "헐크", ids: new Set([2]) }).changed.map((item) => item.id), [2]);
  assert.throws(() => replaceInCues(subtitles, { find: "(", replace: "", regex: true }), /정규식/);
});

test("AI 명령 replace_in_subtitles와 make_subtitles의 걸러 낸 목록", () => {
  const project = { ...sampleProject(), subtitles: [{ id: 1, media: "m1", start: 1, end: 2, text: "헬크가 왔다" }, { id: 2, media: "m1", start: 3, end: 4, text: "헬크" }] };
  const state = { project, transcripts: { m1: sampleTranscript() }, characters: BUILTIN_CHARACTERS };
  const result = runCommand(state, "replace_in_subtitles", { find: "헬크", replace: "헐크" });
  assert.deepEqual(result.project.subtitles.map((cue) => cue.text), ["헐크가 왔다", "헐크"]);
  assert.match(result.text, /자막 2개/);
  assert.match(runCommand(state, "replace_in_subtitles", { find: "없는말", replace: "x" }).text, /없어요/);
  const made = runCommand(state, "make_subtitles", {});
  assert.match(made.text, /자막 \d+개를 만들었어요/);
});

test("구간 다시 인식: 결과 시간을 원래 자리로 옮기고, 그 구간의 문장만 바꾼다", () => {
  const json = { transcription: [{ offsets: { from: 500, to: 2000 }, text: " 헐크", tokens: [{ text: " 헐크", offsets: { from: 500, to: 2000 }, t_dtw: 120, p: 0.9 }] }] };
  const moved = shiftWhisper(json, 30);
  assert.deepEqual(moved.transcription[0].offsets, { from: 30500, to: 32000 });
  assert.equal(moved.transcription[0].tokens[0].t_dtw, 3120);
  const transcript = {
    media: "m1",
    segments: [
      { id: 1, start: 10, end: 12, text: "앞", words: [] },
      { id: 2, start: 30, end: 32, text: "헬크", words: [] },
      { id: 3, start: 50, end: 52, text: "뒤", words: [] },
    ],
  };
  const fresh = [{ id: 1, start: 29.5, end: 31, text: "헐크", words: [] }, { id: 2, start: 31, end: 33, text: "입니다", words: [] }, { id: 3, start: 44, end: 46, text: "밖", words: [] }];
  const result = replaceSegments(transcript, fresh, 28, 40);
  assert.deepEqual(result.transcript.segments.map((segment) => [segment.id, segment.text]), [[1, "앞"], [2, "헐크"], [3, "입니다"], [4, "뒤"]]);
  assert.equal(result.removed, 1);
  assert.equal(result.added, 2);
});

test("자신 없는 낱말은 대본에 (?)로 보이고, 머리말이 단어장·구간 다시 인식을 알려 준다", () => {
  const json = {
    transcription: [
      {
        offsets: { from: 0, to: 2000 },
        text: " 헬크가 있습니다",
        tokens: [
          { text: " 헬", offsets: { from: 0, to: 500 }, t_dtw: 30, p: 0.3 },
          { text: "크가", offsets: { from: 500, to: 900 }, t_dtw: 70, p: 0.8 },
          { text: " 있습니다", offsets: { from: 900, to: 2000 }, t_dtw: 150, p: 0.95 },
        ],
      },
    ],
  };
  const segments = parseWhisper(json, { duration: 10 });
  assert.equal(segments[0].words[0].p, 0.3);
  assert.equal(segments[0].words[1].p, undefined);
  const project = sampleProject();
  const { text } = describeTranscript(layout(project), { media: "m1", segments });
  assert.match(text, /헬크가\(\?\) 있습니다/);
  assert.match(text, /vocabulary/);
});

test("replace_in_subtitles: 바꾸면 글이 비는 자막은 그대로 두고 알린다 (빈 자막이 남지 않는다)", () => {
  const project = { ...sampleProject(), subtitles: [{ id: 1, media: "m1", start: 1, end: 2, text: "음" }, { id: 2, media: "m1", start: 3, end: 4, text: "음 안녕 " }] };
  const state = { project, transcripts: { m1: sampleTranscript() }, characters: BUILTIN_CHARACTERS };
  const result = runCommand(state, "replace_in_subtitles", { find: "음", replace: "" });
  assert.deepEqual(result.project.subtitles.map((cue) => cue.text), ["음", "안녕"]);
  assert.match(result.text, /\[1\]/);
  assert.match(result.text, /delete_subtitles/);
  const only = runCommand({ ...state, project: { ...project, subtitles: [project.subtitles[0]] } }, "replace_in_subtitles", { find: "음", replace: "" });
  assert.equal(only.project, undefined);
  assert.match(only.text, /바꾸지 않았어요/);
});
