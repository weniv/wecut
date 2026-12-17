// Claude Desktop JSON과 ChatGPT Desktop·Codex TOML 설정. 가족 앱 공통 원본은 wenote다.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { isDeepStrictEqual } = require("node:util");
const { parse, stringify } = require("smol-toml");

const readText = (file) => {
  try { return fs.readFileSync(file, "utf8"); }
  catch (error) { if (error.code === "ENOENT") return ""; throw error; }
};
const active = (entry) => !!entry && entry.enabled !== false && entry.disabled !== true && typeof entry.command === "string" && !!entry.command.trim();
const mergeEntry = (entry, existing) => {
  if (!existing || typeof existing !== "object" || Array.isArray(existing)) existing = {};
  // 예전에 같은 이름으로 HTTP 서버를 넣었어도 새 stdio 설정과 섞이지 않게 한다.
  const { url, bearer_token_env_var, http_headers, env_http_headers, oauth, type, ...rest } = existing || {};
  return { ...rest, ...entry, env: { ...existing?.env, ...entry.env } };
};
const activateEntry = (entry, existing) => {
  const result = mergeEntry(entry, existing);
  if (Object.hasOwn(result, "enabled")) result.enabled = true;
  if (Object.hasOwn(result, "disabled")) result.disabled = false;
  return result;
};

// 같은 config.toml을 여러 가족 앱이 한꺼번에 고칠 때 마지막 저장이 앞선 연결을 지우지 않게 한다.
const withLock = (file, change) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const target = fs.existsSync(file) ? fs.realpathSync(file) : file;
  const lock = `${target}.wenote-ai.lock`;
  let descriptor;
  try {
    descriptor = fs.openSync(lock, "wx", 0o600);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    let stale = false;
    try {
      const pid = Number(readText(lock));
      if (Number.isSafeInteger(pid) && pid > 0) {
        try { process.kill(pid, 0); } catch (probe) { stale = probe.code === "ESRCH"; }
      }
    } catch { /* 쓰는 중인 잠금은 그대로 둔다 */ }
    if (stale) {
      try { fs.unlinkSync(lock); descriptor = fs.openSync(lock, "wx", 0o600); } catch { /* 다른 앱이 먼저 잡았다 */ }
    }
    if (descriptor === undefined) throw new Error("다른 앱이 AI 연결 설정을 저장하고 있어요. 잠시 뒤 다시 연결해 주세요.");
  }
  try {
    fs.writeFileSync(descriptor, String(process.pid));
    return change(target);
  } finally {
    fs.closeSync(descriptor);
    fs.unlinkSync(lock);
  }
};

const writeText = (file, text, serverName) => {
  if (fs.existsSync(file)) {
    const backup = `${file}.${serverName}-backup`;
    fs.copyFileSync(file, backup);
    fs.chmodSync(backup, 0o600);
  }
  const temp = `${file}.${serverName}-${process.pid}.tmp`;
  try {
    fs.writeFileSync(temp, text, { encoding: "utf8", mode: 0o600 });
    fs.renameSync(temp, file);
  } finally { fs.rmSync(temp, { force: true }); }
};

const serverEntry = ({ execPath, serverPath, userDataDir, appDir }) => ({
  command: execPath,
  args: [serverPath, "--user-data", userDataDir, ...(appDir ? ["--app", appDir] : [])],
  env: { ELECTRON_RUN_AS_NODE: "1" },
});

// Store판 Claude는 2026년 10월 업데이트부터 설정 폴더를 %LOCALAPPDATA%\Claude-Data\claude_<패키지>로 옮기고,
// 옛 자리(Packages\Claude_*\LocalCache\Roaming\Claude)에는 .user-data-left.* 표시만 남긴다. 이 자리가 있으면 Claude는 여기만 읽는다.
const isClaudeDataPath = (file) => path.basename(path.dirname(path.dirname(file))).toLowerCase() === "claude-data";
const listDir = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; } };

