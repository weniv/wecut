// 설치 파일을 배포 저장소(weniv/wenote-releases)의 릴리스에 올린다.
// wenote PDF(wenote-pdf-v0.1.2)와 같은 모양: 태그 wecut-v<버전>, 이름 'wecut <버전>', 본문은 release-notes/<버전>.md(없으면 CHANGELOG의 그 판).
// 함께 넣은 ffmpeg(GPL)의 소스 묶음(wecut-<버전>-ffmpeg-source-*.tar.gz)은 소스 전용 릴리스 wecut-ffmpeg-source에 모으고,
// 판별 릴리스 본문에 그 주소를 적는다 (스토어는 wecut-v 릴리스만 읽으므로 소스 묶음이 내려받기 줄에 섞이지 않는다).
//
//   node scripts/publish-release.mjs                 release/의 설치 파일(.exe, .dmg)과 소스 묶음을 올린다
//   node scripts/publish-release.mjs --dir <폴더>     그 폴더(하위 폴더 포함)에서 찾는다 (GitHub Actions)
//   --draft   초안으로 만든다      --replace   같은 이름의 파일이 이미 있으면 바꾼다      --dry-run 올릴 것만 보여 준다
// 토큰: GH_TOKEN 또는 GITHUB_TOKEN (weniv/wenote-releases에 contents 쓰기 권한), 없으면 git credential에 저장된 GitHub 토큰.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const REPO = process.env.RELEASES_REPO || "weniv/wenote-releases";
const SOURCE_TAG = "wecut-ffmpeg-source";
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const version = pkg.version;
const tag = `wecut-v${version}`;
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const dirIndex = args.indexOf("--dir");
const dir = dirIndex >= 0 ? path.resolve(args[dirIndex + 1]) : path.join(root, "release");

/** CHANGELOG.md의 '## <버전>' 부분 (머리줄 빼고) */
export const releaseNotes = (changelog, wanted = version) => {
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex((line) => new RegExp(`^##\\s+${wanted.replace(/\./g, "\\.")}(\\s|$)`).test(line));
  if (start < 0) return "";
  const end = lines.findIndex((line, index) => index > start && /^##\s/.test(line));
  return lines.slice(start + 1, end < 0 ? undefined : end).join("\n").trim();
};

export const sourceNote = (repo = REPO) =>
  `함께 넣은 영상 처리 프로그램 ffmpeg(GPL v3)의 소스와 빌드 정보: https://github.com/${repo}/releases/tag/${SOURCE_TAG} (wecut 앱은 ffmpeg를 별도 프로그램으로 실행할 뿐 함께 빌드하지 않습니다.)`;

const findFiles = (folder, pattern) => {
  const found = [];
  const visit = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (pattern.test(entry.name)) found.push(full);
    }
  };
  if (fs.existsSync(folder)) visit(folder);
  return found;
};

const token = () => {
  if (process.env.GH_TOKEN || process.env.GITHUB_TOKEN) return process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  try {
    const out = execFileSync("git", ["credential", "fill"], { input: "protocol=https\nhost=github.com\n\n", encoding: "utf8" });
    return out.match(/^password=(.*)$/m)?.[1] || "";
  } catch {
    return "";
  }
};

