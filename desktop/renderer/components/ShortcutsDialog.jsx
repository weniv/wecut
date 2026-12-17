// 도움말 → 단축키: 편집 화면에서 쓰는 글쇠와 마우스 동작을 한눈에.
import { useEffect, useRef } from "react";
import { SHORTCUT_GROUPS } from "../lib/shortcuts.js";
import Icon from "./Icon.jsx";

const ShortcutsDialog = ({ onClose }) => {
  const closeRef = useRef(null);
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);
  return (
    <div className="dialog-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="dialog shortcuts-dialog" role="dialog" aria-modal="true" aria-labelledby="shortcuts-title">
        <header className="dialog-head">
          <Icon name="command-line" size="20px" />
          <h2 id="shortcuts-title">단축키</h2>
          <button ref={closeRef} type="button" className="icon-button" onClick={onClose} aria-label="닫기">
            <Icon name="x-mark" size="18px" />
          </button>
        </header>
        <div className="shortcut-groups">
          {SHORTCUT_GROUPS.map((group) => (
            <section key={group.title}>
              <h3>{group.title}</h3>
              <dl>
                {group.items.map(([keys, what]) => (
                  <div key={keys + what}>
                    <dt>
                      <kbd>{keys}</kbd>
                    </dt>
                    <dd>{what}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
        <p className="panel-note">글을 치는 칸(자막·글자·찾기)에서는 글쇠가 글로 들어가고 편집 단축키는 쉬어요.</p>
      </div>
    </div>
  );
};

export default ShortcutsDialog;
