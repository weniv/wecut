// 개발 실행: Vite 개발 서버를 띄우고 Electron이 그 화면을 연다 (npm run dev)
// 화면 코드(desktop/renderer, desktop/video)는 고치면 바로 반영된다. 메인 프로세스(desktop/main)를 고치면 다시 실행한다.
import { spawn } from "node:child_process";
import { createServer } from "vite";
import electronPath from "electron";

const server = await createServer({ configFile: "vite.config.js" });
await server.listen();
const url = server.resolvedUrls.local[0];
console.log(`[wecut] 화면 개발 서버: ${url}`);

const child = spawn(electronPath, [".", ...process.argv.slice(2)], {
  stdio: "inherit",
  env: { ...process.env, WECUT_DEV_URL: url },
});
child.on("exit", async (code) => {
  await server.close();
  process.exit(code ?? 0);
});
