// Claude Code 연결 점검 — 이 앱이 Claude Code에서 실제로 쓰이는지 본다. wenote 가족 다섯 앱이 똑같이 쓴다 (npm run sync:claude-code).
//
//   npm run check:claude-code                 등록 상태만 본다 (~/.claude.json 사용자 범위 + claude mcp get)
//   npm run check:claude-code -- --call       실제 claude -p로 읽기 도구 하나를 불러 본다 (Claude 사용량이 조금 든다)
//   npm run check:claude-code -- --call --tool get_open_notes   부를 도구를 고른다 (기본: 서버의 첫 읽기 도구)
//   npm run check:claude-code -- --call --exe <앱 실행 파일>     등록하지 않은 설치판·개발판으로 불러 본다
//
// --call은 사용자 Claude Code 설정을 바꾸지 않는다: 서버 설정을 임시 파일로 만들어 --mcp-config --strict-mcp-config로만 쓴다.
// 출시 전 점검(docs/claude-code-연결.md)에서 설치판을 깔고 앱 메뉴로 연결한 뒤 돌린다.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const claudeCode = require(path.join(root, "desktop/main/claudeCodeConfig.cjs"));
const NAME = claudeCode.SERVER_NAME;

const argv = process.argv.slice(2);
const option = (name) => {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
};
const wantCall = argv.includes("--call");

const run = (file, args, timeout = 180_000) =>
  new Promise((resolve) => {
    execFile(file, args, { timeout, windowsHide: true, maxBuffer: 32 * 1024 * 1024 }, (error, stdout = "", stderr = "") => {
      resolve({ code: error ? (typeof error.code === "number" ? error.code : 1) : 0, stdout: String(stdout), stderr: String(stderr || error?.message || "") });
    });
  });

let failed = false;
const ok = (message) => console.log(`  ✓ ${message}`);
const bad = (message) => {
  failed = true;
  console.log(`  ✗ ${message}`);
};
const note = (message) => console.log(`  · ${message}`);

console.log(`Claude Code 연결 점검: ${claudeCode.APP_NAME} (서버 이름 ${NAME})`);

const claude = claudeCode.findClaude();
if (!claude) {
  bad("claude.exe(claude)를 찾지 못했어요. Claude Code를 설치한 뒤 다시 돌려 주세요.");
  process.exit(1);
}
ok(`claude: ${claude}`);

// 1. 사용자 범위 등록 (앱 메뉴 'Claude Code에 연결…'이 넣는 자리)
let entry = null;
try {
  const config = JSON.parse(fs.readFileSync(path.join(os.homedir(), ".claude.json"), "utf8"));
  entry = config.mcpServers?.[NAME] || null;
} catch {
  // 설정 파일이 없거나 읽지 못했다
}
if (entry) {
  ok(`사용자 범위에 등록됨: ${entry.command}`);
  if (!fs.existsSync(entry.command)) bad(`등록된 실행 파일이 없어요 (앱을 옮겼거나 지웠어요). 앱을 켜면 다시 등록하고, 아니면 메뉴 AI → Claude Code에 연결…`);
  const server = entry.args?.[0];
  if (server && !fs.existsSync(server)) bad(`등록된 서버 파일이 없어요: ${server}`);
} else {
  note("사용자 범위에 등록되지 않았어요. 앱 메뉴 AI → Claude Code에 연결…로 넣을 수 있어요.");
}

// 2. Claude Code가 서버를 띄워 보는 확인
const got = await run(claude, claudeCode.getArgs(), 90_000);
if (got.code === 0) {
  const status = got.stdout.split(/\r?\n/).find((line) => /Status:/i.test(line))?.trim() || "(상태 줄 없음)";
  // 신뢰하지 않은 폴더에서는 Claude Code가 서버를 띄워 보지 않는다. 고장이 아니라 확인을 못 한 것이다
  if (/not checked/i.test(status)) note(`claude mcp get ${NAME} → ${status} (이 폴더를 Claude Code에서 신뢰한 뒤 다시 돌리면 실제 연결까지 봐요)`);
  else (claudeCode.isHealthy(got.stdout) ? ok : bad)(`claude mcp get ${NAME} → ${status}`);
} else if (entry) {
  bad(`claude mcp get ${NAME} 실패 (종료 코드 ${got.code}) ${got.stderr.trim()}`);
}

