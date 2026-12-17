// 오른쪽 클릭 메뉴: 타임라인의 클립·고른 구간·자막·캐릭터·빈 곳, 미리보기의 캐릭터·글자.
// 할 수 있는 일을 단축키와 함께 보여 준다. ↑·↓로 고르고 Enter로 실행, Esc나 바깥을 누르면 닫는다.
import { useEffect, useLayoutEffect, useRef, useState } from "react";

/**
 * @param {{ x: number, y: number, title?: string, items: ({ label: string, hint?: string, onClick: () => void, disabled?: boolean, danger?: boolean } | "-")[], onClose: () => void }} props
 */
const ContextMenu = ({ x, y, title, items, onClose }) => {
  const ref = useRef(null);
  const [spot, setSpot] = useState({ left: x, top: y });

  // 화면 밖으로 나가지 않게
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setSpot({ left: Math.max(4, Math.min(x, window.innerWidth - rect.width - 4)), top: Math.max(4, Math.min(y, window.innerHeight - rect.height - 4)) });
    el.querySelector("button:not(:disabled)")?.focus();
  }, [x, y]);

  useEffect(() => {
    const close = (event) => {
      if (!ref.current?.contains(event.target)) onClose();
    };
    const onBlur = () => onClose();
    window.addEventListener("pointerdown", close, true);
    window.addEventListener("blur", onBlur);
    window.addEventListener("resize", onBlur);
    return () => {
      window.removeEventListener("pointerdown", close, true);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("resize", onBlur);
    };
  }, [onClose]);

  const onKeyDown = (event) => {
    const buttons = [...ref.current.querySelectorAll("button:not(:disabled)")];
    const index = buttons.indexOf(document.activeElement);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const step = event.key === "ArrowDown" ? 1 : -1;
      buttons[(index + step + buttons.length) % buttons.length]?.focus();
    } else if (event.key === "Home") buttons[0]?.focus();
    else if (event.key === "End") buttons.at(-1)?.focus();
    else if (event.key === "Escape" || event.key === "Tab") onClose();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <div ref={ref} className="context-menu" role="menu" aria-label={title || "메뉴"} style={spot} onKeyDown={onKeyDown} onContextMenu={(event) => event.preventDefault()}>
      {title && <div className="context-title">{title}</div>}
      {items.map((item, index) =>
        item === "-" ? (
          <div key={`sep-${index}`} className="context-separator" role="separator" />
        ) : (
          <button
            key={item.label}
            type="button"
            role="menuitem"
            className={item.danger ? "is-danger" : ""}
            disabled={item.disabled}
            onClick={() => {
              onClose();
              item.onClick();
            }}
          >
            <span>{item.label}</span>
            {item.hint && <kbd>{item.hint}</kbd>}
          </button>
        )
      )}
    </div>
  );
};

export default ContextMenu;
