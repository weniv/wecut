// 확인창이 열린 동안 뒤쪽 편집기·메뉴로 초점이나 단축키가 넘어가지 않게 한다.
export const containModal = (backdrop, box) => {
  const doc = box.ownerDocument;
  const previous = doc.activeElement;
  const blocked = [];
  for (let node = backdrop; node && node !== doc.body; node = node.parentElement) {
    for (const sibling of node.parentElement?.children || []) {
      if (sibling !== node && !sibling.inert) {
        sibling.inert = true;
        blocked.push(sibling);
      }
    }
  }
  const buttons = () => [...box.querySelectorAll("button:not(:disabled)")];
  const focusInside = () => {
    if (!box.isConnected) return;
    if (!box.contains(doc.activeElement)) (box.querySelector(".primary, .is-primary") || buttons()[0])?.focus();
  };
  // iframe의 Window.focus()는 부모 문서에 focusin을 보내지 않는다.
  const onBlur = () => queueMicrotask(focusInside);
  const onKey = (event) => {
    event.stopImmediatePropagation();
    if (event.key === "Tab") {
      event.preventDefault();
      const items = buttons();
      const at = items.indexOf(doc.activeElement);
      const next = at < 0 ? (event.shiftKey ? items.length - 1 : 0) : (at + (event.shiftKey ? -1 : 1) + items.length) % items.length;
      items[next]?.focus();
    } else if (((event.ctrlKey || event.metaKey) && ["KeyS", "KeyO", "KeyP"].includes(event.code)) || event.altKey) {
      event.preventDefault();
    }
  };
  doc.addEventListener("keydown", onKey, true);
  doc.addEventListener("focusin", focusInside, true);
  doc.defaultView.addEventListener("blur", onBlur);
  // 브라우저의 모달 최상위 계층으로 올린다. 늦게 준비된 iframe도 초점을 가져갈 수 없다.
  if (typeof backdrop.showModal === "function") {
    backdrop.setAttribute("role", "presentation");
    Object.assign(backdrop.style, { width: "100%", height: "100%", maxWidth: "none", maxHeight: "none", margin: "0", padding: "0", border: "0" });
    backdrop.showModal();
  }
  return () => {
    doc.removeEventListener("keydown", onKey, true);
    doc.removeEventListener("focusin", focusInside, true);
    doc.defaultView.removeEventListener("blur", onBlur);
    for (const element of blocked) element.inert = false;
    if (previous?.isConnected) previous.focus?.();
  };
};
