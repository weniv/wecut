// 저장은 있는 파일 위로 rename하지 않는다 (rclone W: 드라이브에서 옛 내용으로 되돌아가는 문제)
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const { replaceFile } = require("../desktop/main/fileReplace.cjs");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "wecut-replace-"));

test("swap 방식은 있는 파일 위로 rename하지 않고 새 내용으로 바꾼다", async () => {
  process.env.WECUT_REPLACE_MODE = "swap";
  const dir = tmp();
  const real = fs.promises.rename;
  const onto = [];
  fs.promises.rename = async (from, to) => { onto.push(fs.existsSync(to)); return real(from, to); };
  try {
    const target = path.join(dir, "a.wnv"), temp = path.join(dir, ".a.wnv.1.tmp");
    fs.writeFileSync(target, "old");
    fs.writeFileSync(temp, "new");
    await replaceFile(temp, target);
    assert.equal(fs.readFileSync(target, "utf8"), "new");
    assert.ok(onto.every((exists) => !exists), "있는 파일 위로 rename했어요");
    assert.deepEqual(fs.readdirSync(dir), ["a.wnv"]);
    // 없는 파일에도 저장된다
    const fresh = path.join(dir, "b.wnv");
    fs.writeFileSync(temp, "first");
    await replaceFile(temp, fresh);
    assert.equal(fs.readFileSync(fresh, "utf8"), "first");
  } finally {
    fs.promises.rename = real;
    delete process.env.WECUT_REPLACE_MODE;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("swap 방식에서 두 번째 rename이 실패하면 원본을 되돌린다", async () => {
  process.env.WECUT_REPLACE_MODE = "swap";
  const dir = tmp();
  const real = fs.promises.rename;
  fs.promises.rename = async (from, to) => {
    if (to.endsWith("a.wnv") && from.endsWith(".tmp")) throw Object.assign(new Error("denied"), { code: "ENOSPC" });
    return real(from, to);
  };
  try {
    const target = path.join(dir, "a.wnv"), temp = path.join(dir, ".a.wnv.1.tmp");
    fs.writeFileSync(target, "old");
    fs.writeFileSync(temp, "new");
    await assert.rejects(replaceFile(temp, target), { code: "ENOSPC" });
    assert.equal(fs.readFileSync(target, "utf8"), "old");
  } finally {
    fs.promises.rename = real;
    delete process.env.WECUT_REPLACE_MODE;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("main.cjs doc:save는 replaceFile로 바꿔 끼운다", () => {
  const src = fs.readFileSync(new URL("../desktop/main/main.cjs", import.meta.url), "utf8");
  assert.match(src, /await replaceFile\(temp, filePath\)/);
  assert.doesNotMatch(src, /rename\(temp, filePath\)/);
});

test("swap 중 두 번째 rename도 되돌리기도 실패하면 오류에 숨은 원본 경로를 알려요", async () => {
  process.env.WECUT_REPLACE_MODE = "swap";
  const dir = tmp();
  const real = fs.promises.rename;
  const target = path.join(dir, "a.wnv"), temp = path.join(dir, ".a.wnv.1.tmp");
  fs.writeFileSync(target, "old");
  fs.writeFileSync(temp, "new");
  fs.promises.rename = async (from, to) => {
    if (from === temp || to === target) throw Object.assign(new Error("fail"), { code: "EIO" });
    return real(from, to);
  };
  try {
    await assert.rejects(() => replaceFile(temp, target), (error) => {
      assert.match(error.message, /\.old/);
      assert.equal(error.code, "EIO");
      return true;
    });
    assert.ok(fs.readdirSync(dir).some((name) => name.endsWith(".old")));
  } finally {
    fs.promises.rename = real;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
