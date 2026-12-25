// Claude Code 연결(claudeCode.cjs + 앱의 claudeCodeConfig.cjs): claude 찾기, 명령 인자, 등록 요청 글, 새 터미널 창 띄우기.
// wenote 가족 다섯 앱이 이 시험을 똑같이 쓴다 (npm run sync:claude-code). 실제 claude와 터미널은 부르지 않는다(가짜 실행기).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const configured = require("../desktop/main/claudeCodeConfig.cjs");
const { createClaudeCode, launchCommand } = require("../desktop/main/claudeCode.cjs");
const claudeCode = createClaudeCode({ serverName: configured.SERVER_NAME, appName: configured.APP_NAME, readEntry: () => null });
const NAME = claudeCode.SERVER_NAME;

// 앱의 Claude Desktop 설정 항목과 같은 모양 (실행 파일을 Node 모드로 띄워 서버 파일을 돌린다)
const entry = {
  command: `C:\\Users\\홍 길동\\AppData\\Local\\Programs\\${NAME}\\${NAME}.exe`,
  args: [`C:\\Users\\홍 길동\\AppData\\Local\\Programs\\${NAME}\\resources\\app.asar.unpacked\\desktop\\mcp\\server.cjs`, "--user-data", `C:\\Users\\홍 길동\\AppData\\Roaming\\${NAME}`],
  env: { ELECTRON_RUN_AS_NODE: "1" },
};

/** 부른 명령을 적어 두고 정해 둔 답을 돌려주는 가짜 실행기 */
const fakeRun = (answers) => {
  const calls = [];
  const run = async (file, args) => {
    calls.push([file, ...args]);
    const answer = answers[args[1]];
    return typeof answer === "function" ? answer(args) : answer || { code: 0, stdout: "", stderr: "" };
  };
  return { run, calls };
};

test("앱 몫: 서버 이름은 영문 소문자·하이픈(도구 이름 mcp__<서버>__<도구>에 들어간다), 앱 이름이 있다", () => {
  assert.match(NAME, /^[a-z]+(-[a-z]+)*$/);
  assert.ok(claudeCode.APP_NAME.trim());
  assert.equal(claudeCode.toolName("read"), `mcp__${NAME}__read`);
});

test("Claude Code 찾기: PATH와 ~/.local/bin의 claude.exe만, claude.cmd는 찾지 못한 것으로 본다", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wenote-claude-"));
  const npmDir = path.join(root, "npm");
  const binDir = path.join(root, "bin");
  const home = path.join(root, "home");
  for (const dir of [npmDir, binDir, path.join(home, ".local", "bin")]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(npmDir, "claude.cmd"), "@echo off\n");
  fs.writeFileSync(path.join(npmDir, "claude.ps1"), "");
  fs.writeFileSync(path.join(npmDir, "claude"), "#!/bin/sh\n");

  // Windows: claude.cmd·claude.ps1·확장자 없는 claude만 있으면 못 찾는다
  // Mac·리눅스 CI에서도 돌게: Windows 방식으로 이은 경로(역슬래시)를 이 컴퓨터의 경로로 바꿔 본다
  const exists = (file) => {
    const local = process.platform === "win32" ? file : file.replace(/\\/g, "/");
    return fs.existsSync(local) && fs.statSync(local).isFile();
  };
  const win32 = (env) => claudeCode.findClaude(env, "win32", (file) => exists(file));
  assert.equal(win32({ Path: npmDir, USERPROFILE: home }), null);

  // ~/.local/bin의 claude.exe (공식 설치 자리)
  fs.writeFileSync(path.join(home, ".local", "bin", "claude.exe"), "");
  assert.equal(win32({ Path: npmDir, USERPROFILE: home }), path.win32.join(home, ".local", "bin", "claude.exe"));

  // PATH가 먼저다. 따옴표로 감싼 자리도 읽는다. 환경 변수 이름의 대소문자는 가리지 않는다
  fs.writeFileSync(path.join(binDir, "claude.exe"), "");
  assert.equal(win32({ PATH: `${npmDir};"${binDir}"`, USERPROFILE: home }), path.win32.join(binDir, "claude.exe"));

  // Mac·리눅스: 확장자 없는 claude
  const seen = [];
  const posix = claudeCode.findClaude({ PATH: "/usr/bin:/bin", HOME: "/Users/me" }, "darwin", (file) => {
    seen.push(file);
    return file === "/opt/homebrew/bin/claude";
  });
  assert.equal(posix, "/opt/homebrew/bin/claude");
  assert.deepEqual(seen, ["/usr/bin/claude", "/bin/claude", "/Users/me/.local/bin/claude", "/Users/me/.claude/local/claude", "/opt/homebrew/bin/claude"]);
  assert.equal(claudeCode.findClaude({ PATH: "", HOME: "/home/me" }, "linux", () => false), null);
});