let auth = "";
const api = async (url, options = {}) => {
  const response = await fetch(url.startsWith("http") ? url : `https://api.github.com${url}`, {
    ...options,
    headers: { Authorization: `Bearer ${auth}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", ...(options.headers || {}) },
  });
  if (response.status === 404 && options.allow404) return null;
  if (!response.ok) throw new Error(`GitHub ${options.method || "GET"} ${url} → ${response.status} ${await response.text()}`);
  return response.status === 204 ? null : response.json();
};

const json = (method, body) => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** 릴리스를 찾거나 만든다 */
const ensureRelease = async (releaseTag, create) => {
  const found = await api(`/repos/${REPO}/releases/tags/${releaseTag}`, { allow404: true });
  if (found) return found;
  const made = await api(`/repos/${REPO}/releases`, json("POST", { tag_name: releaseTag, ...create }));
  console.log(`릴리스를 만들었어요: ${made.html_url}`);
  return made;
};

const upload = async (release, files) => {
  for (const file of files) {
    const name = path.basename(file);
    const existing = release.assets.find((asset) => asset.name === name);
    if (existing) {
      if (!flag("--replace")) {
        console.log(`건너뜀 (이미 있음): ${name}`);
        continue;
      }
      await api(`/repos/${REPO}/releases/assets/${existing.id}`, { method: "DELETE" });
    }
    const target = release.upload_url.replace(/\{.*\}$/, `?name=${encodeURIComponent(name)}`);
    await api(target, { method: "POST", headers: { "Content-Type": name.endsWith(".gz") ? "application/gzip" : "application/octet-stream" }, body: fs.readFileSync(file), duplex: "half" });
    console.log(`올렸어요: ${name}`);
  }
};

const main = async () => {
  const installers = findFiles(dir, new RegExp(`^wecut-${version.replace(/\./g, "\\.")}-.*\\.(exe|dmg)$`, "i"));
  const sources = findFiles(dir, new RegExp(`^wecut-${version.replace(/\./g, "\\.")}-ffmpeg-source-.*\\.tar\\.gz$`, "i"));
  // 본문: release-notes/<버전>.md(사용자용, wenote 가족과 같은 방식)가 있으면 그것, 없으면 CHANGELOG의 그 판
  const notesFile = path.join(root, "release-notes", `${version}.md`);
  const notes = fs.existsSync(notesFile) ? fs.readFileSync(notesFile, "utf8").trim() : releaseNotes(fs.readFileSync(path.join(root, "CHANGELOG.md"), "utf8"));
  if (!notes) throw new Error(`release-notes/${version}.md도, CHANGELOG.md의 '## ${version}' 부분도 없어요.`);
  if (!installers.length) throw new Error(`${dir}에 올릴 설치 파일(wecut-${version}-*.exe/.dmg)이 없어요.`);
  if (!sources.length) throw new Error(`${dir}에 ffmpeg 소스 묶음(wecut-${version}-ffmpeg-source-*.tar.gz)이 없어요. 설치 파일에 든 ffmpeg(GPL)의 소스를 함께 올려야 해요.`);
  const list = (files) => files.map((file) => `- ${path.basename(file)} (${(fs.statSync(file).size / 1024 / 1024).toFixed(1)}MB)`).join("\n");
  console.log(`${REPO} 릴리스 ${tag}\n설치 파일:\n${list(installers)}\n소스 묶음 (→ ${SOURCE_TAG}):\n${list(sources)}\n\n${notes}\n`);
  if (flag("--dry-run")) return;
  auth = token();
  if (!auth) throw new Error("GitHub 토큰이 없어요. GH_TOKEN을 주세요.");
  // 소스를 먼저 올린다 (설치 파일이 공개될 때 소스도 받을 수 있게)
  const sourceRelease = await ensureRelease(SOURCE_TAG, {
    name: "wecut — ffmpeg 소스 (GPL)",
    body: "wecut 설치 파일에 함께 들어 있는 ffmpeg(GPL v3)의 소스와 빌드 정보입니다. 판마다 wecut-<버전>-ffmpeg-source-<windows|mac>.tar.gz로 올립니다.\nwecut 앱은 ffmpeg를 별도 프로그램으로 실행할 뿐 함께 빌드(링크)하지 않습니다. 문의: 이 저장소의 Issues",
    make_latest: "false",
  });
  await upload(sourceRelease, sources);
  const release = await ensureRelease(tag, { name: `wecut ${version}`, body: `${notes}\n\n${sourceNote()}`, draft: flag("--draft"), prerelease: false });
  if (!release.body?.includes(SOURCE_TAG)) await api(`/repos/${REPO}/releases/${release.id}`, json("PATCH", { body: `${release.body || notes}\n\n${sourceNote()}` }));
  await upload(release, installers);
  console.log(`끝: https://github.com/${REPO}/releases/tag/${tag}`);
};

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
