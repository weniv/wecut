// Windows 설치 화면(NSIS)에 보일 사용권 파일을 LICENSE에서 만든다.
// NSIS는 BOM 없는 UTF-8 글을 시스템 인코딩(한국어 Windows는 CP949)으로 읽어 한글이 깨진다.
// electron-builder는 license를 직접 지정하면 BOM을 붙여 주지 않으므로, UTF-8 BOM과 Windows 줄바꿈(CRLF)으로 따로 쓴다.
// 저장소의 LICENSE는 그대로 둔다 (GitHub·SPDX용).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
export const INSTALLER_LICENSE = "desktop/build/installer-license.txt";

/** LICENSE 글 → 설치 화면용 바이트 (UTF-8 BOM + CRLF) */
export const installerLicense = (text) =>
  Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text.replace(/^﻿/, "").replace(/\r?\n/g, "\r\n"), "utf8")]);

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  fs.writeFileSync(path.join(root, INSTALLER_LICENSE), installerLicense(fs.readFileSync(path.join(root, "LICENSE"), "utf8")));
  console.log(`Installer license: ${INSTALLER_LICENSE}`);
}
