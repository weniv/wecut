// 다섯 앱 공통. 실제 사용자 설정과 AI 사용량을 건드리지 않고 연결 실패·복구·실행 경계를 검증한다.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { EventEmitter } from "node:events";
import { execFileSync, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { createChatGPTConfig, createClaudeConfig } = require("../desktop/main/aiConfig.cjs");
const { createClaudeCode } = require("../desktop/main/claudeCode.cjs");
const { createCodexConnection } = require("../desktop/main/codexConnection.cjs");
const { findCli, launchCommand, openTerminal } = require("../desktop/main/terminal.cjs");
const config = require("../desktop/main/chatgptConfig.cjs");
const NAME = config.SERVER_NAME;
const entry = { command: "new-app.exe", args: ["new/server.cjs", "--user-data", "노트 폴더"], env: { ELECTRON_RUN_AS_NODE: "1" } };
const temp = (t) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wenote-ai-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })); return dir; };

test("ChatGPT·Codex: 비활성 상태와 사용자 도구 정책·환경 변수를 갱신 중 보존하고 명시적으로 다시 연결하면 켠다", (t) => {
  const file = path.join(temp(t), "config.toml");
  config.installServer({ ...entry, enabled: false, startup_timeout_sec: 30, disabled_tools: ["write"], env: { CUSTOM: "keep", ELECTRON_RUN_AS_NODE: "0" } }, file);
  assert.equal(config.isConnected(file), false);
  config.refreshServerEntry({ ...entry, args: ["moved/server.cjs"] }, file);
  assert.equal(config.isConnected(file), false);
  const saved = config.readServerEntry(file);
  assert.equal(saved.enabled, false);
  assert.equal(saved.startup_timeout_sec, 30);
  assert.deepEqual(saved.disabled_tools, ["write"]);
  assert.deepEqual({ ...saved.env }, { CUSTOM: "keep", ELECTRON_RUN_AS_NODE: "1" });
  config.connectServer(entry, file);
  assert.equal(config.isConnected(file), true);
  assert.equal(config.readServerEntry(file).startup_timeout_sec, 30);
});

test("ChatGPT·Codex: 같은 이름의 HTTP 설정을 stdio로 바꿀 때 충돌하는 전송 설정만 뺀다", (t) => {
  const file = path.join(temp(t), "config.toml");
  config.installServer({ url: "https://example.invalid/mcp", http_headers: { Authorization: "example" }, enabled_tools: ["read"] }, file);
  config.connectServer(entry, file);
  const saved = config.readServerEntry(file);
  assert.equal(saved.url, undefined);
  assert.equal(saved.http_headers, undefined);
  assert.deepEqual(saved.enabled_tools, ["read"]);
  assert.equal(saved.command, entry.command);
});

test("공통 설정: 다른 앱이 저장하는 동안 덮어쓰지 않고 잠금이 풀리면 두 서버를 보존한다", (t) => {
  const file = path.join(temp(t), "config.toml");
  fs.writeFileSync(file, '# keep\nmodel = "example"\n');
  const original = fs.readFileSync(file, "utf8");
  fs.writeFileSync(`${file}.wenote-ai.lock`, String(process.pid));
  assert.throws(() => config.connectServer(entry, file), /다른 앱/);
  assert.equal(fs.readFileSync(file, "utf8"), original);
  fs.unlinkSync(`${file}.wenote-ai.lock`);
  config.connectServer(entry, file);
  const other = createChatGPTConfig({ serverName: "other-app" });
  other.connectServer({ command: "other.exe", args: [] }, file);
  assert.equal(config.readServerEntry(file).command, entry.command);
  assert.equal(other.readServerEntry(file).command, "other.exe");
  assert.ok(fs.readFileSync(file, "utf8").startsWith(original));
});

test("공통 설정: 종료된 프로세스가 남긴 잠금은 복구한다", (t) => {
  const file = path.join(temp(t), "config.toml");
  const child = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8", windowsHide: true });
  assert.equal(child.status, 0);
  fs.writeFileSync(`${file}.wenote-ai.lock`, child.stdout);
  config.connectServer(entry, file);
  assert.equal(config.isConnected(file), true);
  assert.equal(fs.existsSync(`${file}.wenote-ai.lock`), false);
});

