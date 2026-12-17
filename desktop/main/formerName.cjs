// wecut의 예전 이름은 wenote video(0.7.1까지)다. 이름을 바꾼 뒤 처음 켤 때 예전 설정 폴더와 AI 연결을 새 이름으로 옮긴다.
// 설정 폴더에는 최근 파일·AI가 볼 폴더와 음성 인식 모델(수백 MB)이 있어 복사하지 않고 폴더째 옮긴다.
const fs = require("node:fs");
const path = require("node:path");
const { createClaudeConfig, createChatGPTConfig } = require("./aiConfig.cjs");
const { createClaudeCode } = require("./claudeCode.cjs");

// 설정 폴더 이름은 package.json의 name(wenote-video)을 따랐다
const FORMER = { productName: "wenote video", userDataName: "wenote-video", serverName: "wenote-video" };

/** Mac·리눅스에서 예전 앱이 켜져 있는지: Chromium이 설정 폴더에 남기는 SingletonLock(→ "컴퓨터이름-pid" 바로 가기)의 프로세스가 살아 있으면 켜진 것 */
const formerRunning = (former) => {
  try {
    const pid = Number(fs.readlinkSync(path.join(former, "SingletonLock")).split("-").pop());
    if (!Number.isSafeInteger(pid) || pid <= 0) return false;
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};

/** 옮긴 설정(settings.json)에 남은 예전 폴더 안 경로(사용 안내 문서 등)를 새 폴더로 고친다 */
const rewriteSettingsPaths = (current, former) => {
  const file = path.join(current, "settings.json");
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    const prefix = path.resolve(former) + path.sep;
    const move = (value) => typeof value === "string" && value.toLowerCase().startsWith(prefix.toLowerCase()) ? path.join(current, value.slice(prefix.length)) : value;
    let changed = false;
    for (const [key, value] of Object.entries(data)) {
      if (!Array.isArray(value)) continue;
      const next = value.map(move);
      if (next.some((item, index) => item !== value[index])) { data[key] = next; changed = true; }
    }
    if (changed) fs.writeFileSync(file, JSON.stringify(data, null, 2));
  } catch { /* 설정이 없거나 읽지 못하면 그대로 둔다 */ }
};

/**
 * 예전 설정 폴더(%APPDATA%\wenote-video, Mac은 ~/Library/Application Support/wenote-video)를 새 설정 폴더로 옮긴다.
 * 새 설정 폴더가 기본 자리(appData 바로 아래)일 때만 옮긴다 (--user-data-dir로 다른 폴더를 준 실행은 건드리지 않는다).
 * 새 폴더에 이미 설정이 있으면 손대지 않는다. 옮기지 못하면(예전 앱이 켜져 있어 파일이 잠긴 때 등) 이번에는 예전 폴더를 그대로 쓰고 다음에 다시 옮긴다.
 * Mac은 켜져 있는 앱의 폴더도 이름이 바뀌므로 예전 앱이 켜져 있으면 옮기지 않는다.
 * app.ready 전에(설정 폴더를 쓰기 전에) 불러야 한다. 돌려주는 값: "moved" | "former" | null
 */
const adoptFormerUserData = (app, { exists = fs.existsSync, running = formerRunning } = {}) => {
  let current, appData;
  try {
    current = app.getPath("userData");
    appData = app.getPath("appData");
  } catch {
    // 사용자 폴더를 찾지 못하는 환경(USERPROFILE을 바꾼 실행 등)에서는 getPath가 던진다. 옮기기 때문에 앱이 못 켜지면 안 된다
    return null;
  }
  const former = path.join(appData, FORMER.userDataName);
  const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
  if (!same(path.dirname(current), appData) || same(former, current) || !exists(former)) return null;
  if (exists(path.join(current, "settings.json"))) return null;
  if (running(former)) {
    app.setPath("userData", former);
    return "former";
  }
  try {
    // 새 폴더가 있으면(앱 실행기가 먼저 만든 빈 폴더 등) 지워야 이름을 바꿀 수 있다. 설정이 없으니 아직 쓰지 않은 폴더다
    fs.rmSync(current, { recursive: true, force: true });
    fs.renameSync(former, current);
  } catch {
    app.setPath("userData", former);
    return "former";
  }
  rewriteSettingsPaths(current, former);
  return "moved";
};

/** 한 AI 설정에 예전 이름의 연결이 있으면 새 이름으로 바꿔 넣는다 (켜고 끈 상태·사용자가 더한 값은 그대로, 실행 파일 자리만 새것) */
const renameEntry = (former, entry) => ({ ...former, ...entry, env: { ...former?.env, ...entry.env } });

/**
 * Claude Desktop·ChatGPT Desktop·Codex에 'wenote-video'로 넣은 연결을 'wecut'으로 옮긴다. 바꾼 곳이 있으면 true.
 * 실패해도 앱은 켜져야 하므로 오류는 삼킨다 (연결 메뉴에서 다시 연결할 수 있다).
 */
const migrateDesktopAi = ({ entry, claudeConfig, chatgptConfig }) => {
  let changed = false;
  try {
    const formerClaude = createClaudeConfig({ serverName: FORMER.serverName });
    for (const file of formerClaude.configPaths()) {
      const former = formerClaude.readServerEntry(file);
      if (!former) continue;
      if (!claudeConfig.readServerEntry(file)) claudeConfig.installServer(renameEntry(former, entry), [file]);
      formerClaude.uninstallServer([file]);
      changed = true;
    }
  } catch { /* 다음에 연결 메뉴에서 확인 */ }
  try {
    const formerChat = createChatGPTConfig({ serverName: FORMER.serverName });
    const former = formerChat.readServerEntry();
    if (former) {
      if (!chatgptConfig.readServerEntry()) chatgptConfig.installServer(renameEntry(former, entry));
      formerChat.uninstallServer();
      changed = true;
    }
  } catch { /* 다음에 연결 메뉴에서 확인 */ }
  return changed;
};

/** Claude Code(터미널)에 'wenote-video'로 넣은 연결을 'wecut'으로 옮긴다. claude를 실행해야 해서 몇 초 걸린다. 바꿨으면 true */
const migrateClaudeCode = async ({ entry, claudeCodeConfig, formerCode = createClaudeCode({ serverName: FORMER.serverName, appName: FORMER.productName }) }) => {
  const claude = claudeCodeConfig.findClaude();
  if (!claude) return false;
  if ((await formerCode.getServer(claude)) === null) return false;
  if ((await claudeCodeConfig.getServer(claude)) === null) await claudeCodeConfig.connect(claude, entry);
  await formerCode.disconnect(claude);
  return true;
};

module.exports = { FORMER, adoptFormerUserData, migrateDesktopAi, migrateClaudeCode, renameEntry };
