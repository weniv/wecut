// 웹 개발 실행 (npm run web:dev): 정적 서버(web/server, 캐릭터 그림·고지 글)와 Vite 개발 서버를 함께 띄운다.
// 화면 코드(desktop/renderer, web/client)는 고치면 바로 반영된다. 서버·desktop/main을 고치면 다시 실행한다.
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const API_PORT = process.env.WECUT_WEB_API_PORT || "5199";

const api = spawn(process.execPath, [path.join(root, "web/server/server.mjs")], {
  stdio: "inherit",
  env: { ...process.env, PORT: API_PORT, HOST: "127.0.0.1" },
});

const server = await createServer({ configFile: path.join(root, "web/vite.config.js") });
await server.listen();
console.log(`[wecut web] 개발 화면: ${server.resolvedUrls.local[0]}`);

const stop = async () => {
  api.kill();
  await server.close();
  process.exit(0);
};
api.on("exit", (code) => {
  console.log(`[wecut web] 정적 서버가 멈췄어요 (${code}).`);
  stop();
});
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