const createClaudeConfig = ({ serverName }) => {
  const configPaths = (env = process.env, platform = process.platform) => {
    const home = (platform === "win32" ? env.USERPROFILE : env.HOME) || os.homedir();
    if (platform === "win32") {
      const local = env.LOCALAPPDATA || path.join(home, "AppData", "Local");
      const data = path.join(local, "Claude-Data");
      const found = listDir(data).filter((item) => item.isDirectory() && /^claude/i.test(item.name))
        .map((item) => path.join(data, item.name, "claude_desktop_config.json"));
      found.push(path.join(env.APPDATA || path.join(home, "AppData", "Roaming"), "Claude", "claude_desktop_config.json"));
      const packages = path.join(local, "Packages");
      for (const { name } of listDir(packages)) {
        if (!/^Claude_/i.test(name)) continue;
        const dir = path.join(packages, name, "LocalCache", "Roaming", "Claude");
        const store = path.join(dir, "claude_desktop_config.json");
        if (fs.existsSync(store) && !listDir(dir).some((item) => item.name.startsWith(".user-data-left."))) found.push(store);
      }
      return found;
    }
    return [path.join(platform === "darwin" ? path.join(home, "Library", "Application Support") : env.XDG_CONFIG_HOME || path.join(home, ".config"), "Claude", "claude_desktop_config.json")];
  };
  const readConfig = (file) => {
    const text = readText(file).replace(/^\uFEFF/, "");
    if (!text.trim()) return {};
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed) &&
        (parsed.mcpServers === undefined || (parsed.mcpServers && typeof parsed.mcpServers === "object" && !Array.isArray(parsed.mcpServers)))) return parsed;
    } catch { /* 아래에서 알린다 */ }
    throw new Error(`Claude Desktop 설정 파일을 읽지 못했어요(JSON 형식 오류). 원래 설정은 바꾸지 않았어요: ${file}`);
  };
  const entries = (paths = configPaths()) => (typeof paths === "string" ? [paths] : paths).flatMap((file) => {
    try { const entry = readConfig(file).mcpServers?.[serverName]; return entry ? [entry] : []; } catch { return []; }
  });
  const readServerEntry = (paths = configPaths()) => entries(paths)[0] || null;
  const update = (entryOrChange, paths = configPaths()) => {
    // 하나라도 깨졌으면 어느 설정도 먼저 고치지 않는다.
    paths.forEach(readConfig);
    const changed = [];
    for (const file of paths) withLock(file, (target) => {
      const config = readConfig(target);
      const current = config.mcpServers?.[serverName];
      const entry = typeof entryOrChange === "function" ? entryOrChange(current, file) : entryOrChange;
      if (isDeepStrictEqual(current || null, entry || null)) return;
      if (entry) config.mcpServers = { ...config.mcpServers, [serverName]: entry };
      else delete config.mcpServers[serverName];
      writeText(target, `${JSON.stringify(config, null, 2)}\n`, serverName);
      changed.push(file);
    });
    return changed;
  };
  // Claude-Data 자리가 있으면 Claude는 옛 설정을 읽지 않으니 연결 여부도 그 자리로만 판단한다.
  const livePaths = (paths) => {
    const list = typeof paths === "string" ? [paths] : paths;
    const data = list.filter(isClaudeDataPath);
    return data.length ? data : list;
  };
  // 옛 자리에만 연결해 둔 사용자는 Claude가 설정 폴더를 옮긴 뒤 연결이 끊긴다. 켤 때 그 항목(끔 상태 포함)을 새 자리로 따라 옮긴다.
  const refreshServerEntry = (entry, paths = configPaths()) => {
    const known = entries(paths)[0];
    const follow = (file) => !!known && isClaudeDataPath(file) && fs.existsSync(path.dirname(file));
    return update((current, file) => current ? mergeEntry(entry, current) : follow(file) ? mergeEntry(entry, known) : null,
      paths.filter((file) => fs.existsSync(file) || follow(file)));
  };
  return { SERVER_NAME: serverName, configPaths, readConfig, readServerEntry, serverEntry,
    isClaudeInstalled: (paths = configPaths()) => paths.some((file) => fs.existsSync(path.dirname(file))),
    isConnected: (paths = configPaths()) => entries(livePaths(paths)).some(active),
    installServer: (entry, paths) => update(entry, paths),
    connectServer: (entry, paths) => update((current) => activateEntry(entry, current), paths),
    refreshServerEntry,
    uninstallServer: (paths) => update(null, paths) };
};

