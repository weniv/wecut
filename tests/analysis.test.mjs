// 소리 크기(무음 찾기)·대본(음성 인식 결과)·자막: 실제 한국어 시험 영상의 whisper.cpp 결과로 확인한다
import test from "node:test";
import assert from "node:assert/strict";
import { autoThreshold, findSilences, loudness, voicedRatio, waveform } from "../desktop/video/levels.js";
import { describeTranscript, findWords, parseWhisper, segmentCutRanges, wordCutRanges } from "../desktop/video/transcript.js";
import { cuesFromOutput, cuesFromTranscript, parseSrt, parseSrtWithSkips, subtitleFrames, toSrt, visibleCues, addCues } from "../desktop/video/subtitles.js";
import { cutSourceRanges, layout } from "../desktop/video/timeline.js";
import { fakeLevels, project60, sampleLevels, sampleProject, sampleTranscript, sampleWhisper } from "./helpers.mjs";

test("무음 찾기: 말 앞뒤에 틈을 남기고, 짧은 쉼은 두고, 처음·끝은 끝까지", () => {
  const levels = fakeLevels(20, [
    [1, 4],
    [4.3, 6],
    [9, 12],
    [12.05, 15],
  ]);
  const threshold = autoThreshold(levels);
  assert.ok(threshold > -70 && threshold < -18, `기준 ${threshold}`);
  const silences = findSilences(levels, { minSilence: 0.6, padding: 0.15 });
  assert.deepEqual(
    silences.map(({ start, end }) => [start, end]),
    [
      [0, 0.85],
      [6.15, 8.85],
      [15.15, 20],
    ]
  );
  // 범위를 주면 그 안만
  assert.deepEqual(findSilences(levels, { from: 7, to: 8 }).map(({ start, end }) => [start, end]), [[7, 8]]);
  assert.ok(voicedRatio(levels, 1, 4) > 0.95);
  assert.ok(voicedRatio(levels, 6.5, 8.5) < 0.01);
  const stats = loudness(levels, 0, 20);
  assert.ok(stats.speech > -20 && stats.speech < -10, JSON.stringify(stats));
  assert.equal(waveform(levels, 0, 20, 20).length, 20);
});

test("whisper.cpp 문장 경계: 앞 문장의 꼬리·긴 쉼이 다음 문장에 끼지 않는다 (whisper는 문장 시간을 맞붙여 낸다)", () => {
  // 실제 말: 0.3–2.3초, 쉼 0.7초, 3.0–4.5초, 쉼, 7.2–8.0초. whisper는 첫 문장 끝을 2.0초로 일찍 끊고 둘째 문장을 2.0초부터 잡았다.
  const levels = fakeLevels(10, [
    [0.3, 2.3],
    [3, 4.5],
    [7.2, 8],
  ]);
  const token = (text, at) => ({ text, t_dtw: Math.round(at * 100), offsets: { from: at * 1000, to: at * 1000 } });
  const json = {
    transcription: [
      { offsets: { from: 0, to: 2000 }, text: " 안녕하세요 위니브입니다", tokens: [token(" 안녕하세요", 0.7), token(" 위니브입니다", 1.6)] },
      { offsets: { from: 2000, to: 5000 }, text: " 오늘은 자막을", tokens: [token(" 오늘은", 3.4), token(" 자막을", 4.2)] },
      // 문장 안에 긴 쉼(4.5–7.2초)이 있고 말은 7.2초부터
      { offsets: { from: 5000, to: 8200 }, text: " 넣어요", tokens: [token(" 넣어요", 7.6)] },
    ],
  };
  const segments = parseWhisper(json, { duration: 10, levels });
  assert.deepEqual(
    segments.map((segment) => [segment.start, segment.end]),
    [
      [0.27, 2.35],
      [2.97, 4.55],
      [7.17, 8.05],
    ],
    "문장은 실제 말소리 앞뒤에 맞는다"
  );
  assert.equal(segments[0].words.at(-1).e, 2.35, "마지막 낱말이 잘리지 않는다");
  assert.equal(segments[1].words[0].s, 2.97, "다음 문장 첫 낱말은 쉼 뒤에서 시작한다");
  // 무음 자르기는 말을 건드리지 않는다
  const silences = findSilences(levels, {});
  for (const word of segments.flatMap((segment) => segment.words)) {
    for (const range of silences) assert.ok(Math.min(word.e, range.end) - Math.max(word.s, range.start) <= 0.001, `${word.w} ${word.s}–${word.e} / 무음 ${range.start}–${range.end}`);
  }
});