test("Claude Desktop: Store 설정만 있어도 찾고 설치 위치 갱신은 설치별 옵션을 보존한다", (t) => {
  const dir = temp(t);
  const normal = path.join(dir, "normal.json");
  const store = path.join(dir, "store.json");
  const claude = createClaudeConfig({ serverName: NAME });
  claude.installServer({ ...entry, env: { CUSTOM: "store" }, custom: "keep" }, [store]);
  assert.equal(claude.readServerEntry([normal, store]).custom, "keep");
  assert.equal(claude.isConnected([normal, store]), true);
  claude.refreshServerEntry(entry, [normal, store]);
  assert.equal(fs.existsSync(normal), false);
  assert.equal(claude.readServerEntry(store).custom, "keep");
  assert.equal(claude.readServerEntry(store).env.CUSTOM, "store");
  claude.installServer({ ...entry, enabled: false }, [store]);
  claude.refreshServerEntry(entry, [store]);
  assert.equal(claude.isConnected([store]), false);
  claude.connectServer(entry, [store]);
  assert.equal(claude.isConnected([store]), true);
  claude.uninstallServer([normal, store]);
  assert.equal(claude.isConnected([normal, store]), false);
});

test("Claude Desktop: 설정 폴더를 Claude-Data로 옮긴 Store판을 먼저 찾고 떠난 옛 자리는 고치지 않는다", (t) => {
  const dir = temp(t);
  const env = { USERPROFILE: dir, APPDATA: path.join(dir, "Roaming"), LOCALAPPDATA: path.join(dir, "Local") };
  const data = path.join(env.LOCALAPPDATA, "Claude-Data", "claude_pzs8sxrjxfjjc");
  const store = path.join(env.LOCALAPPDATA, "Packages", "Claude_pzs8sxrjxfjjc", "LocalCache", "Roaming", "Claude");
  const normal = path.join(env.APPDATA, "Claude", "claude_desktop_config.json");
  const claude = createClaudeConfig({ serverName: NAME });
  fs.mkdirSync(store, { recursive: true });
  fs.writeFileSync(path.join(store, "claude_desktop_config.json"), "{}");
  assert.deepEqual(claude.configPaths(env, "win32"), [normal, path.join(store, "claude_desktop_config.json")]);
  fs.mkdirSync(data, { recursive: true });
  fs.mkdirSync(path.join(env.LOCALAPPDATA, "Claude-Data", "README-폴더 아님"));
  fs.writeFileSync(path.join(store, ".user-data-left.claude_pzs8sxrjxfjjc"), "");
  assert.deepEqual(claude.configPaths(env, "win32"), [path.join(data, "claude_desktop_config.json"), normal]);
});

test("Claude Desktop: 옛 자리에만 연결했으면 끊긴 것으로 보고 켤 때 설치별 옵션째 Claude-Data로 옮긴다", (t) => {
  const dir = temp(t);
  const normal = path.join(dir, "Roaming", "Claude", "claude_desktop_config.json");
  const live = path.join(dir, "Local", "Claude-Data", "claude_x", "claude_desktop_config.json");
  const claude = createClaudeConfig({ serverName: NAME });
  claude.installServer({ ...entry, env: { CUSTOM: "keep" }, custom: "keep" }, [normal]);
  fs.mkdirSync(path.dirname(live), { recursive: true });
  assert.equal(claude.isConnected([live, normal]), false, "Claude가 읽지 않는 옛 설정만 보고 연결됐다고 하지 않는다");
  assert.equal(claude.isConnected([normal]), true);
  assert.deepEqual(claude.refreshServerEntry({ ...entry, args: ["moved/server.cjs"] }, [live, normal]), [live, normal]);
  assert.equal(claude.isConnected([live, normal]), true);
  assert.equal(claude.readServerEntry(live).custom, "keep");
  assert.equal(claude.readServerEntry(live).env.CUSTOM, "keep");
  assert.deepEqual(claude.readServerEntry(live).args, ["moved/server.cjs"]);
  // 꺼 둔 연결은 꺼진 채로 옮기고, 아무 데도 연결하지 않았으면 새 자리에 만들지 않는다
  claude.uninstallServer([live, normal]);
  claude.installServer({ ...entry, disabled: true }, [normal]);
  claude.refreshServerEntry(entry, [live, normal]);
  assert.equal(claude.readServerEntry(live).disabled, true);
  assert.equal(claude.isConnected([live, normal]), false);
  claude.uninstallServer([live, normal]);
  fs.rmSync(live);
  assert.deepEqual(claude.refreshServerEntry(entry, [live, normal]), []);
  assert.equal(fs.existsSync(live), false);
});

