// Claude Code(터미널) 연결 — wenote 가족 다섯 앱(wenote·wesheet·wepdf·wedocs·wecut)이 이 파일을 똑같이 쓴다.
// 앱마다 다른 것은 서버 이름과 앱 이름뿐이고, 그것은 claudeCodeConfig.cjs가 createClaudeCode()에 넘긴다.
// 고칠 때는 wenote에서 고친 뒤 `npm run sync:claude-code`로 나머지 앱에 복사한다 (절차: docs/claude-code-연결.md).
//
// 하는 일
//   1. 연결: Claude Code 설정 파일을 직접 고치지 않고 Claude Code 자신의 명령을 부른다.
//        넣기  claude mcp add-json --scope user <서버> '<JSON>'  (이미 있으면 먼저 빼고 다시 넣어 바뀐 설치 자리를 반영한다)
//        빼기  claude mcp remove --scope user <서버>
//        확인  claude mcp get <서버>  (종료 코드 0이면 있다. 신뢰한 폴더에서는 서버를 한 번 띄워 살아 있는지까지 본다)
//      claude를 못 찾거나 명령이 실패하면 Claude Code 대화창에 붙여 넣을 "등록 요청" 글을 만든다. Claude가 자기 셸에 맞게 실행한다.
//   2. 열기: 새 터미널 창에 claude를 띄운다. 문서 폴더에서 시작하고, 첫 부탁과 읽기 도구 허락(--allowedTools)을 함께 넘긴다.
//
// Windows의 npm 설치도 패키지 안의 실행 파일을 직접 찾는다. .cmd/.ps1은 셸로 실행하지 않는다.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const terminal = require("./terminal.cjs");

// claude mcp get은 서버를 한 번 띄워 살아 있는지까지 본다. 그만큼 기다린다.
const RUN_TIMEOUT = 60_000;
/** Claude Code를 못 찾았을 때 여는 설치 안내 */
const INSTALL_URL = "https://claude.com/claude-code";

const isFile = (filePath) => {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
};

/**
 * claude 실행 파일을 찾는다. 없으면 null.
 * @param {object} [env] 환경 변수 (PATH, HOME/USERPROFILE)
 * @param {string} [platform]
 * @param {(filePath: string) => boolean} [exists] 시험에서 바꿔 끼운다
 */
const findClaude = (env = process.env, platform = process.platform, exists = isFile) => terminal.findCli("claude", env, platform, exists);

/** Claude Code에 넣을 서버 설정 (claudeConfig.serverEntry()로 만든 항목에 type을 붙인다) */
const serverJson = (entry) => JSON.stringify({ type: "stdio", command: entry.command, args: entry.args, env: entry.env || {} });

/** 기본 실행기: 종료 코드와 출력을 돌려준다 (실패해도 던지지 않는다). 시간이 다 돼 끊었으면 timedOut */
const defaultRun = (file, args) =>
  new Promise((resolve) => {
    execFile(file, args, { timeout: RUN_TIMEOUT, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (error, stdout = "", stderr = "") => {
      const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr || error?.message || ""), timedOut: !!error?.killed });
    });
  });

const failure = (what, result) => new Error(`${what} (종료 코드 ${result.code}) ${(result.stderr || result.stdout).trim()}`.trim());

/**
 * 등록된 항목이 지금 이 앱 실행 파일을 가리키는지 (claude mcp get 출력의 Command 줄).
 * Windows 경로는 대소문자를 가리지 않는다 (대소문자만 달라 켤 때마다 다시 넣지 않게).
 */
const pointsTo = (description, entry, platform = process.platform) => {
  const line = String(description || "").split(/\r?\n/).find((text) => /^\s*Command:/.test(text));
  if (!line) return false;
  const registered = line.replace(/^\s*Command:\s*/, "").trim();
  if (platform === "win32" ? registered.toLowerCase() !== entry.command.toLowerCase() : registered !== entry.command) return false;
  const args = String(description).split(/\r?\n/).find((text) => /^\s*Args:/.test(text))?.replace(/^\s*Args:\s*/, "").trim() || "";
  if (args !== (entry.args || []).join(" ")) return false;
  return Object.entries(entry.env || {}).every(([key, value]) => String(description).split(/\r?\n/).some((text) => text.trim() === `${key}=${value}`));
};

