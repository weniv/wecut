// 창 맨 위의 메뉴 줄 (데스크톱 앱 메뉴 desktop/main/menu.cjs를 웹 화면으로 그린 것)
// 메뉴 내용은 열 때마다 template()으로 새로 만든다 (최근 파일·체크 표시가 바뀌므로).
import { ICON_PATHS } from "../../../desktop/renderer/components/Icon.jsx";

const svgIcon = (name) => {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  path.setAttribute("d", ICON_PATHS[name] || "");
  svg.appendChild(path);
  return svg;
};

/**
 * @param {HTMLElement} bar 메뉴 줄
 * @param {() => Array<{ label: string, items: () => object[] } | { label: string, href: string, title?: string }>} template
 *   href가 있으면 펼치는 메뉴가 아니라 새 창으로 여는 링크다 (다운로드)
 *   항목: { label, hint?, onClick?, checked?, disabled?, submenu?: object[] } 또는 { separator: true }
 * @param {{ onClose?: () => void }} options 메뉴를 닫을 때 (문서 화면에 다시 초점을 준다)
 */
export const createMenuBar = (bar, template, { onClose } = {}) => {
  let openIndex = -1;
  let panels = [];
  const buttons = [];

  const closePanels = (depth = 0) => {
    for (const panel of panels.splice(depth)) panel.remove();
  };

  const close = ({ refocus = true } = {}) => {
    if (openIndex < 0) return;
    openIndex = -1;
    closePanels();
    buttons.forEach((button) => button.classList.remove("is-open"));
    if (refocus) onClose?.();
  };

  const renderPanel = (items, anchorRect, depth) => {
    closePanels(depth);
    const panel = document.createElement("div");
    panel.className = "menu-panel";
    panel.setAttribute("role", "menu");
    for (const item of items) {
      if (item.separator) {
        const line = document.createElement("div");
        line.className = "menu-separator";
        line.setAttribute("role", "separator");
        panel.appendChild(line);
        continue;
      }
      const row = document.createElement("button");
      row.type = "button";
      row.className = "menu-item";
      row.setAttribute("role", item.checked === undefined ? "menuitem" : "menuitemcheckbox");
      if (item.checked !== undefined) row.setAttribute("aria-checked", String(!!item.checked));
      row.disabled = !!item.disabled;
      const check = document.createElement("span");
      check.className = "menu-check";
      if (item.checked) check.appendChild(svgIcon("check"));
      const label = document.createElement("span");
      label.className = "menu-label";
      label.textContent = item.label;
      if (item.title) row.title = item.title;
      const hint = document.createElement("span");
      hint.className = "menu-hint";
      if (item.submenu) hint.appendChild(svgIcon("chevron-right"));
      else hint.textContent = item.hint || "";
      row.append(check, label, hint);
      if (item.submenu) {
        row.setAttribute("aria-haspopup", "menu");
        const openSub = () => {
          if (row.disabled) return;
          renderPanel(item.submenu, row.getBoundingClientRect(), depth + 1);
        };
        row.addEventListener("mouseenter", openSub);
        row.addEventListener("click", openSub);
      } else {
        row.addEventListener("mouseenter", () => closePanels(depth + 1));
        row.addEventListener("click", () => {
          close({ refocus: false });
          // 메뉴를 닫은 뒤에 한다 (고르기 창이 메뉴 위에 뜨지 않게)
          Promise.resolve()
            .then(() => item.onClick?.())
            .catch((error) => console.error(error))
            .finally(() => onClose?.());
        });
      }
      panel.appendChild(row);
    }
    document.body.appendChild(panel);
    // 화면 밖으로 나가지 않게 놓는다 (하위 메뉴는 오른쪽, 자리가 없으면 왼쪽)
    const rect = panel.getBoundingClientRect();
    let left = depth ? anchorRect.right - 2 : anchorRect.left;
    let top = depth ? anchorRect.top - 5 : anchorRect.bottom + 2;
    if (left + rect.width > window.innerWidth - 4) left = depth ? anchorRect.left - rect.width + 2 : window.innerWidth - rect.width - 4;
    if (top + rect.height > window.innerHeight - 4) top = Math.max(4, window.innerHeight - rect.height - 4);
    panel.style.left = `${Math.max(4, left)}px`;
    panel.style.top = `${top}px`;
    panels.push(panel);
    return panel;
  };

  const open = (index) => {
    const menu = template()[index];
    if (!menu?.items) return;
    openIndex = index;
    buttons.forEach((button, i) => button.classList.toggle("is-open", i === index));
    renderPanel(menu.items(), buttons[index].getBoundingClientRect(), 0);
  };

  const render = () => {
    bar.replaceChildren();
    buttons.length = 0;
    template().forEach((menu, index) => {
      if (menu.href) {
        // 링크지만 모양은 다른 메뉴와 같다. 펼친 메뉴가 있으면 마우스를 올릴 때 닫는다
        const link = document.createElement("a");
        link.className = "menubar-item menubar-link";
        link.textContent = menu.label;
        link.href = menu.href;
        link.target = "_blank";
        link.rel = "noopener";
        if (menu.title) link.title = menu.title;
        link.addEventListener("mouseenter", () => {
          if (openIndex >= 0) close({ refocus: false });
        });
        buttons.push(link);
        bar.appendChild(link);
        return;
      }
      const button = document.createElement("button");
      button.type = "button";
      button.className = "menubar-item";
      button.textContent = menu.label;
      button.setAttribute("aria-haspopup", "menu");
      button.addEventListener("mousedown", (event) => {
        event.preventDefault();
        if (openIndex === index) close();
        else open(index);
      });
      button.addEventListener("mouseenter", () => {
        if (openIndex >= 0 && openIndex !== index) open(index);
      });
      button.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " " || event.key === "ArrowDown") {
          event.preventDefault();
          open(index);
          panels[0]?.querySelector(".menu-item:not(:disabled)")?.focus();
        }
      });
      buttons.push(button);
      bar.appendChild(button);
    });
  };

  // 메뉴 밖을 누르거나, 문서 화면(iframe)으로 초점이 가면 닫는다
  document.addEventListener(
    "mousedown",
    (event) => {
      if (openIndex < 0) return;
      if (event.target.closest?.(".menu-panel, .menubar-item")) return;
      close({ refocus: false });
    },
    true
  );
  window.addEventListener("blur", () => close({ refocus: false }));
  window.addEventListener("resize", () => close({ refocus: false }));
  document.addEventListener("keydown", (event) => {
    if (openIndex < 0) return;
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return;
    }
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      // 펼치는 메뉴만 오간다 (링크는 건너뛴다)
      const menus = buttons.map((button, i) => (button.tagName === "BUTTON" ? i : -1)).filter((i) => i >= 0);
      const at = menus.indexOf(openIndex);
      open(menus[(at + (event.key === "ArrowRight" ? 1 : -1) + menus.length) % menus.length]);
      panels[0]?.querySelector(".menu-item:not(:disabled)")?.focus();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const panel = panels.at(-1);
      const rows = [...(panel?.querySelectorAll(".menu-item:not(:disabled)") || [])];
      if (!rows.length) return;
      const at = rows.indexOf(document.activeElement);
      const next = at < 0 ? (event.key === "ArrowDown" ? 0 : rows.length - 1) : (at + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
      rows[next].focus();
    }
  });

  render();
  return { close, isOpen: () => openIndex >= 0 };
};
