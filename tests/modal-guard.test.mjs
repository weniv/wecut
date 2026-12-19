// 대화창이 떠 있는 동안 뒤쪽 편집 글쇠·메뉴 명령이 막히는지
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { isModalOpen, blockedByModal } from "../desktop/renderer/lib/modal.js";

const doc = (open) => ({ querySelector: (sel) => (open && sel.includes("aria-modal") ? {} : null) });

test("열린 창이 있으면 편집·재생 명령은 막고, 저장·내보내기·도움말은 통과", () => {
  assert.equal(isModalOpen(doc(true)), true);
  assert.equal(isModalOpen(doc(false)), false);
  for (const c of ["edit:delete", "edit:rippleDelete", "edit:split", "edit:undo", "edit:deselect", "player:toggle", "clip:earlier", "mark:in", "subtitles:add", "subtitles:clear"]) {
    assert.equal(blockedByModal(c, doc(true)), true, c);
    assert.equal(blockedByModal(c, doc(false)), false, c);
  }
  for (const c of ["save", "saveAs", "export", "help:shortcuts", "subtitles:exportSrt"]) assert.equal(blockedByModal(c, doc(true)), false, c);
});

test("편집 화면이 글쇠·메뉴 앞에서 창을 확인하고, 두 창이 Esc로 닫힌다", () => {
  const editor = fs.readFileSync(new URL("../desktop/renderer/Editor.jsx", import.meta.url), "utf8");
  assert.match(editor, /blockedByModal\(command, document\)/);
  assert.match(editor, /if \(blockedByModal\(command, document\)\) return;\n\s+event\.preventDefault\(\)/);
  for (const f of ["ExportDialog", "SilenceDialog"]) {
    const src = fs.readFileSync(new URL(`../desktop/renderer/components/${f}.jsx`, import.meta.url), "utf8");
    assert.match(src, /event\.key !== "Escape"/, f);
  }
});

test("자막 칸: 글을 모두 지우면 넣지 않고 원래 글로 되돌린다", () => {
  const src = fs.readFileSync(new URL("../desktop/renderer/components/SubtitlePanel.jsx", import.meta.url), "utf8");
  assert.match(src, /if \(!text\.trim\(\)\) return setText\(cue\.text\);/);
  assert.match(src, /text\.trim\(\) \? text : null/);
});
