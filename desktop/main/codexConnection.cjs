// Codex 연결·열기·해제의 공통 화면 흐름. 앱별 문서·폴더·알림만 주입한다.
const createCodexConnection = ({ app, dialog, shell, config, codex, entry, getWindow, getFolder, getFolders, pickFolders, saveFolders, changed, notify, showError, prompt, appName }) => {
  const blocked = async () => {
    if (!process.env.PORTABLE_EXECUTABLE_FILE) return false;
    await showError(getWindow(), "포터블판은 Codex에 연결할 수 없어요.", `설치판 ${appName}을 설치한 뒤 연결해 주세요.`);
    return true;
  };
  const connect = async ({ opening = false } = {}) => {
    if (await blocked()) return false;
    const win = getWindow();
    const current = getFolders();
    const { response } = await dialog.showMessageBox(win, {
      type: "question", message: `Codex가 ${appName}의 문서를 다룰 수 있게 연결할까요?`,
      detail: "Codex 터미널과 ChatGPT Desktop은 같은 연결 설정을 써요. 한쪽에서 연결하면 양쪽에 적용돼요. " +
        "AI는 허락한 폴더와 이 앱에 열린 문서를 다뤄요.\n\n" + (current.length ? `AI가 볼 폴더:\n${current.join("\n")}` : "먼저 AI가 볼 폴더를 골라요."),
      buttons: current.length ? ["이 폴더로 연결", "폴더 바꾸기", "취소"] : ["폴더 고르고 연결", "취소"],
      defaultId: 0, cancelId: current.length ? 2 : 1, noLink: true,
    });
    if (response === (current.length ? 2 : 1)) return false;
    const folders = current.length && response === 0 ? current : await pickFolders(win);
    if (!folders) return false;
    try { config.connectServer(entry()); }
    catch (error) { await showError(win, "Codex 연결 설정을 저장하지 못했어요.", error.message); return false; }
    saveFolders(folders);
    changed();
    if (!opening) {
      const { response: next } = await dialog.showMessageBox(win, {
        type: "info", message: "Codex 연결 설정을 저장했어요.",
        detail: "새 Codex 터미널에서 /mcp로 연결을 확인할 수 있어요. ChatGPT Desktop에서도 설정 → MCP servers에서 Restart를 눌러 반영해 주세요.",
        buttons: ["Codex 열기", "확인"], defaultId: 0, cancelId: 1, noLink: true,
      });
      if (next === 0) await open();
    }
    return true;
  };
  const open = async () => {
    if (await blocked()) return;
    const executable = codex.findCodex();
    if (!executable) {
      const { response } = await dialog.showMessageBox(getWindow(), {
        type: "info", message: "Codex 터미널을 찾지 못했어요.",
        detail: "Codex CLI를 설치한 뒤 다시 열어 주세요. 이미 설치했다면 이 앱을 완전히 껐다 켜서 PATH를 새로 읽어 주세요.",
        buttons: ["설치 안내 열기", "닫기"], defaultId: 0, cancelId: 1, noLink: true,
      });
      if (response === 0) await shell.openExternal(codex.INSTALL_URL);
      return;
    }
    if (!config.isConnected() && !(await connect({ opening: true }))) return;
    try { await codex.openTerminal({ codex: executable, cwd: getFolder(), prompt }); }
    catch (error) { await showError(getWindow(), "Codex를 열지 못했어요.", error.message); return; }
    notify("Codex를 새 터미널 창에서 열었어요.", "success");
  };
  const disconnect = async (client = "Codex") => {
    const { response } = await dialog.showMessageBox(getWindow(), {
      type: "question", message: `${client} 연결을 끊을까요?`,
      detail: `${appName}의 Codex·ChatGPT Desktop 연결이 함께 해제돼요. 다른 앱의 연결과 AI가 볼 폴더는 유지해요.`,
      buttons: ["연결 끊기", "취소"], defaultId: 1, cancelId: 1, noLink: true,
    });
    if (response !== 0) return;
    try { config.uninstallServer(); }
    catch (error) { await showError(getWindow(), `${client} 연결을 끊지 못했어요.`, error.message); return; }
    changed();
    notify("Codex·ChatGPT Desktop 연결 설정을 지웠어요. AI 앱에서 MCP 서버를 다시 시작하면 반영돼요.", "success");
  };
  return { connect, open, disconnect };
};

module.exports = { createCodexConnection };