test("Claude Code 명령 인자: 사용자 범위로 넣고 빼고, 서버 항목은 Claude Desktop과 같은 실행 파일·인자", () => {
  const added = claudeCode.addArgs(entry);
  assert.deepEqual(added.slice(0, 5), ["mcp", "add-json", "--scope", "user", NAME]);
  assert.deepEqual(JSON.parse(added[5]), { type: "stdio", command: entry.command, args: entry.args, env: { ELECTRON_RUN_AS_NODE: "1" } });
  assert.deepEqual(claudeCode.removeArgs(), ["mcp", "remove", "--scope", "user", NAME]);
  assert.deepEqual(claudeCode.getArgs(), ["mcp", "get", NAME]);
});

test("Claude Code 연결: 느린 확인(get) 없이 예전 항목을 빼고(없어서 실패해도 된다) 넣는다. 넣기 실패는 오류로 알린다", async () => {
  const fresh = fakeRun({ remove: { code: 1, stdout: "", stderr: `No MCP server named "${NAME}" in user scope` } });
  await claudeCode.connect("claude.exe", entry, fresh.run);
  assert.deepEqual(fresh.calls.map((call) => call[2]), ["remove", "add-json"]);
  assert.equal(fresh.calls[1][0], "claude.exe");

  const again = fakeRun({});
  await claudeCode.connect("claude.exe", entry, again.run);
  assert.deepEqual(again.calls.map((call) => call[2]), ["remove", "add-json"]);

  const broken = fakeRun({ "add-json": { code: 1, stdout: "", stderr: "Invalid JSON" } });
  await assert.rejects(claudeCode.connect("claude.exe", entry, broken.run), /넣지 못했어요.*Invalid JSON/);

  const removed = fakeRun({});
  await claudeCode.disconnect("claude.exe", removed.run);
  assert.deepEqual(removed.calls, [["claude.exe", "mcp", "remove", "--scope", "user", NAME]]);
  await assert.rejects(claudeCode.disconnect("claude.exe", fakeRun({ remove: { code: 1, stderr: "nope" } }).run), /빼지 못했어요/);

  assert.equal(await claudeCode.isConnected("claude.exe", fakeRun({ get: { code: 0, stdout: `${NAME}:\n  Status: ✔ Connected` } }).run), true);
  assert.equal(await claudeCode.isConnected("claude.exe", fakeRun({ get: { code: 0, stdout: `${NAME}:\n  Status: ✗ Failed to connect` } }).run), false);
  // 신뢰하지 않은 폴더에서는 Claude Code가 서버를 띄워 보지 않는다(2.1.3xx). 등록돼 있으니 연결된 것으로 본다
  const status = async (text) => claudeCode.isConnected("claude.exe", fakeRun({ get: { code: 0, stdout: `${NAME}:\r\n  Scope: User config\r\n  Status: ${text}\r\n  Type: stdio\r\n` } }).run);
  assert.equal(await status("- Not checked (folder not trusted; run `claude` here)"), true);
  assert.equal(await status("✔ Connected"), true);
  assert.equal(await status("✘ Failed to connect"), false);
  assert.equal(await status("Not connected"), false);
  assert.equal(await status("⏸ Pending approval"), false);
  assert.equal(await status("Disconnected"), false);
  assert.equal(await claudeCode.isConnected("claude.exe", fakeRun({ get: { code: 1 } }).run), false);
  // 시간 초과는 "없다"가 아니다
  await assert.rejects(claudeCode.isConnected("claude.exe", fakeRun({ get: { code: 1, timedOut: true } }).run), /답하지 않아요/);
});

test("Claude Code 연결: 등록된 항목이 지금 실행 파일을 가리키는지 Command 줄로 본다", () => {
  const description = (command) => `${NAME}:\n  Scope: User config\n  Type: stdio\n  Command: ${command}\n  Args: ${entry.args.join(" ")}\n  Environment:\n    ELECTRON_RUN_AS_NODE=1\n`;
  assert.ok(claudeCode.pointsTo(description(entry.command), entry));
  assert.ok(!claudeCode.pointsTo(description("C:\\old\\app.exe"), entry));
  assert.ok(!claudeCode.pointsTo("", entry));
  // Windows 경로는 대소문자를 가리지 않는다. Mac·리눅스는 가린다
  const upper = description(entry.command.toUpperCase());
  assert.ok(claudeCode.pointsTo(upper, entry, "win32"));
  assert.ok(!claudeCode.pointsTo(upper, entry, "darwin"));
});

test("Claude Code 등록 요청: 붙여 넣을 한국어 부탁과 add-json 명령에 서버 JSON이 글자 그대로 들어간다", () => {
  const request = claudeCode.registrationRequest(entry);
  const json = claudeCode.serverJson(entry);
  assert.ok(request.startsWith(`${claudeCode.APP_NAME} 앱의 MCP 서버를 Claude Code에 사용자 범위`));
  assert.ok(request.includes(`claude mcp add-json --scope user ${NAME} '${json}'`));
  // JSON만 따로 한 줄로도 넣는다 (셸 따옴표를 Claude가 처리)
  assert.ok(request.split("\n").includes(json));
  assert.deepEqual(JSON.parse(json).args, entry.args);
  assert.ok(request.includes(`claude mcp remove --scope user ${NAME}`));
});