const createChatGPTConfig = ({ serverName }) => {
  const configPath = (env = process.env) => path.join(env.CODEX_HOME || path.join(os.homedir(), ".codex"), "config.toml");
  const readConfig = (text) => {
    try {
      const config = parse(text.replace(/^\uFEFF/, ""));
      if (config.mcp_servers !== undefined && (!config.mcp_servers || typeof config.mcp_servers !== "object" || Array.isArray(config.mcp_servers))) throw new Error();
      return config;
    } catch { throw new Error("ChatGPT Desktop·Codex 설정 파일의 TOML 형식이 잘못되었어요. 원래 설정은 바꾸지 않았어요."); }
  };
  const readServerEntry = (file = configPath()) => {
    try { return readConfig(readText(file)).mcp_servers?.[serverName] || null; } catch { return null; }
  };
  const normalized = (entry) => parse(stringify({ [serverName]: entry }))[serverName];
  const updatedText = (text, entry) => {
    const expected = readConfig(text);
    if (entry) { expected.mcp_servers ||= Object.create(null); expected.mcp_servers[serverName] = normalized(entry); }
    else if (expected.mcp_servers) delete expected.mcp_servers[serverName];
    const headers = [...text.matchAll(/^[\t ]*\[([^\r\n]+)\][\t ]*(?:#[^\r\n]*)?\r?$/gm)];
    let next = text;
    for (let i = headers.length - 1; i >= 0; i -= 1) {
      let table;
      try { table = parse(`[${headers[i][1]}]\n`); } catch { continue; }
      if (Object.hasOwn(table.mcp_servers || {}, serverName)) next = next.slice(0, headers[i].index) + next.slice(headers[i + 1]?.index ?? text.length);
    }
    const eol = text.includes("\r\n") ? "\r\n" : "\n";
    if (entry) next += `${next && !next.endsWith("\n") ? eol : ""}${eol}${stringify({ mcp_servers: { [serverName]: entry } }).replace(/\n/g, eol)}${eol}`;
    const actual = readConfig(next);
    for (const config of [expected, actual]) if (config.mcp_servers && !Object.keys(config.mcp_servers).length) delete config.mcp_servers;
    if (!isDeepStrictEqual(actual, expected)) throw new Error(`다른 설정을 보존하며 ${serverName} 항목을 바꿀 수 없어요. ChatGPT Desktop의 설정 → MCP servers에서 이 항목을 정리한 뒤 다시 해 주세요. 원래 설정은 바꾸지 않았어요.`);
    return next;
  };
  const update = (entryOrChange, file = configPath()) => withLock(file, (target) => {
    const text = readText(target);
    const current = readConfig(text).mcp_servers?.[serverName];
    const entry = typeof entryOrChange === "function" ? entryOrChange(current) : entryOrChange;
    if ((!entry && !current) || (entry && isDeepStrictEqual(current, normalized(entry)))) return [];
    const next = updatedText(text, entry);
    writeText(target, next, serverName);
    return [file];
  });
  return { SERVER_NAME: serverName, configPath, readServerEntry, updatedText,
    isConnected: (file) => active(readServerEntry(file)),
    installServer: (entry, file) => update(entry, file),
    connectServer: (entry, file) => update((current) => ({ ...activateEntry(entry, current), enabled: true }), file),
    refreshServerEntry: (entry, file) => update((current) => current ? mergeEntry(entry, current) : null, file),
    uninstallServer: (file) => update(null, file) };
};

module.exports = { createClaudeConfig, createChatGPTConfig, mergeEntry, serverEntry };
