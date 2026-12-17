// Windows판에 들어 있는 ffmpeg(ffmpeg-static이 받는 gyan.dev 6.1.1 essentials 빌드, GPL v3)의 대응 소스 묶음을 만든다.
//   release/wecut-<버전>-ffmpeg-source-windows.tar.gz
// FFmpeg 공식 배포본(빌드에 쓰인 커밋과 같은 판), gyan.dev 빌드 설명(설정·라이브러리 판), 함께 묶인 라이브러리의 원본 주소,
// GPL 전문, 소스 요청 안내를 담는다. wecut 앱은 ffmpeg를 별도 프로그램으로 실행할 뿐 함께 빌드(링크)하지 않는다.
//   node scripts/ffmpeg-source-windows.mjs
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
const FFMPEG = {
  version: "6.1.1",
  url: "https://ffmpeg.org/releases/ffmpeg-6.1.1.tar.xz",
  sha256: "8684f4b00f94b85461884c3719382f1261f0d9eb3d59640a1f4ac0873616f968",
  commit: "e38092ef9395d7049f871ef4d5411eb410e283e0",
  // ffmpeg.org가 GitHub Windows 러너의 연결을 받지 않을 때(0.8.3 출시 때 두 번 연속 시간 초과) 쓰는 사본:
  // 앞서 올린 소스 묶음 안의 같은 파일. 아래에서 SHA-256을 똑같이 확인한다.
  fallback: {
    url: "https://github.com/weniv/wenote-releases/releases/download/wecut-ffmpeg-source/wecut-0.8.2-ffmpeg-source-windows.tar.gz",
    entry: "wecut-0.8.2-ffmpeg-source-windows/ffmpeg-6.1.1.tar.xz",
  },
};
// Windows에서는 System32의 tar.exe로 묶고 푼다
const TAR = process.platform === "win32" ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "tar";
const STATIC = path.join(root, "node_modules/ffmpeg-static");
const BUILD_README = path.join(STATIC, "ffmpeg.exe.README");

// gyan.dev 빌드에 묶인 라이브러리 (빌드 설명의 이름 → 원본 저장소)
const UPSTREAM = {
  AMF: "https://github.com/GPUOpen-LibrariesAndSDKs/AMF",
  aom: "https://aomedia.googlesource.com/aom",
  AviSynthPlus: "https://github.com/AviSynth/AviSynthPlus",
  ffnvcodec: "https://github.com/FFmpeg/nv-codec-headers",
  freetype: "https://gitlab.freedesktop.org/freetype/freetype",
  fribidi: "https://github.com/fribidi/fribidi",
  gsm: "https://www.quut.com/gsm/",
  harfbuzz: "https://github.com/harfbuzz/harfbuzz",
  lame: "https://lame.sourceforge.io/",
  libass: "https://github.com/libass/libass",
  libgme: "https://github.com/libgme/game-music-emu",
  "libopencore-amrnb": "https://sourceforge.net/projects/opencore-amr/",
  "libopencore-amrwb": "https://sourceforge.net/projects/opencore-amr/",
  libssh: "https://git.libssh.org/projects/libssh.git",
  libtheora: "https://github.com/xiph/theora",
  libwebp: "https://chromium.googlesource.com/webm/libwebp",
  oneVPL: "https://github.com/intel/libvpl",
  openmpt: "https://github.com/OpenMPT/openmpt",
  opus: "https://github.com/xiph/opus",
  rubberband: "https://github.com/breakfastquay/rubberband",
  SDL: "https://github.com/libsdl-org/SDL",
  speex: "https://github.com/xiph/speex",
  srt: "https://github.com/Haivision/srt",
  vidstab: "https://github.com/georgmartius/vid.stab",
  vmaf: "https://github.com/Netflix/vmaf",
  "vo-amrwbenc": "https://sourceforge.net/projects/opencore-amr/",
  vorbis: "https://github.com/xiph/vorbis",
  vpx: "https://chromium.googlesource.com/webm/libvpx",
  x264: "https://code.videolan.org/videolan/x264",
  x265: "https://bitbucket.org/multicoreware/x265_git",
  xvid: "https://labs.xvid.com/source/",
  zeromq: "https://github.com/zeromq/libzmq",
  zimg: "https://github.com/sekrit-twc/zimg",
};

