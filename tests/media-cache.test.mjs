// 타임라인 그림·소리 크기 캐시: 실패한 결과를 영구히 남기지 않는다
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const media = require("../desktop/main/media.cjs");

test("타임라인 그림: 없는 파일은 오류를 던지고 done.json을 남기지 않아, 같은 열쇠로 정상 영상을 읽으면 그림이 나온다", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wecut-thumbs-"));
  try {
    const file = path.join(dir, "a.mp4");
    const info = { path: file, name: "a.mp4", duration: 2, hasVideo: true, hasAudio: false, size: 1, mtimeMs: 1 };
    const cache = path.join(dir, "cache");
    await assert.rejects(media.thumbnails(info, cache));
    const doneFiles = fs.existsSync(cache) ? fs.readdirSync(cache, { recursive: true }).filter((n) => String(n).endsWith("done.json")) : [];
    assert.equal(doneFiles.length, 0);
    const { code } = await media.run(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=160x90:rate=10:duration=2", "-pix_fmt", "yuv420p", file]);
    assert.equal(code, 0);
    const result = await media.thumbnails(info, cache);
    assert.ok(result.count > 0);
    // 다시 불러도 같은 결과 (정상 결과는 캐시에 남는다)
    assert.equal((await media.thumbnails(info, cache)).count, result.count);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("소리 크기: 없는 파일은 캐시 없이 오류, 정상 파일은 임시 파일 없이 캐시에 남는다", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wecut-levels-"));
  try {
    const file = path.join(dir, "b.wav");
    const info = { path: file, name: "b.wav", duration: 1, hasVideo: false, hasAudio: true, size: 2, mtimeMs: 2 };
    const cache = path.join(dir, "cache");
    await assert.rejects(media.levels(info, cache));
    await media.run(["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", file]);
    const bytes = await media.levels(info, cache);
    assert.ok(bytes.length > 50);
    assert.deepEqual(fs.readdirSync(cache).filter((n) => n.endsWith(".tmp")), []);
    assert.equal(fs.readdirSync(cache).filter((n) => n.endsWith(".levels")).length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
