// npm run check:ai — 임시 설정으로 실제 Claude Code·Codex 등록과 MCP 호출을 확인한다.
// 사용자 설정을 수정하지 않고, 모델 요청이나 AI 사용량 없이 실행한다.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { execFile, spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const claude = require("../desktop/main/claudeCodeConfig.cjs");
const codex = require("../desktop/main/codexConfig.cjs");
const config = require("../desktop/main/chatgptConfig.cjs");
const { serverEntry } = require("../desktop/main/aiConfig.cjs");
const { TOOLS } = require("../desktop/mcp/server.cjs");
const claudeExe = claude.findClaude();
const codexExe = codex.findCodex();
if (!claudeExe && !codexExe) throw new Error("Claude Code 또는 Codex CLI를 설치한 뒤 실행해 주세요.");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "wenote AI check "));
const savedEnv = { CODEX_HOME: process.env.CODEX_HOME, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR };
process.env.CODEX_HOME = path.join(temp, "codex");
process.env.CLAUDE_CONFIG_DIR = path.join(temp, "claude");
fs.mkdirSync(process.env.CLAUDE_CONFIG_DIR);
const userData = path.join(temp, "user data");
const docs = path.join(temp, "documents");
fs.mkdirSync(userData);
fs.mkdirSync(docs);
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ aiFolders: [docs] }));
const entry = serverEntry({ execPath: process.execPath, serverPath: path.join(root, "desktop/mcp/server.cjs"), userDataDir: userData });
const run = (file, args) => new Promise((resolve, reject) => execFile(file, args, { windowsHide: true, timeout: 45000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => error ? reject(new Error(`${file} ${args[0]} ${args[1]}: ${stderr || error.message}`)) : resolve(stdout)));

let child;
const pending = new Map();
const failPending = (error) => {
  for (const request of pending.values()) { clearTimeout(request.timer); request.reject(error); }
  pending.clear();
};
try {
  if (claudeExe) {
    await claude.connect(claudeExe, entry);
    const description = await claude.getServer(claudeExe);
    assert.ok(claude.isHealthy(description), "Claude Code MCP health");
    assert.ok(claude.pointsTo(description, entry), "Claude Code command, arguments, environment");
    console.log(`PASS Claude Code: ${claude.SERVER_NAME} registered and connected`);
  }
  if (codexExe) {
    config.connectServer(entry);
    const registered = JSON.parse(await run(codexExe, ["mcp", "get", codex.SERVER_NAME, "--json"]));
    assert.equal(registered.enabled, true);
    assert.equal(registered.transport.command, entry.command);
    assert.deepEqual(registered.transport.args, entry.args);
    assert.equal(registered.transport.env.ELECTRON_RUN_AS_NODE, "1");
    console.log(`PASS Codex: ${codex.SERVER_NAME} shared configuration accepted`);
  }
  child = spawn(entry.command, entry.args, { env: { ...process.env, ...entry.env }, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr = (stderr + chunk).slice(-4096); });
  const lines = readline.createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    try {
      const result = JSON.parse(line);
      const request = pending.get(result.id);
      if (!request) return;
      clearTimeout(request.timer);
      pending.delete(result.id);
      result.error ? request.reject(new Error(JSON.stringify(result.error))) : request.resolve(result.result);
    } catch (error) { failPending(error); }
  });
  child.on("error", failPending);
  child.stdin.on("error", failPending);
  child.on("exit", (code) => failPending(new Error(`MCP exit ${code}: ${stderr}`)));
  let id = 0;
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const requestId = ++id;
    const timer = setTimeout(() => { pending.delete(requestId); reject(new Error(`MCP timeout: ${method} ${stderr}`)); }, 15000);
    pending.set(requestId, { resolve, reject, timer });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params }) + "\n");
  });
  const initialized = await call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "wenote-check", version: "1.0.0" } });
  assert.equal(initialized.serverInfo.name, claude.SERVER_NAME);
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  const list = await call("tools/list");
  const tool = TOOLS.find((tool) => tool.name.startsWith("list_") && tool.annotations?.readOnlyHint);
  assert.ok(tool && list.tools.some((item) => item.name === tool.name));
  const result = await call("tools/call", { name: tool.name, arguments: {} });
  assert.ok(!result.isError, JSON.stringify(result.content));
  console.log(`PASS MCP: initialize, tools/list, ${tool.name} (${initialized.serverInfo.version})`);
  lines.close();
} finally {
  for (const request of pending.values()) clearTimeout(request.timer);
  pending.clear();
  if (child?.pid && child.exitCode === null) {
    const stopped = new Promise((resolve) => child.once("exit", resolve));
    child.kill();
    await stopped;
  }
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
}