test("whisper.cpp 결과 → 문장·낱말 (낱말 시간은 실제 소리와 맞는다)", () => {
  const segments = sampleTranscript().segments;
  assert.equal(segments.length, 4);
  assert.match(segments[0].text, /안녕하세요\. 위니브 영상 편집기 시험 영상입니다\./);
  assert.equal(segments[2].text, "어, 그러니까, 음, 잠시만요.");
  // 시험 영상에서 '위니브'는 1.80초쯤 시작한다 (소리 크기로 잰 값)
  const winiv = segments[0].words.find((word) => word.w === "위니브");
  assert.ok(Math.abs(winiv.s - 1.8) < 0.15, `위니브 ${winiv.s}`);
  // 낱말은 문장 안에서 겹치지 않고 차례대로
  for (const segment of segments) {
    segment.words.forEach((word, index) => {
      assert.ok(word.e >= word.s);
      if (index) assert.ok(word.s >= segment.words[index - 1].e - 1e-6);
    });
  }
});

test("조용한 곳에서 지어낸 문장(환각)은 버린다", () => {
  const json = sampleWhisper();
  json.transcription.push({
    offsets: { from: 30000, to: 31700 },
    text: " 시청해 주셔서 감사합니다.",
    tokens: [{ text: " 시청해", offsets: { from: 30000, to: 30500 }, t_dtw: 3010 }, { text: " 주셔서", t_dtw: 3050 }, { text: " 감사합니다.", t_dtw: 3100 }],
  });
  json.transcription.push({ offsets: { from: 40000, to: 41000 }, text: " 길이 밖", tokens: [{ text: " 길이", t_dtw: 4010 }] });
  const segments = parseWhisper(json, { duration: 31.73, levels: sampleLevels() });
  assert.equal(segments.length, 4);
});

test("대본 읽기·자르기: 잘린 낱말은 ~~ ~~, 문장 자르기는 앞뒤 쉼까지", () => {
  const transcript = sampleTranscript();
  let project = sampleProject();
  const [fillers] = wordCutRanges(transcript, [{ segment: 3, text: "어, 그러니까," }]);
  assert.ok(fillers.start >= 15.4 && fillers.end <= 17.1, JSON.stringify(fillers));
  assert.deepEqual(findWords(transcript.segments[3], "라이캣과 함께"), [2, 3]);
  assert.equal(findWords(transcript.segments[3], "없는 말"), null);
  project = cutSourceRanges(project, "m1", [fillers]);
  const { text } = describeTranscript(layout(project), transcript);
  assert.match(text, /\[3\] 0:\d\d\.\d\d–0:\d\d\.\d\d  ~~어, 그러니까,~~ 음, 잠시만요\./);
  // 문장 3을 통째로 자르면 앞뒤 쉼도 함께 (이웃 말에는 틈을 남긴다)
  const [range] = segmentCutRanges(transcript, [3]);
  assert.ok(range.start > 12.74 && range.start < 15.52, `시작 ${range.start}`);
  assert.ok(range.end > 19.06 && range.end < 22.84, `끝 ${range.end}`);
  project = cutSourceRanges(sampleProject(), "m1", [range]);
  assert.match(describeTranscript(layout(project), transcript).text, /\[3\] \(모두 잘림\)/);
  assert.throws(() => segmentCutRanges(transcript, [99]), /\[99\] 문장이 없어요/);
});

test("자막: 대본으로 만들기, 잘린 말은 빼고, SRT 쓰고 읽기", () => {
  const transcript = sampleTranscript();
  const project = sampleProject();
  const cues = cuesFromTranscript(project, transcript, { maxChars: 20 });
  assert.deepEqual(
    cues.map((cue) => cue.text),
    ["안녕하세요", "위니브 영상 편집기 시험 영상입니다", "오늘은 무음 구간을 자르고", "자막을 넣는 방법을 알아보겠습니다", "어 그러니까 음 잠시만요", "다시 하겠습니다", "라이캣과 함께 영상을 만들어 봅시다", "감사합니다"]
  );
  assert.ok(cues.every((cue) => cue.text.length <= 20));
  // '어, 그러니까,'를 자르면 자막에서도 빠진다
  const cut = cutSourceRanges(project, "m1", wordCutRanges(transcript, [{ segment: 3, text: "어, 그러니까," }]));
  assert.ok(cuesFromTranscript(cut, transcript).some((cue) => cue.text === "음 잠시만요"));
  // 출력 시간 SRT
  const withCues = { ...cut, subtitles: addCues([], cuesFromTranscript(cut, transcript)).subtitles };
  const srt = toSrt(withCues);
  assert.match(srt, /^1\n00:00:00,080 --> 00:00:01,000\n안녕하세요\n/);
  const items = parseSrt(`﻿${srt.replace(/\n/g, "\r\n")}`);
  assert.equal(items.length, visibleCues(withCues).length);
  assert.equal(items[0].text, "안녕하세요");
  // SRT 시간(출력)으로 다시 넣으면 같은 자리에 보인다
  const back = cuesFromOutput(cut, [items[4]]);
  assert.equal(back.length, 1);
  assert.equal(subtitleFrames(withCues).length, visibleCues(withCues).length);
});

