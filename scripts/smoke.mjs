// 빌드한 화면과 실제 Electron 프로세스로 앱을 점검한다 (npm run smoke, 설치판은 npm run smoke -- --packaged).
// 영상 열기 → 재생 → AI 연결(MCP)로 무음 자르기·자막·캐릭터·음량 → 장면 보기 → 내보내기 → 저장 (scripts/smoke.cjs)
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("../", import.meta.url));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "wecut-smoke-"));
const packaged = process.argv.includes("--packaged");
const env = {
  ...process.env,
  // 소리는 끈 채로 (--sound면 스피커로)
  WECUT_SMOKE_SOUND: process.argv.includes("--sound") ? "1" : "0",
  WECUT_SMOKE_ROOT: temp,
  WECUT_SMOKE_APP: packaged ? path.join(root, "release/win-unpacked/resources/app.asar") : root,
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.WECUT_DEV_URL;
const child = spawn(require("electron"), [path.join(root, "scripts/smoke.cjs")], { env, stdio: "inherit", windowsHide: true });
const result = await new Promise((resolve) => {
  child.on("error", (error) => {
    console.error(error);
    resolve(1);
  });
  child.on("exit", (code) => resolve(code ?? 1));
});
await new Promise((resolve) => setTimeout(resolve, 500));
fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
process.exitCode = result;