test("Claude Code: 실행 파일이 같아도 서버 경로·데이터 폴더·환경 변수가 다르면 오래된 등록이다", () => {
  const claude = createClaudeCode({ serverName: NAME, appName: NAME, readEntry: () => null });
  const description = `Command: ${entry.command}\nArgs: ${entry.args.join(" ")}\nEnvironment:\n  ELECTRON_RUN_AS_NODE=1\n`;
  assert.equal(claude.pointsTo(description, entry), true);
  assert.equal(claude.pointsTo(description.replace("new/server.cjs", "old/server.cjs"), entry), false);
  assert.equal(claude.pointsTo(description.replace("노트 폴더", "old-data"), entry), false);
  assert.equal(claude.pointsTo(description.replace("ELECTRON_RUN_AS_NODE=1", "ELECTRON_RUN_AS_NODE=0"), entry), false);
});

test("Claude Code: 갱신 실패 시 예전 사용자 등록을 복원하고, 삭제 시간 초과 때는 추가하지 않는다", async () => {
  const previous = { ...entry, command: "old-app.exe", type: "stdio", custom: "keep", env: { CUSTOM: "keep", ELECTRON_RUN_AS_NODE: "0" } };
  const claude = createClaudeCode({ serverName: NAME, appName: NAME, readEntry: () => previous });
  const calls = [];
  const run = async (_file, args) => {
    calls.push(args);
    return args[1] === "add-json" && JSON.parse(args.at(-1)).command === entry.command ? { code: 1, stderr: "cannot add" } : { code: 0 };
  };
  await assert.rejects(claude.connect("claude", entry, run), /이전 연결은 복원/);
  assert.deepEqual(JSON.parse(calls[1].at(-1)).env, { CUSTOM: "keep", ELECTRON_RUN_AS_NODE: "1" });
  assert.deepEqual(JSON.parse(calls.at(-1).at(-1)), previous);
  let count = 0;
  await assert.rejects(claude.connect("claude", entry, async () => { count++; return { code: 1, stderr: "timeout", timedOut: true }; }), /답하지 않아/);
  assert.equal(count, 1);
});

test("Windows npm 설치: .cmd를 실행하지 않고 Claude·Codex 패키지의 네이티브 실행 파일을 찾는다", () => {
  const npm = "C:\\Users\\홍 길동\\npm";
  const env = { Path: npm, USERPROFILE: "C:\\Users\\홍 길동" };
  const claude = path.win32.join(npm, "node_modules/@anthropic-ai/claude-code/bin/claude.exe");
  assert.equal(findCli("claude", env, "win32", (file) => file === claude), claude);
  const codex = path.win32.join(npm, "node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe");
  assert.equal(findCli("codex", env, "win32", (file) => file === codex, "x64"), codex);
  assert.equal(findCli("codex", env, "win32", (file) => file.endsWith("codex.cmd")), null);
  assert.equal(findCli("codex", { HOME: "/Users/me", PATH: "" }, "darwin", (file) => file === "/opt/homebrew/bin/codex"), "/opt/homebrew/bin/codex");
});

test("Windows 터미널: 한글·따옴표·%, !, &, 마지막 역슬래시를 실제 프로세스에 그대로 전달한다", { skip: process.platform !== "win32" }, (t) => {
  const dir = temp(t);
  const output = path.join(dir, "received.json");
  const scriptFile = path.join(dir, "argv.cjs");
  fs.writeFileSync(scriptFile, 'require("node:fs").writeFileSync(process.argv[2], JSON.stringify({args:process.argv.slice(3),cwd:process.cwd()}))');
  const args = ['"한글" 100% ! & ^', "끝\\", "", "it's fine", "$(not-a-command)", "두 줄\n글"];
  const command = launchCommand({ executable: process.execPath, args: [scriptFile, output, ...args], cwd: dir, title: "인자 점검", platform: "win32" });
  execFileSync("powershell.exe", ["-NoLogo", "-NoProfile", "-EncodedCommand", command.encodedCommand], { windowsHide: true, timeout: 15000 });
  assert.deepEqual(JSON.parse(fs.readFileSync(output, "utf8")), { args, cwd: dir });
});