/**
 * 연결된 것으로 볼지. 등록만 됐어도 CLI는 종료 코드 0이라 Status 줄을 본다.
 * Claude Code 2.1.3xx부터는 사용자가 아직 신뢰하지 않은 폴더에서 서버를 띄워 보지 않고 "- Not checked (folder not trusted…)"라고 답한다.
 * 앱은 보통 그런 폴더(설치 폴더 등)에서 묻게 되므로, 이때는 고장이 아니라 '등록됐고 확인만 못 한 것'으로 보고 연결된 것으로 둔다.
 * 그러지 않으면 연결해 두고도 앱을 켤 때마다 연결이 안 된 것으로 보인다. 실행 파일 자리가 맞는지는 pointsTo()가 따로 본다.
 */
const isHealthy = (description) => {
  const status = String(description || "").match(/^[ \t]*Status:[ \t]*(.*?)[ \t]*$/im)?.[1] || "";
  if (/\bNot checked\b/i.test(status)) return true;
  return /\bConnected$/i.test(status) && !/\b(?:not|disconnected)\b/i.test(status);
};

const readUserEntry = (serverName, env = process.env) => {
  const file = path.join(env.CLAUDE_CONFIG_DIR || os.homedir(), ".claude.json");
  try { return JSON.parse(fs.readFileSync(file, "utf8")).mcpServers?.[serverName] || null; }
  catch (error) { if (error.code === "ENOENT") return null; throw new Error(`Claude Code 사용자 설정을 읽지 못했어요. 원래 연결은 바꾸지 않았어요: ${file}`); }
};

/**
 * Claude Code를 열 폴더: 지금 보는 문서의 폴더 → AI가 볼 폴더 중 첫 번째 → 홈 폴더. 없는 폴더는 건너뛴다.
 * @param {{ activeFile?: string | null, folders?: string[], home?: string, isDir?: (dir: string) => boolean }} options
 */
const startFolder = terminal.startFolder;

const launchCommand = ({ claude, ...options }) => terminal.launchCommand({ executable: claude, ...options });

/**
 * 앱 하나의 Claude Code 연결.
 * @param {{ serverName: string, appName: string, run?: Function }} options
 *   serverName: Claude Code에 등록하는 이름 (도구 이름이 mcp__<serverName>__<도구>가 된다)
 *   appName: 사용자에게 보이는 앱 이름
 */
