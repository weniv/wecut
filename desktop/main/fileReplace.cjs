// 임시 파일을 원본 자리로 바꿔 끼운다.
// rclone(WinFsp)으로 붙인 드라이브(위니브 드라이브 W: 등)는 있는 파일 위로의 rename을 Windows에는
// 성공이라 알리고 속으로는 캐시에서 실패해, 몇 초 뒤 옛 내용이 서버에 올라가 저장이 되돌아간다.
// 그래서 NTFS·ReFS 로컬 디스크가 아닌 곳에서는 원본을 옆 이름으로 비킨 뒤 빈 자리로 rename한다.
// 새 내용은 이미 임시 파일에 다 있으므로, 두 번째 rename이 실패하면 비킨 원본을 되돌려 놓는다.
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { execFile } = require("node:child_process");

const LOCAL_ATOMIC_FORMATS = new Set(["NTFS", "REFS"]);
const replaceModes = new Map();

/** "rename"(로컬 NTFS·ReFS) 또는 "swap". 시험은 WECUT_REPLACE_MODE로 강제한다. */
const replaceModeOf = (target) => {
  const forced = process.env.WECUT_REPLACE_MODE;
  if (forced === "swap" || forced === "rename") return Promise.resolve(forced);
  if (process.platform !== "win32") return Promise.resolve("rename");
  const root = path.parse(path.resolve(target)).root;
  if (!/^[a-z]:\\$/i.test(root)) return Promise.resolve("swap"); // UNC는 안전한 쪽
  const key = root.toUpperCase();
  if (!replaceModes.has(key)) {
    replaceModes.set(key, new Promise((resolve) => {
      const script = `$d=[IO.DriveInfo]::new('${key}'); [string]$d.DriveType + '|' + $d.DriveFormat`;
      execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 5000, windowsHide: true }, (error, stdout) => {
        const [type, format] = String(stdout || "").trim().split("|");
        resolve(!error && type === "Fixed" && LOCAL_ATOMIC_FORMATS.has(String(format).toUpperCase()) ? "rename" : "swap");
      });
    }));
  }
  return replaceModes.get(key);
};

// Windows는 다른 프로세스가 대상 파일을 잠깐 읽는 중이면 EPERM·EBUSY로 거절한다. 짧게 다시 시도한다.
const renameWithRetry = async (from, to) => {
  for (let attempt = 0; ; attempt++) {
    try { return await fs.promises.rename(from, to); }
    catch (error) {
      if (process.platform !== "win32" || !["EPERM", "EACCES", "EBUSY"].includes(error.code) || attempt >= 20) throw error;
      await new Promise((resolve) => setTimeout(resolve, Math.min(10 * 2 ** attempt, 100)));
    }
  }
};

const swapReplacing = async (from, to) => {
  const aside = path.join(path.dirname(to), `.${path.basename(to)}.${process.pid}.${randomUUID()}.old`);
  let moved = false;
  try { await renameWithRetry(to, aside); moved = true; }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  try { await renameWithRetry(from, to); }
  catch (error) {
    if (moved) {
      try { await renameWithRetry(aside, to); }
      catch { error.message = `${error.message} (원본은 ${aside} 파일로 남아 있어요)`; error.asidePath = aside; }
    }
    throw error;
  }
  if (moved) await fs.promises.rm(aside, { force: true }).catch(() => {});
};

const replaceFile = async (from, to) => ((await replaceModeOf(to)) === "swap" ? swapReplacing(from, to) : renameWithRetry(from, to));

module.exports = { replaceFile, replaceModeOf, swapReplacing };
