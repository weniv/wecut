// ChatGPT Desktop과 Codex CLI는 같은 MCP 설정을 쓴다. 등록·해제도 양쪽에 함께 적용된다.
const terminal = require("./terminal.cjs");

const createCodex = ({ serverName, appName, config }) => ({
  SERVER_NAME: serverName,
  APP_NAME: appName,
  INSTALL_URL: "https://learn.chatgpt.com/docs/cli",
  findCodex: (...args) => terminal.findCli("codex", ...args),
  isConnected: () => config.isConnected(),
  sessionArgs: ({ prompt } = {}) => prompt ? [prompt] : [],
  startFolder: terminal.startFolder,
  openTerminal: ({ codex, cwd, prompt, ...options }) => terminal.openTerminal({
    executable: codex, args: prompt ? [prompt] : [], cwd, title: `Codex — ${appName}`, ...options,
  }),
});

module.exports = { createCodex };
