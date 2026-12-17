// 실제 Electron AI 메뉴가 공통 설정·Codex 실행기로 이어지는지 임시 설정으로 확인한다.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { Menu, dialog } = require("electron");

module.exports = async ({ appDir, root }) => {
  const config = require(path.join(appDir, "desktop/main/chatgptConfig.cjs"));
  const codex = require(path.join(appDir, "desktop/main/codexConfig.cjs"));
  const original = { home: process.env.CODEX_HOME, dialog: dialog.showMessageBox, find: codex.findCodex, open: codex.openTerminal };
  const opened = [];
  process.env.CODEX_HOME = path.join(root, "codex-menu-smoke");
  fs.mkdirSync(process.env.CODEX_HOME, { recursive: true });
  fs.writeFileSync(config.configPath(), '# smoke comment\nmodel = "test"\n');
  dialog.showMessageBox = async (_win, value) => {
    if (value.type === "error") throw new Error(value.message + " " + value.detail);
    return { response: value.type === "question" ? 0 : 1 };
  };
  codex.findCodex = () => "codex.exe";
  codex.openTerminal = async (options) => { opened.push(options); };
  const items = () => Menu.getApplicationMenu().items.find((item) => item.label === "AI").submenu.items;
  const wait = async (condition) => {
    const deadline = Date.now() + 10000;
    while (!condition()) {
      if (Date.now() > deadline) throw new Error("Codex menu smoke timed out");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  try {
    await items().find((item) => /^Codex(?:에 연결| 연결)/.test(item.label) && !item.label.includes("끊기")).click();
    await wait(() => config.isConnected());
    assert.ok(items().some((item) => item.label.startsWith("ChatGPT Desktop 연결 설정됨")));
    await items().find((item) => item.label === "Codex 열기").click();
    await wait(() => opened.length === 1);
    assert.ok(fs.statSync(opened[0].cwd).isDirectory());
    assert.match(opened[0].prompt, /get_open_/);
    await items().find((item) => item.label === "Codex 연결 끊기").click();
    await wait(() => !config.readServerEntry());
    assert.equal(fs.readFileSync(config.configPath(), "utf8").trim(), '# smoke comment\nmodel = "test"');
    assert.equal(items().find((item) => item.label === "ChatGPT Desktop 연결 끊기").enabled, false);
    console.log("Codex menu smoke ok");
  } finally {
    if (original.home === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = original.home;
    dialog.showMessageBox = original.dialog;
    codex.findCodex = original.find;
    codex.openTerminal = original.open;
  }
};
