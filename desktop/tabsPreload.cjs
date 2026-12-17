// 탭 줄 화면(renderer/tabs.html)에 열어 주는 통로. 편집 화면의 preload.cjs와 따로 둔다.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("wvTabs", {
  /** 탭 목록이 바뀌면 { tabs: [{ id, title, dirty, path, ai }], activeId }를 받는다 */
  onUpdate: (listener) => ipcRenderer.on("tabs:update", (_event, payload) => listener(payload)),
  ready: () => ipcRenderer.send("tabs:ready"),
  activate: (id) => ipcRenderer.send("tabs:activate", id),
  close: (id) => ipcRenderer.send("tabs:close", id),
  newTab: () => ipcRenderer.send("tabs:new"),
  move: (id, index) => ipcRenderer.send("tabs:move", id, index),
});