test("Windows 터미널: 새 콘솔의 표준 입력·출력이 실제 TTY로 연결된다", { skip: process.platform !== "win32" }, async (t) => {
  const dir = temp(t);
  const output = path.join(dir, "tty.json");
  const probe = path.join(dir, "probe.cjs");
  fs.writeFileSync(probe, 'const fs=require("node:fs"),file=process.argv[2];fs.writeFileSync(file+".tmp",JSON.stringify({input:!!process.stdin.isTTY,output:!!process.stdout.isTTY,parent:process.ppid}));fs.renameSync(file+".tmp",file)');
  const command = launchCommand({ executable: process.execPath, args: [probe, output], cwd: dir, title: "TTY verification", platform: "win32" });
  // 창은 숨기되 start의 새 콘솔과 입력 연결은 그대로 쓴다. 실제 AI와 사용자 설정은 사용하지 않는다.
  const args = command.args.map((arg) => arg.replace("-NoExit", "-WindowStyle Hidden"));
  execFileSync(command.file, args, { ...command.options, timeout: 15000 });
  const wait = async (condition) => {
    const deadline = Date.now() + 10000;
    while (!condition()) {
      if (Date.now() > deadline) throw new Error("새 터미널 입력 연결 확인 시간 초과");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  await wait(() => fs.existsSync(output));
  const received = JSON.parse(fs.readFileSync(output, "utf8"));
  await wait(() => { try { process.kill(received.parent, 0); return false; } catch (error) { return error.code === "ESRCH"; } });
  assert.equal(received.input, true);
  assert.equal(received.output, true);
});

test("Mac 터미널: 자동화 권한 거절·실행 실패를 성공으로 알리지 않는다", async () => {
  const spawn = () => {
    const child = new EventEmitter();
    child.stderr = new EventEmitter();
    queueMicrotask(() => { child.stderr.emit("data", "Not authorized (-1743)"); child.emit("close", 1); });
    return child;
  };
  await assert.rejects(openTerminal({ executable: "/bin/codex", args: [], cwd: "/", title: "Codex", platform: "darwin", spawn }), /Not authorized/);
});

const controller = (options = {}) => {
  const calls = [];
  const config = { isConnected: () => false, connectServer: (value) => calls.push(["connect", value]), uninstallServer: () => calls.push(["remove"]) };
  const codex = { findCodex: () => "codex.exe", INSTALL_URL: "https://example.invalid", openTerminal: async (value) => calls.push(["open", value]) };
  const connection = createCodexConnection({
    config, codex, entry: () => entry, appName: NAME, prompt: "열린 문서만 확인해 줘", getWindow: () => null,
    getFolder: () => "/notes", getFolders: () => ["/notes"], pickFolders: async () => { throw new Error("기존 폴더를 다시 고르지 않는다"); },
    saveFolders: (folders) => calls.push(["folders", folders]), changed: () => calls.push(["changed"]),
    notify: (text) => calls.push(["notice", text]), showError: async (_win, message) => calls.push(["error", message]),
    shell: { openExternal: async (url) => calls.push(["external", url]) },
    dialog: { showMessageBox: async (_win, value) => { calls.push(["dialog", value]); return { response: value.type === "question" ? 0 : 1 }; } }, ...options,
  });
  return { connection, config, codex, calls };
};

test("Codex 연결: 기존 허락 폴더를 유지하고 공유 설정을 설명하며 활성 등록 뒤에만 새 터미널을 연다", async () => {
  const { connection, calls } = controller();
  await connection.open();
  assert.ok(calls.find(([type, value]) => type === "dialog" && value.detail.includes("ChatGPT Desktop")));
  assert.deepEqual(calls.find(([type]) => type === "folders"), ["folders", ["/notes"]]);
  assert.ok(calls.findIndex(([type]) => type === "connect") < calls.findIndex(([type]) => type === "open"));
  const opened = calls.find(([type]) => type === "open")[1];
  assert.deepEqual(opened, { codex: "codex.exe", cwd: "/notes", prompt: "열린 문서만 확인해 줘" });
});

test("Codex 연결·공유 해제: 취소하면 설정과 폴더를 바꾸거나 터미널을 열지 않는다", async () => {
  const { connection, calls } = controller({ dialog: { showMessageBox: async () => ({ response: 2 }) } });
  assert.equal(await connection.connect(), false);
  assert.equal(calls.length, 0);
  const canceled = controller({ dialog: { showMessageBox: async () => ({ response: 1 }) } });
  await canceled.connection.disconnect();
  assert.equal(canceled.calls.length, 0);
  const accepted = controller();
  await accepted.connection.disconnect("ChatGPT Desktop");
  assert.ok(accepted.calls.find(([type, value]) => type === "dialog" && value.detail.includes("함께 해제")));
  assert.ok(accepted.calls.some(([type]) => type === "remove"));
  assert.equal(accepted.calls.some(([type]) => type === "folders"), false);
});

test("Codex 연결: 저장 실패 후 폴더·연결 상태를 변경하거나 터미널을 열지 않는다", async () => {
  const failed = controller();
  failed.config.connectServer = () => { throw new Error("read-only config"); };
  await failed.connection.open();
  assert.ok(failed.calls.some(([type]) => type === "error"));
  assert.equal(failed.calls.some(([type]) => ["folders", "changed", "open"].includes(type)), false);
});
