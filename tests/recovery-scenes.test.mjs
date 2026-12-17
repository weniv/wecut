// 복구 파일(저장하지 않은 편집)과 장면 바뀌는 곳 찾기
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { findSceneChanges, MOTION_RATE } from "../desktop/video/motion.js";
import { runCommand } from "../desktop/video/commands.js";
import { BUILTIN_CHARACTERS } from "../desktop/characters/catalog.js";
import { sampleProject } from "./helpers.mjs";

const require = createRequire(import.meta.url);
const { createRecovery, KEEP_DAYS } = require("../desktop/main/recovery.cjs");

test("복구 파일: 적고, 목록(열린 탭 것은 빼고), 읽고, 지운다. 오래된 것·깨진 것은 저절로 지운다", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wnv-recovery-"));
  const recovery = createRecovery(path.join(dir, "recovery"));
  assert.deepEqual(recovery.list(), []);
  await recovery.write("a1-3", { text: '{"format":"wecut"}', filePath: "D:/영상/한칸.wnv", title: "한칸", mediaPaths: ["D:/영상/a.mp4"] });
  await recovery.write("b2-4", { text: "{}", filePath: null, title: "새 프로젝트" });
  assert.deepEqual(recovery.list().map((entry) => entry.id).sort(), ["a1-3", "b2-4"]);
  assert.deepEqual(recovery.list({ skip: ["b2-4"] }).map((entry) => [entry.id, entry.filePath, entry.title]), [["a1-3", "D:/영상/한칸.wnv", "한칸"]]);
  assert.equal(await recovery.read("a1-3"), '{"format":"wecut"}');
  // 같은 탭은 덮어쓴다
  await recovery.write("a1-3", { text: "두 번째", filePath: "D:/영상/한칸.wnv", title: "한칸" });
  assert.equal(await recovery.read("a1-3"), "두 번째");
  await recovery.clear("b2-4");
  assert.deepEqual(recovery.list().map((entry) => entry.id), ["a1-3"]);
  // KEEP_DAYS보다 오래되면 목록에서 빠지고 지워진다
  assert.deepEqual(recovery.list({ now: Date.now() + (KEEP_DAYS + 1) * 86400000 }), []);
  const cleanupDeadline = Date.now() + 5000;
  while (fs.readdirSync(path.join(dir, "recovery")).length && Date.now() < cleanupDeadline) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(fs.readdirSync(path.join(dir, "recovery")), []);
  // 짝이 맞지 않는(글이 없는) 것도 지운다
  fs.writeFileSync(path.join(dir, "recovery", "x.json"), JSON.stringify({ savedAt: new Date().toISOString() }));
  assert.deepEqual(recovery.list(), []);
  // 이상한 id도 폴더 밖으로 나가지 않는다
  await recovery.write("../../밖", { text: "x" });
  assert.ok(fs.readdirSync(path.join(dir, "recovery")).every((name) => !name.includes("..") || name.startsWith("..")));
  assert.ok(!fs.existsSync(path.join(dir, "밖.wnv")));
  fs.rmSync(dir, { recursive: true, force: true });
});

/** 초마다 [바뀐 점 비율]로 움직임 자료를 만든다 (0.1초 단위) */
const motionOf = (seconds, at) => Float32Array.from({ length: seconds * MOTION_RATE }, (_, i) => at(i / MOTION_RATE, i));

test("장면 바뀌는 곳: 계속 움직이는 화면에서 크게 튄 곳만, 밝기 바뀜, 멈춤 시작·다시 움직임", () => {
  // 게임 화면: 늘 10~15% 움직이고, 20초에 장면이 넘어가고(90%), 40~45초는 멈춘 메뉴 화면
  const motion = motionOf(60, (t, i) => (Math.abs(t - 20) < 0.05 ? 0.9 : t >= 40 && t < 45 ? 0 : 0.1 + 0.05 * Math.sin(i)));
  // 30초에 밝기가 확 바뀐다 (0.3 → 0.8)
  const brightness = motionOf(60, (t) => (t < 30 ? 0.3 : 0.8));
  const events = findSceneChanges(motion, brightness, {});
  const kinds = events.map((event) => [Math.round(event.time), event.kind]);
  assert.deepEqual(kinds, [
    [20, "cut"],
    [30, "light"],
    [40, "stop"],
    [45, "move"],
  ]);
  assert.equal(events[0].change, 0.9);
  assert.ok(events[1].change > 0.4);
  // 늘 크게 움직이는 화면(40~50%)의 튐은 장면 바뀜이 아니다
  const busy = motionOf(30, (t, i) => 0.4 + 0.1 * Math.sin(i * 1.3));
  assert.deepEqual(findSceneChanges(busy, null, {}).filter((event) => event.kind === "cut"), []);
  // 범위
  assert.deepEqual(findSceneChanges(motion, brightness, { from: 25, to: 35 }).map((event) => event.kind), ["light"]);
});

test("AI 명령 find_scenes: 결과 영상 시각으로, 영상 이음매도", () => {
  const project = sampleProject();
  const motion = motionOf(Math.ceil(project.media[0].duration), (t, i) => (Math.abs(t - 3) < 0.05 ? 0.8 : 0.08 + 0.02 * Math.sin(i)));
  const state = { project, transcripts: {}, motion: { m1: motion }, brightness: {}, characters: BUILTIN_CHARACTERS };
  const result = runCommand(state, "find_scenes", {});
  assert.match(result.text, /장면이 바뀌는 곳 \d+곳/);
  assert.match(result.text, /0:03\.0 {2}장면 바뀜 \(화면 80%\)/);
  assert.match(runCommand({ ...state, motion: {} }, "find_scenes", {}).text, /화면 분석이 아직/);
});