const readme = fs.readFileSync(BUILD_README, "utf8");
const versions = readme.split(/external libraries' versions:\s*/)[1]?.split(/\r?\n\s*\r?\n/)[0] || "";
const libraries = versions
  .split(/\r?\n/)
  .map((line) => line.trim())
  .filter(Boolean)
  .map((line) => {
    const [name, ...rest] = line.split(/\s+/);
    return { name, version: rest.join(" "), url: UPSTREAM[name] || "" };
  });
const unknown = libraries.filter((item) => !item.url).map((item) => item.name);
if (unknown.length) throw new Error(`원본 주소를 모르는 라이브러리: ${unknown.join(", ")}`);

const download = async (url) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(180000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
};

// 공식 배포본을 세 번까지 받아 보고, 안 되면 앞서 올린 소스 묶음에서 같은 파일을 꺼낸다
const fetchFfmpeg = async (work) => {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      return await download(FFMPEG.url);
    } catch (error) {
      console.warn(`FFmpeg 소스 받기 ${attempt}번째 실패 (${FFMPEG.url}): ${error.cause?.code || error.message}`);
      if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 5000 * attempt));
    }
  }
  console.warn(`앞서 올린 소스 묶음에서 꺼내요: ${FFMPEG.fallback.url}`);
  const bundle = path.join(work, "fallback.tar.gz");
  fs.writeFileSync(bundle, await download(FFMPEG.fallback.url));
  const out = path.join(work, "fallback");
  fs.mkdirSync(out);
  execFileSync(TAR, ["-xzf", bundle, "-C", out, FFMPEG.fallback.entry], { stdio: "inherit" });
  const tarball = fs.readFileSync(path.join(out, FFMPEG.fallback.entry));
  fs.rmSync(bundle);
  fs.rmSync(out, { recursive: true, force: true });
  return tarball;
};

const work = fs.mkdtempSync(path.join(os.tmpdir(), "wecut-ffmpeg-src-"));
const name = `wecut-${version}-ffmpeg-source-windows`;
const dir = path.join(work, name);
fs.mkdirSync(dir);
try {
  const tarball = await fetchFfmpeg(work);
  const hash = crypto.createHash("sha256").update(tarball).digest("hex");
  if (hash !== FFMPEG.sha256) throw new Error(`FFmpeg 소스 확인 값이 달라요: ${hash}`);
  fs.writeFileSync(path.join(dir, `ffmpeg-${FFMPEG.version}.tar.xz`), tarball);
  fs.copyFileSync(BUILD_README, path.join(dir, "gyan.dev-build-README.txt"));
  fs.copyFileSync(path.join(STATIC, "LICENSE"), path.join(dir, "COPYING.GPLv3"));
  fs.writeFileSync(
    path.join(dir, "README.txt"),
    [
      `wecut ${version} — Windows판에 들어 있는 ffmpeg의 소스 (GPL v3)`,
      "",
      "Windows판의 resources/ffmpeg/ffmpeg.exe는 gyan.dev가 만든 FFmpeg 6.1.1 essentials 정적 빌드입니다 (npm 패키지 ffmpeg-static 5.3.0, 바이너리 b6.1.1).",
      `- ffmpeg-${FFMPEG.version}.tar.xz: FFmpeg 공식 배포본 (${FFMPEG.url}, SHA-256 ${FFMPEG.sha256}). 빌드에 쓰인 커밋 ${FFMPEG.commit}(n6.1.1)과 같은 판입니다.`,
      "- gyan.dev-build-README.txt: 빌드 설정(configure)과 함께 묶인 라이브러리의 판 (빌드 제공자가 실행 파일과 함께 낸 설명)",
      "- 빌드 방법: https://www.gyan.dev/ffmpeg/builds/ (gyan.dev의 빌드 안내)",
      "",
      "함께 묶인 라이브러리와 원본 (판은 gyan.dev-build-README.txt 기준):",
      ...libraries.map((item) => `- ${item.name} ${item.version}: ${item.url}`),
      "",
      "소스 요청: 위 라이브러리를 포함한 전체 대응 소스(Corresponding Source)가 필요하면 아래로 요청해 주세요.",
      "이 판을 배포하는 동안과 그 뒤 3년 동안, 요청한 분께 소스를 실비 이하로 제공합니다.",
      "  https://github.com/weniv/wenote-releases/issues  (WENIV)",
      "",
      "wecut 앱은 ffmpeg를 별도 프로그램으로 실행할 뿐 함께 빌드(링크)하지 않습니다. 앱의 라이선스는 앱의 LICENSE를 따릅니다.",
      "",
    ].join("\n")
  );
  fs.mkdirSync(path.join(root, "release"), { recursive: true });
  const out = path.join(root, "release", `${name}.tar.gz`);
  execFileSync(TAR, ["-czf", out, "-C", work, name]);
  console.log(`소스 묶음: ${out} (${(fs.statSync(out).size / 1024 / 1024).toFixed(1)}MB, 라이브러리 ${libraries.length}개)`);
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