test("Claude Code 열기: 지금 보는 문서 폴더 → AI가 볼 폴더 → 홈 순서로, 없는 폴더는 건너뛴다", () => {
  const isDir = (dir) => ["/notes", "/notes/sub"].includes(dir.replace(/\\/g, "/"));
  assert.equal(claudeCode.startFolder({ activeFile: "/notes/sub/a.md", folders: ["/notes"], home: "/home", isDir }).replace(/\\/g, "/"), "/notes/sub");
  assert.equal(claudeCode.startFolder({ activeFile: "/gone/a.md", folders: ["/missing", "/notes"], home: "/home", isDir }), "/notes");
  assert.equal(claudeCode.startFolder({ activeFile: null, folders: [], home: "/home", isDir }), "/home");
});

test("Claude Code 열기: 첫 부탁을 앞에, 읽기 도구 허락은 이 앱 도구 이름으로 뒤에", () => {
  assert.deepEqual(claudeCode.sessionArgs({ prompt: "열린 문서 알려 줘", readOnlyTools: ["a", "b"] }), [
    "열린 문서 알려 줘",
    "--allowedTools",
    `mcp__${NAME}__a,mcp__${NAME}__b`,
  ]);
  assert.deepEqual(claudeCode.sessionArgs({}), []);
});

test("Claude Code 열기 (Windows): 새 PowerShell 콘솔에 인자를 셸 해석 없이 넘긴다", () => {
  const command = launchCommand({
    claude: "C:\\Users\\홍 길동\\.local\\bin\\claude.exe",
    args: ['"따옴표" 100% 확인', "--allowedTools", "mcp__x__a,mcp__x__b"],
    cwd: "C:\\노트 & 메모",
    title: "Claude Code — wenote",
    platform: "win32",
  });
  assert.equal(command.file, "cmd.exe");
  assert.match(command.args[0], /start "" powershell.exe/);
  const script = Buffer.from(command.encodedCommand, "base64").toString("utf16le");
  assert.ok(script.includes('$start.UseShellExecute = $false'));
  assert.ok(script.includes('100% 확인'));
  assert.ok(script.includes('C:\\Users\\홍 길동\\.local\\bin\\claude.exe'));
  assert.equal(command.options.cwd, "C:\\노트 & 메모");
  assert.equal(command.options.windowsHide, true);
  assert.equal(command.waitForExit, true);
  assert.equal(command.options.detached, true);
});

test("Claude Code 열기 (Mac): 터미널 앱에 cd && claude를 맡긴다. 작은따옴표·큰따옴표·역슬래시를 지킨다", () => {
  const command = launchCommand({ claude: "/Users/me/.local/bin/claude", args: [`it's "ok" \\`], cwd: "/Users/me/노트", title: "x", platform: "darwin" });
  assert.equal(command.file, "osascript");
  const script = command.args.filter((_, index) => index % 2 === 1);
  assert.deepEqual(script.slice(0, 2), ['tell application "Terminal"', "activate"]);
  assert.equal(script[3], "end tell");
  assert.equal(script[2], `do script "cd '/Users/me/노트' && '/Users/me/.local/bin/claude' 'it'\\\\''s \\"ok\\" \\\\'"`);
  assert.equal(launchCommand({ claude: "claude", args: [], cwd: "/", title: "x", platform: "linux" }), null);
});

test("Claude Code 열기: 띄우면 놓아 주고, 못 띄우면 오류", async () => {
  const fakeSpawn = (outcome) => {
    const calls = [];
    const spawn = (file, args, options) => {
      const handlers = {};
      const child = {
        once: (event, handler) => {
          handlers[event] = handler;
          return child;
        },
        unref: () => calls.push("unref"),
      };
      calls.push([file, args, options]);
      queueMicrotask(() => { if (outcome === "spawn") { handlers.spawn?.(); handlers.close?.(0); } else handlers.error?.(new Error("ENOENT")); });
      return child;
    };
    return { spawn, calls };
  };
  const ok = fakeSpawn("spawn");
  await claudeCode.openTerminal({ claude: "C:\\claude.exe", cwd: "C:\\notes", prompt: "안녕", readOnlyTools: ["read"], platform: "win32", spawn: ok.spawn });
  assert.equal(ok.calls[0][0], "cmd.exe");
  const encoded = ok.calls[0][1][0].match(/-EncodedCommand ([A-Za-z0-9+/=]+)/)[1];
  const script = Buffer.from(encoded, "base64").toString("utf16le");
  assert.ok(script.includes(`Claude Code — ${claudeCode.APP_NAME}`));
  assert.ok(script.includes(`"mcp__${NAME}__read"`));
  assert.equal(ok.calls[0][2].detached, true);

  await assert.rejects(claudeCode.openTerminal({ claude: "claude", cwd: "/", platform: "win32", spawn: fakeSpawn("error").spawn }), /ENOENT/);
  await assert.rejects(claudeCode.openTerminal({ claude: "claude", cwd: "/", platform: "linux", spawn: fakeSpawn("spawn").spawn }), /직접 실행/);
});
