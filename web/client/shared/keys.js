// 메뉴 단축키. 데스크톱은 앱 메뉴(desktop/main/menu.cjs)가 받던 것을 웹에서는 화면이 직접 받는다.
// 편집 화면(Editor.jsx)이 원래 받는 단축키(Space, 1·S, 2, T, J·K·L, I·O, Delete, 방향키, Ctrl+Z·Y·D·Shift+←→)와 복사·붙여넣기는 여기 없다.
// 브라우저가 내주지 않는 단축키(Ctrl+N 새 창, Ctrl+W 탭 닫기, Ctrl+Tab)는 Alt+N, Alt+W로 바꿨다.

export const isMac = /Mac|iPhone|iPad/.test(navigator.userAgentData?.platform || navigator.platform || "");
export const MOD = isMac ? "Cmd" : "Ctrl";
export const TAB_KEYS = { newTab: isMac ? "Option+N" : "Alt+N", closeTab: isMac ? "Option+W" : "Alt+W" };

/**
 * 눌린 글쇠에 맞는 명령. { command } (편집 화면에 보낼 명령) 또는 { action } (탭 틀이 하는 일), 없으면 null.
 */
export const shortcutOf = (event) => {
  const mod = event.ctrlKey || event.metaKey;
  const { shiftKey: shift, altKey: alt, code, key } = event;
  if (alt && !mod && !shift) {
    if (code === "KeyN") return { action: "newTab" };
    if (code === "KeyW") return { action: "closeTab" };
    return null;
  }
  if (!mod || alt) return null;
  const letter = code.startsWith("Key") ? code.slice(3).toLowerCase() : "";
  if (shift) return letter === "s" ? { command: "saveAs" } : null;
  if (letter === "o") return { action: "open" };
  if (letter === "s") return { command: "save" };
  if (letter === "e") return { command: "export" };
  if (key === "=" || key === "+" || code === "NumpadAdd") return { command: "timeline:zoomIn" };
  if (key === "-" || code === "NumpadSubtract") return { command: "timeline:zoomOut" };
  if (code === "Digit0" || code === "Numpad0") return { command: "timeline:fit" };
  if (key === "/" || code === "Slash") return { command: "help:shortcuts" };
  return null;
};
