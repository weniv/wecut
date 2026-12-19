// 저장 실패 문구: 원인별 해요체, 영어 원문을 그대로 보이지 않는다
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";

const require = createRequire(import.meta.url);
const { saveErrorMessage } = require("../desktop/main/fileErrors.cjs");

test("저장 오류 문구", () => {
  assert.match(saveErrorMessage({ code: "EACCES" }), /권한/);
  assert.match(saveErrorMessage({ code: "EBUSY", message: "resource busy" }), /열려 있거나/);
  assert.match(saveErrorMessage({ code: "ENOSPC", message: "no space left" }), /공간이 부족/);
  const other = saveErrorMessage({ code: "EWHATEVER", message: "boom" });
  assert.match(other, /^저장하지 못했어요\./);
});

test("main.cjs: 저장이 실패하면 임시 파일을 지운다", () => {
  const src = fs.readFileSync(new URL("../desktop/main/main.cjs", import.meta.url), "utf8");
  assert.match(src, /fs\.promises\.rm\(temp, \{ force: true \}\)[\s\S]{0,80}saveErrorMessage\(error\)/);
});

test("내보내기 오류 문구: 대표 영어 문구는 우리말로, 모르는 것은 원문 없이 일반 안내", () => {
  const { exportErrorMessage } = require("../desktop/main/fileErrors.cjs");
  assert.match(exportErrorMessage("av_interleaved_write_frame(): No space left on device"), /공간이 부족/);
  assert.match(exportErrorMessage("out.mp4: Permission denied"), /권한/);
  assert.match(exportErrorMessage("Invalid data found when processing input"), /문제가 있었어요/);
  const other = exportErrorMessage("Conversion failed! weird_filter blah");
  assert.match(other, /^내보내지 못했어요\./);
  assert.doesNotMatch(other, /weird_filter|Conversion/);
});

test("저장 오류 기본 문구에 영어 원문을 붙이지 않는다", () => {
  assert.doesNotMatch(saveErrorMessage({ code: "EWHATEVER", message: "boom exploded" }), /boom/);
});

test("원본을 되돌리지 못하면 화면 문구에 남은 원본·임시 파일 경로가 들어 있다", () => {
  const error = Object.assign(new Error("x"), { code: "EPERM", asidePath: "W:/a/.p.wnv.1.old", tempPath: "W:/a/.p.wnv.1.tmp" });
  const text = saveErrorMessage(error);
  assert.ok(text.includes("W:/a/.p.wnv.1.old") && text.includes("W:/a/.p.wnv.1.tmp"));
});
