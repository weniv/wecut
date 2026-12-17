// 창 위쪽의 탭 줄 (wenote와 같다). 탭 하나가 프로젝트 하나이고, 편집 화면은 탭마다 따로 뜬다 (main.cjs).
// 저장하지 않은 탭은 ●, 저장한 탭은 ×. ●에 마우스를 올리면 ×로 바뀌어 바로 닫을 수 있다(닫을 때 저장할지 묻는다).
// 가운데 단추로 누르면 닫고, 끌어서 순서를 바꾼다. 빈 곳을 두 번 누르거나 +를 누르면 새 탭이다.
import "./tabs.css";
import { ICON_PATHS } from "../components/Icon.jsx";

const api = window.wvTabs;
// 단축키 안내 (메뉴와 같다)
const keys = api.shortcuts || { newTab: "Ctrl+N", closeTab: "Ctrl+W" };
const face = document.createElement("style");
face.textContent = '@font-face{font-family:"Pretendard";font-weight:45 920;src:url("app-fonts/PretendardVariable.ttf") format("truetype")}';
document.head.appendChild(face);
const list = document.querySelector(".tabs");

const icon = (name) => {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  path.setAttribute("d", ICON_PATHS[name]);
  svg.appendChild(path);
  return svg;
};

let dragId = null;

const render = ({ tabs, activeId }) => {
  list.replaceChildren();
  tabs.forEach((tab) => {
    const item = document.createElement("div");
    item.className = ["tab", tab.id === activeId && "is-active", tab.dirty && "is-dirty", tab.ai && "is-ai"].filter(Boolean).join(" ");
    item.setAttribute("role", "tab");
    item.setAttribute("aria-selected", String(tab.id === activeId));
    item.title = tab.path || tab.title;
    item.draggable = true;

    const label = document.createElement("span");
    label.className = "tab-title";
    label.textContent = tab.title;
    // AI가 이 탭을 고치는 중이면 작은 표시
    const aiMark = document.createElement("span");
    aiMark.className = "tab-ai";
    aiMark.title = "AI가 편집하는 중";

    const close = document.createElement("button");
    close.type = "button";
    close.className = "tab-close";
    close.title = tab.dirty ? "닫기 (저장하지 않은 내용이 있어요)" : `닫기 (${keys.closeTab})`;
    close.setAttribute("aria-label", `${tab.title} 닫기`);
    const dot = document.createElement("span");
    dot.className = "tab-dot";
    close.append(dot, icon("x-mark"));
    close.addEventListener("click", (event) => {
      event.stopPropagation();
      api.close(tab.id);
    });

    item.append(aiMark, label, close);
    item.addEventListener("mousedown", (event) => {
      if (event.button === 0 && !event.target.closest(".tab-close")) api.activate(tab.id);
    });
    // 가운데 단추로 누르면 닫는다
    item.addEventListener("auxclick", (event) => {
      if (event.button === 1) api.close(tab.id);
    });
    item.addEventListener("dragstart", (event) => {
      dragId = tab.id;
      event.dataTransfer.effectAllowed = "move";
      item.classList.add("is-dragging");
    });
    item.addEventListener("dragend", () => {
      dragId = null;
      item.classList.remove("is-dragging");
    });
    item.addEventListener("dragover", (event) => {
      if (dragId == null || dragId === tab.id) return;
      event.preventDefault();
      const rect = item.getBoundingClientRect();
      item.dataset.drop = event.clientX < rect.left + rect.width / 2 ? "before" : "after";
    });
    item.addEventListener("dragleave", () => delete item.dataset.drop);
    item.addEventListener("drop", (event) => {
      event.preventDefault();
      const side = item.dataset.drop;
      delete item.dataset.drop;
      if (dragId == null) return;
      const from = tabs.findIndex((other) => other.id === dragId);
      let to = tabs.findIndex((other) => other.id === tab.id) + (side === "after" ? 1 : 0);
      if (from < to) to -= 1;
      if (from !== to) api.move(dragId, to);
    });
    list.appendChild(item);
  });

  const add = document.createElement("button");
  add.type = "button";
  add.className = "tab-add";
  add.title = `새 탭 (${keys.newTab})`;
  add.setAttribute("aria-label", "새 탭");
  add.appendChild(icon("plus"));
  add.addEventListener("click", () => api.newTab());
  list.appendChild(add);

  list.querySelector(".is-active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
};

// 탭이 없는 빈 곳을 두 번 누르면 새 탭
list.addEventListener("dblclick", (event) => {
  if (event.target === list) api.newTab();
});
// 세로 바퀴로도 탭 줄을 가로로 넘긴다
list.addEventListener("wheel", (event) => {
  if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) list.scrollLeft += event.deltaY;
});

api.onUpdate(render);
api.ready();
