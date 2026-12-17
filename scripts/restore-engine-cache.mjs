// 이미 서명·검증한 공개 설치 파일의 동일한 whisper 엔진을 재사용한다.
// 캐시가 없거나 버전이 다르면 기존 fetch-engines가 소스에서 다시 만든다.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const target = path.join(root, "engines", "win32-x64");
const engineSource = fs.readFileSync(new URL("./fetch-engines.mjs", import.meta.url), "utf8");
const expected = engineSource.match(/^const RELEASE = "([^"]+)"/m)?.[1];
const valid = (dir) => {
  try {
    const version = fs.readFileSync(path.join(dir, "VERSION.txt"), "utf8");
    return !!expected && version.includes(`whisper.cpp ${expected} `) && /vulkan/i.test(version) && /utf8/i.test(version) &&
      fs.existsSync(path.join(dir, "whisper-cli.exe")) && fs.existsSync(path.join(dir, "ggml-vulkan.dll"));
  } catch { return false; }
};
const find = (dir, name) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isFile() && entry.name === name) return file;
    if (entry.isDirectory()) { const nested = find(file, name); if (nested) return nested; }
  }
  return null;
};

if (process.platform === "win32" && process.arch === "x64" && !valid(target)) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "wenote-engine-cache-"));
  const staged = `${target}.restore-${process.pid}`;
  try {
    if (fs.existsSync(target)) throw new Error("existing engine will be checked by fetch-engines");
    const sevenZip = path.join(process.env.ProgramFiles || "C:\\Program Files", "7-Zip", "7z.exe");
    if (!fs.existsSync(sevenZip)) throw new Error("7-Zip is unavailable");
    const headers = { Accept: "application/vnd.github+json", ...(process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}) };
    const response = await fetch("https://api.github.com/repos/weniv/wenote-releases/releases/tags/wecut-v0.7.0", { headers, signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw new Error(`release HTTP ${response.status}`);
    const release = await response.json();
    const asset = release.assets.find((asset) => asset.name === "wecut-0.7.0-windows-x64-portable.exe");
    if (!asset?.digest?.startsWith("sha256:")) throw new Error("verified portable asset is unavailable");
    const download = await fetch(asset.browser_download_url, { signal: AbortSignal.timeout(180000) });
    if (!download.ok) throw new Error(`asset HTTP ${download.status}`);
    const archive = path.join(temp, "portable.exe");
    await pipeline(Readable.fromWeb(download.body), fs.createWriteStream(archive, { flags: "wx" }));
    const hash = crypto.createHash("sha256");
    for await (const chunk of fs.createReadStream(archive)) hash.update(chunk);
    if (`sha256:${hash.digest("hex")}` !== asset.digest) throw new Error("portable asset digest differs");
    const outer = path.join(temp, "outer");
    execFileSync(sevenZip, ["x", archive, `-o${outer}`, "-y", "-bso0", "-bsp0"], { windowsHide: true, timeout: 120000 });
    const payload = find(outer, "app-64.7z");
    if (!payload) throw new Error("portable payload is unavailable");
    const inner = path.join(temp, "app");
    execFileSync(sevenZip, ["x", payload, `-o${inner}`, "-y", "-bso0", "-bsp0"], { windowsHide: true, timeout: 120000 });
    const executable = find(inner, "whisper-cli.exe");
    if (!executable || !valid(path.dirname(executable))) throw new Error("cached engine version or Vulkan/UTF-8 support differs");
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.cpSync(path.dirname(executable), staged, { recursive: true });
    fs.renameSync(staged, target);
    console.log(`Restored whisper.cpp ${expected} Vulkan/UTF-8 engine from verified release asset`);
  } catch (error) {
    console.log(`Engine cache unavailable; building from source: ${error.message}`);
  } finally {
    // 이 작업에서 만든 두 임시 경로만 정리한다.
    if (path.dirname(path.resolve(temp)) === path.resolve(os.tmpdir())) fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    if (path.dirname(path.resolve(staged)) === path.resolve(root, "engines")) fs.rmSync(staged, { recursive: true, force: true });
  }
}