const createClaudeCode = ({ serverName, appName, run: runner = defaultRun, readEntry = () => readUserEntry(serverName) }) => {
  const addArgs = (entry) => ["mcp", "add-json", "--scope", "user", serverName, serverJson(entry)];
  const removeArgs = () => ["mcp", "remove", "--scope", "user", serverName];
  const getArgs = () => ["mcp", "get", serverName];

  /**
   * Claude Code에 이 앱이 들어 있으면 그 설명(claude mcp get 출력), 없으면 null.
   * claude가 시간 안에 답하지 않으면 "없다"로 보지 않고 오류를 던진다 (부른 쪽이 지금 상태를 그대로 둔다).
   */
  const getServer = async (claude, run = runner) => {
    const result = await run(claude, getArgs());
    if (result.timedOut) throw new Error(`Claude Code가 답하지 않아요 (claude mcp get ${serverName}).`);
    return result.code === 0 ? result.stdout : null;
  };

  const isConnected = async (claude, run = runner) => isHealthy(await getServer(claude, run));

  /**
   * 이 앱을 넣는다. 먼저 사용자 범위의 예전 항목을 빼고(없으면 실패해도 된다) 다시 넣는다 (설치 자리가 바뀌었을 수 있다).
   * 있는지 먼저 보지 않는다: claude mcp get은 서버를 띄워 보느라 느리고, 늦게 답하면 있는 것을 없다고 볼 수 있다.
   * 빼기가 정말 실패했다면 넣기가 "이미 있다"로 실패하고 그 글을 그대로 알린다.
   * @param {string} claude findClaude()가 찾은 실행 파일
   * @param {{ command: string, args: string[], env: object }} entry
   */
  const connect = async (claude, entry, run = runner) => {
    const previous = readEntry();
    const removed = await run(claude, removeArgs());
    if (removed.timedOut) throw failure("Claude Code가 답하지 않아 연결 변경을 멈췄어요.", removed);
    const added = await run(claude, addArgs({ ...entry, env: { ...previous?.env, ...entry.env } }));
    if (added.code !== 0) {
      let detail = "";
      if (previous && removed.code === 0) {
        const restored = await run(claude, ["mcp", "add-json", "--scope", "user", serverName, JSON.stringify(previous)]);
        detail = restored.code === 0 ? " 이전 연결은 복원했어요." : " 이전 연결도 복원하지 못했어요. 다시 연결해 주세요.";
      }
      throw failure(`Claude Code에 ${appName}을(를) 넣지 못했어요.${detail}`, added);
    }
  };

  const disconnect = async (claude, run = runner) => {
    const removed = await run(claude, removeArgs());
    if (removed.code !== 0) throw failure(`Claude Code에서 ${appName}을(를) 빼지 못했어요.`, removed);
  };

  /**
   * Claude Code 대화창에 붙여 넣는 등록 요청. Claude가 지금 쓰는 셸에 맞게 따옴표를 처리해 실행한다.
   * JSON은 글자 그대로 넣는다.
   */
  const registrationRequest = (entry) => {
    const json = serverJson(entry);
    return [
      `${appName} 앱의 MCP 서버를 Claude Code에 사용자 범위(--scope user)로 등록해 줘.`,
      `이미 '${serverName}'가 있으면 먼저 \`claude mcp remove --scope user ${serverName}\`로 빼고 다시 넣어 줘.`,
      `아래 JSON은 한 글자도 바꾸지 말고, 지금 쓰는 셸에 맞게 따옴표만 처리해서 실행해 줘. 끝나면 \`claude mcp get ${serverName}\`로 확인해 줘.`,
      "",
      `claude mcp add-json --scope user ${serverName} '${json}'`,
      "",
      "JSON:",
      json,
    ].join("\n");
  };

  /** Claude Code 안에서 이 앱 도구의 이름 */
  const toolName = (tool) => `mcp__${serverName}__${tool}`;

  /**
   * 새로 여는 claude에 넘길 인자. 첫 부탁은 앞에 둔다(--allowedTools가 뒤의 글을 모두 도구 이름으로 읽는다).
   * readOnlyTools는 이 창에서만 묻지 않고 쓰게 한다. 고치는 도구는 Claude Code가 그대로 묻는다.
   * @param {{ prompt?: string, readOnlyTools?: string[] }} options
   */
  const sessionArgs = ({ prompt, readOnlyTools = [] } = {}) => [
    ...(prompt ? [prompt] : []),
    ...(readOnlyTools.length ? ["--allowedTools", readOnlyTools.map(toolName).join(",")] : []),
  ];

  /**
   * 새 터미널 창에 claude를 띄운다. 띄우지 못하면 오류를 던진다.
   * @param {{ claude: string, cwd: string, prompt?: string, readOnlyTools?: string[], platform?: string, spawn?: Function }} options
   */
  const openTerminal = ({ claude, cwd, prompt, readOnlyTools, ...options }) => terminal.openTerminal({
    executable: claude, args: sessionArgs({ prompt, readOnlyTools }), cwd, title: `Claude Code — ${appName}`, ...options,
  });

  return {
    SERVER_NAME: serverName,
    APP_NAME: appName,
    INSTALL_URL,
    addArgs,
    connect,
    disconnect,
    findClaude,
    getArgs,
    getServer,
    isConnected,
    isHealthy,
    openTerminal,
    pointsTo,
    registrationRequest,
    removeArgs,
    serverJson,
    sessionArgs,
    startFolder,
    toolName,
  };
};

module.exports = { INSTALL_URL, createClaudeCode, findClaude, isHealthy, launchCommand, pointsTo, serverJson, startFolder };
