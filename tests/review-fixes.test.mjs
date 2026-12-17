// 코드 검토에서 찾은 것 고친 뒤의 시험: 구간 다시 인식 경계, 찾아 바꾸기의 $, 판 모르는 엔진, 복구 파일 쓰기·지우기 차례
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { expandRange, replaceSegments } from "../desktop/video/transcript.js";
import { replaceInCues } from "../desktop/video/subtitles.js";

const require = createRequire(import.meta.url);
const stt = require("../desktop/main/stt.cjs");
const { createRecovery } = require("../desktop/main/recovery.cjs");

const transcript = {
  media: "m1",
  segments: [
    { id: 1, start: 2, end: 5, text: "앞", words: [] },
    { id: 2, start: 8, end: 12, text: "A", words: [] },
    { id: 3, start: 13, end: 15, text: "B", words: [] },
    { id: 4, start: 18.5, end: 23, text: "C", words: [] },
    { id: 5, start: 30, end: 33, text: "뒤", words: [] },
  ],
};

test("구간 다시 인식: 걸친 옛 문장까지 넓히고, 걸친 문장은 모두 바꾼다 (낱말이 사라지거나 두 번 나오지 않게)", () => {
  // [10, 20)을 부탁하면 A(8~12)·C(18.5~23)에 걸치므로 8~23을 다시 인식한다
  const span = expandRange(transcript, 10, 20);
  assert.deepEqual(span, { start: 8, end: 23 });
  const fresh = [
    { id: 1, start: 7.6, end: 8.1, text: "앞 꼬리", words: [] }, // 가운데가 구간 밖 → 넣지 않는다
    { id: 2, start: 8, end: 12, text: "A'", words: [] },
    { id: 3, start: 13, end: 15, text: "B'", words: [] },
    { id: 4, start: 18.5, end: 23, text: "C'", words: [] },
  ];
  const result = replaceSegments(transcript, fresh, span.start, span.end);
  assert.deepEqual(result.transcript.segments.map((segment) => segment.text), ["앞", "A'", "B'", "C'", "뒤"]);
  assert.equal(result.removed, 3);
  assert.equal(result.added, 3);
  assert.deepEqual(result.transcript.segments.map((segment) => segment.id), [1, 2, 3, 4, 5]);
  // 걸치는 문장이 없으면 그대로
  assert.deepEqual(expandRange(transcript, 25, 28), { start: 25, end: 28 });
});

test("찾아 바꾸기: 정규식을 끄면 바꿀 글의 $&·$$를 그대로 넣는다", () => {
  const cues = [{ id: 1, text: "가격 100" }];
  assert.equal(replaceInCues(cues, { find: "100", replace: "$$ 100" }).changed[0].after, "가격 $$ 100");
  assert.equal(replaceInCues(cues, { find: "100", replace: "[$&]" }).changed[0].after, "가격 [$&]");
  assert.equal(replaceInCues(cues, { find: "(\\d+)", replace: "[$1]", regex: true }).changed[0].after, "가격 [100]");
});

test("판을 모르는 엔진(직접 깐 Homebrew 등)에는 --carry-initial-prompt를 넘기지 않는다", () => {
  const args = stt.whisperArgs({ userDataDir: "C:/u", wav: "C:/u/work/a.wav", model: "small", prompt: "헐크", carry: false });
  assert.ok(args.includes("--prompt") && !args.includes("--carry-initial-prompt"));
});

test("복구 파일: 같은 탭의 쓰기·지우기는 부른 차례대로 (저장 직후 늦게 끝난 쓰기가 되살리지 않게), clearSync는 바로 지운다", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wnv-recovery-order-"));
  const recovery = createRecovery(path.join(dir, "recovery"));
  const writes = [recovery.write("t1", { text: "하나" }), recovery.write("t1", { text: "둘" })];
  const cleared = recovery.clear("t1");
  await Promise.all([...writes, cleared]);
  assert.deepEqual(recovery.list(), [], "마지막에 부른 지우기가 이긴다");
  await recovery.write("t2", { text: "셋" });
  assert.equal(recovery.list().length, 1);
  recovery.clearSync("t2");
  assert.deepEqual(fs.readdirSync(path.join(dir, "recovery")).filter((name) => !name.endsWith(".tmp")), []);
  await new Promise((resolve) => setTimeout(resolve, 30));
  fs.rmSync(dir, { recursive: true, force: true });
});
