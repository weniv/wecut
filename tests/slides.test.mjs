// 장표(video/slides.js, add_slides 명령): HTML 문서 만들기, 발표 파일, AI가 준 장표 확인, 말에 맞춰 얹기
import test from "node:test";
import assert from "node:assert/strict";
import { checkSlides, deckHtml, deckId, isDeckId, isSlideId, slideCharacterId, slideDocument, SLIDE_WIDTH } from "../desktop/video/slides.js";
import { runCommand } from "../desktop/video/commands.js";
import { layout, totalDuration, visiblePieces } from "../desktop/video/timeline.js";
import { BUILTIN_CHARACTERS } from "../desktop/characters/catalog.js";
import { sampleProject, sampleTranscript } from "./helpers.mjs";

const deck = deckId(new Date(2026, 9, 11, 14, 30, 5), 0.5);
const slide = (number) => ({ id: slideCharacterId(deck, number), name: `장표 ${number} · 시험`, description: "AI가 만든 장표", width: 1920, height: 1080, slide: true });
const state = (extra = {}) => ({
  project: sampleProject(),
  transcripts: { m1: sampleTranscript() },
  characters: [...BUILTIN_CHARACTERS, slide(1), slide(2), slide(3)],
  title: "시험",
  ...extra,
});

test("장표 이름: 묶음·장 id", () => {
  assert.equal(deck, "20261011-143005-7fff");
  assert.ok(isDeckId(deck));
  assert.ok(!isDeckId("../x"));
  assert.ok(isSlideId(slideCharacterId(deck, 12)));
  assert.ok(!isSlideId("licat"));
});

test("장표 문서: 조각은 감싸고, 문서 전체는 머리에 기본 서식을 끼운다", () => {
  const fragment = slideDocument({ html: "<h1>제목</h1>", css: "h1 { font-size: 96px; }", fontUrl: "file:///font.ttf", title: "a" });
  assert.match(fragment, /^<!DOCTYPE html>/);
  assert.match(fragment, /@font-face \{ font-family: "Pretendard"; src: url\("file:\/\/\/font\.ttf"\)/);
  assert.match(fragment, new RegExp(`width: ${SLIDE_WIDTH}px`));
  assert.match(fragment, /<style>h1 \{ font-size: 96px; \}<\/style>/);
  assert.match(fragment, /<body><h1>제목<\/h1><\/body>/);
  const full = slideDocument({ html: '<html lang="en"><head><title>x</title></head><body>본문</body></html>' });
  assert.match(full, /<head><meta charset="utf-8"><style>/);
  assert.match(full, /<title>x<\/title><\/head><body>본문/);
  const noHead = slideDocument({ html: "<html><body>본문</body></html>" });
  assert.match(noHead, /^<html><head><meta charset="utf-8">/);
  // <header>를 <head>로 잘못 보지 않는다
  assert.match(slideDocument({ html: "<html><header>머리글</header></html>" }), /^<html><head><meta/);
});

test("발표 파일: 장마다 iframe(srcdoc), 따옴표·꺾쇠는 이스케이프", () => {
  const html = deckHtml({ title: "강의 <1>", slides: [{ html: '<p class="a">하나</p>' }, { html: "<p>둘 & 셋</p>" }] });
  assert.equal((html.match(/<iframe /g) || []).length, 2);
  assert.match(html, /<title>강의 &lt;1&gt;<\/title>/);
  assert.match(html, /srcdoc="[^"]*&lt;p class=&quot;a&quot;&gt;하나/);
  assert.match(html, /둘 &amp; 셋/);
  assert.match(html, /ArrowRight/);
});

test("AI가 준 장표 확인", () => {
  assert.throws(() => checkSlides([]), /하나 이상/);
  assert.throws(() => checkSlides([{ start: 0, html: " " }]), /비었어요/);
  assert.throws(() => checkSlides([{ html: "<p>x</p>" }]), /start/);
  assert.throws(() => checkSlides([{ start: 0, html: "x".repeat(300 * 1024) }]), /너무 커요/);
  assert.throws(() => checkSlides(Array.from({ length: 61 }, () => ({ start: 0, html: "x" }))), /60장/);
  assert.deepEqual(checkSlides([{ start: "0:10", end: 20, html: "<p>a</p>" }]), [{ html: "<p>a</p>", start: "0:10", end: 20 }]);
});

test("add_slides: 말에 맞춰 차례로, 다음 장표까지 보이고 마지막은 끝까지, 캐릭터 아래에 깔린다", () => {
  let current = state();
  current = { ...current, project: runCommand(current, "add_character", { character: "라이캣", start: 1 }).project };
  const total = totalDuration(current.project);
  const result = runCommand(current, "add_slides", {
    slides: [
      { character: slide(2).id, start: 12 },
      { character: slide(1).id, start: 0 },
      { character: slide(3).id, start: "0:20", end: 25 },
    ],
  });
  const overlays = result.project.overlays;
  assert.equal(overlays.length, 4);
  assert.deepEqual(overlays.slice(0, 3).map((item) => item.character), [slide(1).id, slide(2).id, slide(3).id]);
  assert.equal(overlays[3].character, "licat-face", "장표는 먼저 넣은 캐릭터 아래(앞쪽)에 놓인다");
  const laid = layout(result.project);
  const spans = overlays.slice(0, 3).map((item) => visiblePieces(laid, item)[0]);
  assert.deepEqual(spans.map((piece) => [piece.start, piece.end]), [[0, 12], [12, 20], [20, 25]]);
  assert.ok(overlays.slice(0, 3).every((item) => item.size === 1 && item.x === 0.5 && item.y === 0.5 && item.anim === "fade"));
  assert.match(result.text, /장표 3장을 화면 가득/);
  assert.match(result.text, /장표 1 · 시험 0:00\.00–0:12\.00/);
  assert.equal(result.label, "장표 넣기");
  // 마지막 장표는 영상 끝까지
  const last = runCommand(state(), "add_slides", { slides: [{ character: slide(1).id, start: 30 }] });
  assert.ok(Math.abs(visiblePieces(layout(last.project), last.project.overlays[0])[0].end - total) < 0.01);
});

test("add_slides: 오른쪽에 크게, 잘못된 장표·시각·자리", () => {
  const side = runCommand(state(), "add_slides", { layout: "side", slides: [{ character: slide(1).id, start: 0 }] }).project.overlays[0];
  assert.equal(side.size, 0.62);
  assert.ok(side.x > 0.6 && side.y === 0.5);
  assert.throws(() => runCommand(state(), "add_slides", { slides: [{ character: "licat", start: 0 }] }), /장표\(licat\)를 찾지 못했어요/);
  assert.throws(() => runCommand(state(), "add_slides", { slides: [{ character: slide(1).id, start: 99 }] }), /영상 길이/);
  assert.throws(() => runCommand(state(), "add_slides", { slides: [{ character: slide(1).id, start: 5, end: 3 }] }), /앞이에요/);
  assert.throws(() => runCommand(state(), "add_slides", { layout: "grid", slides: [{ character: slide(1).id, start: 0 }] }), /layout은/);
  assert.throws(() => runCommand(state(), "add_slides", { slides: [] }), /장표를 주세요/);
});

test("캐릭터 목록·찾기에는 장표가 끼지 않는다", () => {
  const text = runCommand(state(), "list_characters", {}).text;
  assert.match(text, /라이캣/);
  assert.doesNotMatch(text, /장표/);
  // '장표'라는 이름의 캐릭터를 찾을 때 장표가 잡히지 않는다
  assert.throws(() => runCommand(state(), "add_character", { character: "장표", start: 0 }), /캐릭터가 없어요/);
});