test("자막 장면: 겹치는 자막은 한 장면에 함께", () => {
  const project = { ...project60(), subtitles: addCues([], [{ media: "m1", start: 1, end: 4, text: "가" }, { media: "m1", start: 3, end: 5, text: "나" }]).subtitles };
  assert.deepEqual(
    subtitleFrames(project).map((frame) => [frame.start, frame.end, frame.cues.map((cue) => cue.text).join("+")]),
    [
      [1, 3, "가"],
      [3, 4, "가+나"],
      [4, 5, "나"],
    ]
  );
});

test("SRT 왕복: 자막 안 빈 줄은 한 줄바꿈으로 줄고, 글 속 <>는 남고, 서식 태그만 지워진다", () => {
  const project = project60();
  const media = project.media[0].id;
  const withCues = { ...project, subtitles: addCues(project.subtitles, [
    { start: 1, end: 2, text: "첫 줄\n\n둘째 줄" },
    { start: 3, end: 4, text: "if a<b and c>d" },
    { start: 5, end: 6, text: "   " },
    { start: 7, end: 8, text: "끝" },
  ].map((cue) => ({ ...cue, media }))).subtitles };
  const items = parseSrt(toSrt(withCues));
  assert.deepEqual(items.map((item) => item.text), ["첫 줄\n둘째 줄", "if a<b and c>d", "끝"]);
  assert.equal(parseSrt("1\n00:00:01,000 --> 00:00:02,000\n<i>기울임</i> <font color=\"red\">빨강</font>\n")[0].text, "기울임 빨강");
});

test("SRT 가져오기: <br>는 줄바꿈으로, ASS 꾸밈·흔한 HTML 글자는 정리하고 a<b and c>d는 둔다", () => {
  const one = (body) => parseSrt(`1\n00:00:01,000 --> 00:00:02,000\n${body}\n`)[0].text;
  assert.equal(one("첫 줄<br>둘째 줄"), "첫 줄\n둘째 줄");
  assert.equal(one("첫 줄<br/>둘째 줄<BR />셋째"), "첫 줄\n둘째 줄\n셋째");
  assert.equal(one("{\\an8}위쪽 자막"), "위쪽 자막");
  assert.equal(one("{\\pos(10,20)}{\\i1}글"), "글");
  assert.equal(one("Tom &amp; Jerry &lt;3 &quot;hi&quot;&nbsp;끝"), "Tom & Jerry <3 \"hi\" 끝");
  assert.equal(one("if a<b and c>d"), "if a<b and c>d");
});

test("SRT 가져오기: 글 속 {\\n}·{\\d+}·&amp;는 지우지 않고, 꾸밈만 빈 블록은 건너뛰며, 내보내기 왕복에서 글이 그대로예요", () => {
  const one = (body) => parseSrt(`1\n00:00:01,000 --> 00:00:02,000\n${body}\n`)[0].text;
  assert.equal(one("함수 {\\n} 와 {\\d+} 끝"), "함수 {\\n} 와 {\\d+} 끝");
  assert.equal(one("{\\an8}{\\pos(10,20)}{\\b1}{\\c&HFFFFFF&}{\\fs40}글{\\r}"), "글");
  const base = sampleProject();
  const m = "m1";
  const tricky = "코드 &amp; &lt;b&gt; {\\n} a<b";
  const cues = addCues(base.subtitles, [{ media: m, start: 1, end: 2, text: tricky }]).subtitles;
  const items = parseSrt(toSrt({ ...base, subtitles: cues }));
  assert.equal(items[0].text, tricky);
  assert.equal(parseSrtWithSkips("1\n00:00:01,000 --> 00:00:02,000\n{\\an8}\n\n2\n00:00:03,000 --> 00:00:04,000\n글\n").skipped, 1);
  assert.deepEqual(parseSrt("1\n00:00:01,000 --> 00:00:02,000\n{\\an8}\n").length, 0);
});