// 3. 실제로 도구 하나 불러 보기
if (wantCall) {
  const exe = option("--exe");
  if (exe) {
    // 등록하지 않은 실행 파일: 앱의 설치 모양(resources/app.asar.unpacked/desktop/mcp/server.cjs)을 따른다
    const unpacked = path.join(path.dirname(exe), "resources", "app.asar.unpacked", "desktop", "mcp", "server.cjs");
    const dev = path.join(root, "desktop", "mcp", "server.cjs");
    const server = fs.existsSync(unpacked) ? unpacked : dev;
    const userData = option("--user-data") || entry?.args?.[entry.args.indexOf("--user-data") + 1];
    if (!userData) {
      bad("--exe를 쓸 때는 --user-data <앱 사용자 데이터 폴더>도 주세요 (등록된 항목이 있으면 거기서 가져와요).");
      process.exit(1);
    }
    entry = { command: exe, args: [server, "--user-data", userData, ...(server === dev ? ["--app", root] : [])], env: { ELECTRON_RUN_AS_NODE: "1" } };
  }
  if (!entry) {
    bad("부를 서버가 없어요. 앱에서 연결하거나 --exe <실행 파일> --user-data <폴더>를 주세요.");
    process.exit(1);
  }
  const { TOOLS } = require(path.join(root, "desktop/mcp/server.cjs"));
  const readOnly = TOOLS.filter((tool) => tool.annotations?.readOnlyHint).map((tool) => tool.name);
  const tool = option("--tool") || readOnly[0];
  if (!tool || !TOOLS.some((item) => item.name === tool)) {
    bad(`부를 도구를 찾지 못했어요: ${tool || "(읽기 도구 없음)"}`);
    process.exit(1);
  }
  const full = claudeCode.toolName(tool);
  const configFile = path.join(os.tmpdir(), `${NAME}-claude-code-check-${process.pid}.json`);
  fs.writeFileSync(configFile, JSON.stringify({ mcpServers: { [NAME]: { type: "stdio", ...entry } } }));
  note(`claude -p로 ${full}을(를) 불러 봐요…`);
  const prompt = `${full} 도구를 인자 없이(또는 꼭 필요한 최소 인자로) 한 번만 불러서, 결과를 한 줄로 요약해 줘. 다른 도구는 쓰지 마.`;
  const result = await run(
    claude,
    ["-p", prompt, "--mcp-config", configFile, "--strict-mcp-config", "--allowedTools", full, "--output-format", "stream-json", "--verbose"],
    300_000
  );
  fs.rmSync(configFile, { force: true });
  const events = result.stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  const init = events.find((event) => event.type === "system" && event.subtype === "init");
  const server = init?.mcp_servers?.find((item) => item.name === NAME);
  (server?.status === "connected" ? ok : bad)(`Claude Code가 서버를 띄움: ${server?.status || "(없음)"}`);
  const uses = events.flatMap((event) => (event.type === "assistant" ? event.message?.content || [] : [])).filter((part) => part.type === "tool_use" && part.name === full);
  const results = events.flatMap((event) => (event.type === "user" ? event.message?.content || [] : [])).filter((part) => part.type === "tool_result" && uses.some((use) => use.id === part.tool_use_id));
  if (!uses.length) bad(`${full}을(를) 부르지 않았어요. ${result.stderr.trim().slice(0, 300)}`);
  else if (results.some((part) => part.is_error)) {
    const text = results.map((part) => (Array.isArray(part.content) ? part.content.map((item) => item.text || "").join(" ") : String(part.content))).join(" ");
    bad(`${full}이(가) 오류를 돌려줬어요: ${text.slice(0, 300)}`);
  } else ok(`${full} 호출 성공`);
  const final = events.find((event) => event.type === "result");
  if (final?.result) note(`Claude의 요약: ${String(final.result).trim().slice(0, 200)}`);
}

console.log(failed ? "점검 실패" : "점검 통과");
process.exit(failed ? 1 : 0);
