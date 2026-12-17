// AI 연결 설정 파일 고치기 (main/claudeConfig.cjs, main/chatgptConfig.cjs): 다른 설정과 wenote 항목은 그대로, wecut만 고친다
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { parse as parseToml } from "smol-toml";

const parse = (text) => structuredClone(parseToml(text));
const require = createRequire(import.meta.url);
const chatgpt = require("../desktop/main/chatgptConfig.cjs");
const claude = require("../desktop/main/claudeConfig.cjs");
const tempDir = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wecut-ai-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const entry = claude.serverEntry({ execPath: "C:\\Program Files\\wecut\\wecut.exe", serverPath: "C:\\앱\\server.cjs", userDataDir: "C:\\사용자" });
const wenoteEntry = { command: "C:\\wenote\\wenote.exe", args: ["C:\\wenote\\server.cjs"], env: { ELECTRON_RUN_AS_NODE: "1" } };

test("Claude Desktop 설정: wenote 항목·다른 설정은 그대로 두고 wecut만 넣고 뺀다", (t) => {
  const file = path.join(tempDir(t), "claude_desktop_config.json");
  const original = { globalShortcut: "Ctrl+Space", mcpServers: { wenote: wenoteEntry, other: { command: "x" } } };
  fs.writeFileSync(file, JSON.stringify(original));
  assert.deepEqual(entry, { command: "C:\\Program Files\\wecut\\wecut.exe", args: ["C:\\앱\\server.cjs", "--user-data", "C:\\사용자"], env: { ELECTRON_RUN_AS_NODE: "1" } });
  assert.deepEqual(claude.installServer(entry, [file]), [file]);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { ...original, mcpServers: { ...original.mcpServers, "wecut": entry } });
  assert.deepEqual(JSON.parse(fs.readFileSync(`${file}.wecut-backup`, "utf8")), original);
  assert.deepEqual(claude.installServer(entry, [file]), [], "같으면 다시 쓰지 않는다");
  assert.deepEqual(claude.readServerEntry(file), entry);
  claude.uninstallServer([file]);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), original);
  // 설정 파일이 없으면 새로 만들고, 깨진 파일은 덮어쓰지 않는다
  const fresh = path.join(path.dirname(file), "new", "claude_desktop_config.json");
  claude.installServer(entry, [fresh]);
  assert.deepEqual(JSON.parse(fs.readFileSync(fresh, "utf8")), { mcpServers: { "wecut": entry } });
  fs.writeFileSync(file, "{ 깨진");
  assert.throws(() => claude.installServer(entry, [file]), /JSON 형식 오류/);
  assert.equal(fs.readFileSync(file, "utf8"), "{ 깨진");
});

test("ChatGPT Desktop 설정: 주석·CRLF·wenote 항목을 지키고 [mcp_servers.wecut]만 고친다", (t) => {
  const file = path.join(tempDir(t), "config.toml");
  const original = '# 내 설정\r\nmodel = "example"\r\n[mcp_servers.wenote]\r\ncommand = "wenote.exe"\r\n';
  fs.writeFileSync(file, original);
  const withEnabled = { ...entry, enabled: true };
  assert.deepEqual(chatgpt.installServer(withEnabled, file), [file]);
  const saved = fs.readFileSync(file, "utf8");
  assert.ok(saved.startsWith(original));
  assert.ok(!/(?<!\r)\n/.test(saved), "CRLF를 지킨다");
  assert.deepEqual(parse(saved).mcp_servers["wecut"], withEnabled);
  assert.equal(parse(saved).mcp_servers.wenote.command, "wenote.exe");
  assert.equal(fs.readFileSync(`${file}.wecut-backup`, "utf8"), original);
  assert.deepEqual(chatgpt.installServer(withEnabled, file), []);
  chatgpt.uninstallServer(file);
  assert.deepEqual(parse(fs.readFileSync(file, "utf8")), parse(original));
  assert.equal(chatgpt.readServerEntry(file), null);
  for (const broken of ["broken = [", 'mcp_servers = { "wecut" = { command = "old" } }\n']) {
    fs.writeFileSync(file, broken);
    fs.rmSync(`${file}.wecut-backup`, { force: true });
    assert.throws(() => chatgpt.installServer(withEnabled, file));
    assert.equal(fs.readFileSync(file, "utf8"), broken);
  }
});
