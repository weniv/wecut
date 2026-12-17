// 로컬 빌드 또는 배포한 웹판에서 확인창·메뉴의 키보드 동작을 실제로 확인한다.
// WEB_CHECK_BASE=https://... npm run web:check (없으면 로컬 빌드를 연다)
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { preview } from "vite";
import { chromium, firefox, webkit } from "playwright";

const root = fileURLToPath(new URL("../", import.meta.url));
const mainApp = fs.existsSync(path.join(root, "vite.web.config.js"));
const configFile = path.join(root, mainApp ? "vite.web.config.js" : "web/vite.config.js");
const BASE = (process.env.WEB_CHECK_BASE || "").replace(/\/+$/, "");
const server = BASE ? null : await preview({ configFile, preview: { host: "127.0.0.1", port: 0, open: false } });
const origin = BASE || `http://127.0.0.1:${server.httpServer.address().port}`;
try {
  for (const [name, engine] of Object.entries({ chromium, firefox, webkit })) {
    const browser = await engine.launch();
    try {
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      await context.route("https://dev.wenivops.co.kr/**", (route) => route.fulfill({ status: 200, headers: { "access-control-allow-origin": origin, "access-control-allow-headers": "Content-Type, Session-Id" }, contentType: "application/json", body: '{"session_id":"web-check"}' }));
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(origin + "/");
      // 첫 안내 문서를 준비하는 동안 메뉴부터 보일 수 있다. 실제 문서 화면이 붙은 뒤 입력한다.
      await page.waitForFunction(() => {
        const frame = document.querySelector(".doc-frame.is-active") || document.querySelector(".doc-frame");
        const win = frame?.contentWindow;
        return !!(win && (win.wenote || win.kodocs || win.wsheet || win.wenotePdf || win.wnv));
      });
      await page.locator(".menubar-item").filter({ hasText: /^도움말$/ }).click();
      await page.locator(mainApp ? ".menubar-entry" : ".menu-item").filter({ hasText: /(wenote|wecut).*정보$/ }).click();
      const dialog = page.locator('[aria-modal="true"]');
      await dialog.waitFor({ state: "visible" });
      assert.ok(await dialog.getAttribute("aria-labelledby"), "확인창에는 읽을 수 있는 이름이 있어야 한다");
      const beforeFrames = await page.locator("iframe").count();
      await page.evaluate(() => document.querySelector(".doc-frame")?.contentWindow?.focus());
      assert.ok(await dialog.evaluate((box) => box.contains(document.activeElement)), "늦게 준비된 문서 화면이 확인창 초점을 빼앗지 않는다");
      await page.keyboard.press("Alt+n");
      assert.equal(await page.locator("iframe").count(), beforeFrames, "확인창 뒤에 새 문서를 만들지 않는다");
      await page.keyboard.press("Tab");
      assert.ok(await dialog.evaluate((box) => box.contains(document.activeElement)));
      await page.keyboard.press("Shift+Tab");
      assert.ok(await dialog.evaluate((box) => box.contains(document.activeElement)));
      await page.evaluate(() => document.querySelector(".menubar-item").focus());
      assert.ok(await dialog.evaluate((box) => box.contains(document.activeElement)), "뒤쪽 메뉴로 초점을 옮길 수 없다");
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert.equal(await page.locator(".menubar[inert], .menubar-menus[inert], .frames[inert]").count(), 0, "확인창을 닫으면 편집 화면을 다시 쓴다");
      if (!mainApp && await page.evaluate(() => typeof (window.wsheetHost || window.kodocsHost || window.wenoteHost)?.menu === "function")) {
        await page.evaluate(() => {
          const host = window.wsheetHost || window.kodocsHost || window.wenoteHost;
          host.menu(window, "connectClaude");
          host.menu(window, "connectCodex");
        });
        await page.getByRole("alertdialog", { name: /Claude Desktop/ }).waitFor();
        assert.equal(await dialog.count(), 1, "여러 확인창을 겹치지 않는다");
        await page.keyboard.press("Shift+Tab");
        assert.equal(await page.evaluate(() => document.activeElement.textContent), "닫기");
        await page.keyboard.press("Escape");
        await page.getByRole("alertdialog", { name: /Codex/ }).waitFor();
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
      }
      assert.deepEqual(errors, [], "웹 화면 오류");
      console.log(`PASS ${name}: modal focus, shortcuts, accessible name (${origin})`);
      await context.close();
    } finally {
      await browser.close();
    }
  }
} finally {
  await server?.close();
}
