// 음성 인식 엔진(whisper.cpp의 whisper-cli)을 engines/<플랫폼>-<cpu>/에 받아 둔다. 설치판에 그대로 들어간다(electron-builder.yml extraResources).
// Windows: 그래픽 카드(Vulkan — NVIDIA·AMD·Intel 공통)로 인식하는 엔진을 같은 판의 소스로 만든다. Vulkan SDK(환경 변수 VULKAN_SDK)와
//   Visual Studio C++ 도구, cmake·ninja가 있어야 한다. 그래픽 카드가 없는 컴퓨터에서는 엔진이 스스로 CPU로 돈다(ggml-cpu-*.dll).
//   Vulkan SDK가 없으면 whisper.cpp 공식 배포 파일(CPU판)을 받는다 — 이 판은 그래픽 카드를 쓰지 않아 16분 영상에 6분쯤 걸리고 CPU가 뜨거워진다.
// Mac: 공식 배포 실행 파일이 없어 같은 버전의 소스를 받아 cmake로 만든다(Metal 사용). Xcode 명령줄 도구와 cmake가 있어야 한다.
// 사용: node scripts/fetch-engines.mjs   (이미 있으면 건너뛴다. --force로 다시 받는다. --cpu는 Windows에서 CPU판을 받는다)
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
// whisper.cpp 판 (https://github.com/ggml-org/whisper.cpp/releases). RELEASE는 Windows CPU판 파일과 Windows Vulkan판 소스의 태그.
const RELEASE = "b5454";
const SOURCE_TAG = "v1.9.5";
const WINDOWS = {
  url: `https://github.com/ggml-org/whisper.cpp/releases/download/${RELEASE}/whisper-bin-x64.zip`,
  sha256: "6ba69e3482d7826214f90a6a9c84ca07782aec1e1d0c6a7c30c994fd5d816ccb",
};
// 실행에 필요한 것만 (테스트·예제 실행 파일은 뺀다). ggml-vulkan.dll은 Vulkan판에만 있다.
const keepWindows = (name) => name === "whisper-cli.exe" || /^(whisper|ggml|ggml-base|ggml-vulkan|ggml-cpu-[\w-]+)\.dll$/i.test(name);
const force = process.argv.includes("--force");
const cpuOnly = process.argv.includes("--cpu");
const target = path.join(root, "engines", `${process.platform}-${process.arch}`);
const exe = path.join(target, process.platform === "win32" ? "whisper-cli.exe" : "whisper-cli");

if (fs.existsSync(exe) && !force) {
  console.log(`엔진이 이미 있어요: ${exe}`);
  process.exit(0);
}

const download = async (url) => {
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok) throw new Error(`받지 못했어요 (HTTP ${response.status}): ${url}`);
  return Buffer.from(await response.arrayBuffer());
};

const windowsTar = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");

/** Visual Studio C++ 도구의 vcvars64.bat (cl이 이미 PATH에 있으면 null) */
const findVcvars = () => {
  try {
    execFileSync("where", ["cl"], { stdio: "ignore" });
    return null;
  } catch {
    // 개발자 명령 창이 아니다
  }
  const vswhere = path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Microsoft Visual Studio", "Installer", "vswhere.exe");
  if (!fs.existsSync(vswhere)) throw new Error("Visual Studio C++ 도구를 찾지 못했어요 (vswhere.exe 없음).");
  const install = execFileSync(vswhere, ["-latest", "-products", "*", "-requires", "Microsoft.VisualStudio.Component.VC.Tools.x86.x64", "-property", "installationPath"], { encoding: "utf8" }).trim();
  const vcvars = path.join(install, "VC", "Auxiliary", "Build", "vcvars64.bat");
  if (!install || !fs.existsSync(vcvars)) throw new Error("Visual Studio C++ 도구(vcvars64.bat)를 찾지 못했어요.");
  return vcvars;
};

/** Windows Vulkan판: 소스를 받아 만든다. 결과 bin 폴더를 돌려준다. */
const buildWindowsVulkan = async (work, sdk) => {
  const tarball = await download(`https://github.com/ggml-org/whisper.cpp/archive/refs/tags/${RELEASE}.tar.gz`);
  fs.writeFileSync(path.join(work, "src.tar.gz"), tarball);
  execFileSync(windowsTar, ["-xzf", "src.tar.gz"], { cwd: work });
  const src = fs.readdirSync(work).map((name) => path.join(work, name)).find((dir) => fs.existsSync(path.join(dir, "CMakeLists.txt")));
  if (!src) throw new Error("받은 소스에서 CMakeLists.txt를 찾지 못했어요.");
  const build = path.join(src, "build");
  const configure = [
    "cmake", "-S", `"${src}"`, "-B", `"${build}"`, "-G", "Ninja",
    "-DCMAKE_BUILD_TYPE=Release", "-DBUILD_SHARED_LIBS=ON", "-DGGML_NATIVE=OFF",
    // 그래픽 카드 엔진과 CPU 엔진(세대별)을 따로 DLL로 만들어, 실행할 때 이 컴퓨터에 맞는 것을 고른다
    "-DGGML_BACKEND_DL=ON", "-DGGML_CPU_ALL_VARIANTS=ON", "-DGGML_VULKAN=ON",
    "-DWHISPER_BUILD_TESTS=OFF", "-DWHISPER_SDL2=OFF", `"-DCMAKE_PREFIX_PATH=${sdk}"`,
  ].join(" ");
  // whisper-cli는 백엔드 DLL을 링크하지 않으므로(실행할 때 읽음) 전체를 만든다
  const steps = `${configure} && cmake --build "${build}"`;
  const vcvars = findVcvars();
  // 경로가 길면 Vulkan 셰이더 도구를 만드는 하위 빌드가 Windows 경로 길이 제한(260자)에 걸린다. 임시 폴더는 짧은 편이 좋다.
  execFileSync("cmd.exe", ["/d", "/s", "/c", vcvars ? `"call "${vcvars}" >nul && ${steps}"` : `"${steps}"`], { stdio: "inherit", windowsVerbatimArguments: true });
  return path.join(build, "bin");
};

// whisper-cli는 명령줄 글자를 시스템 코드 페이지(한국어 Windows는 CP949)로 읽는다. 단어장(--prompt)의 한글이 깨지지 않게
// 실행 파일에 'UTF-8로 읽기' 설정(activeCodePage)을 넣는다. Windows 10 1903 이상에서 듣는다. stt.cjs는 VERSION.txt의 utf8 표시를 보고 단어장을 넘긴다.
const UTF8_MANIFEST = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <application xmlns="urn:schemas-microsoft-com:asm.v3"><windowsSettings>
    <activeCodePage xmlns="http://schemas.microsoft.com/SMI/2019/WindowsSettings">UTF-8</activeCodePage>
  </windowsSettings></application>
  <trustInfo xmlns="urn:schemas-microsoft-com:asm.v3"><security><requestedPrivileges>
    <requestedExecutionLevel level="asInvoker" uiAccess="false"/>
  </requestedPrivileges></security></trustInfo>
</assembly>
`;

/** Windows SDK의 mt.exe (가장 새 판). 없으면 null */
const findMt = () => {
  const kits = path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Windows Kits", "10", "bin");
  try {
    const versions = fs.readdirSync(kits).filter((name) => /^10\./.test(name)).sort((a, b) => a.localeCompare(b, "en", { numeric: true })).reverse();
    for (const version of versions) {
      const mt = path.join(kits, version, "x64", "mt.exe");
      if (fs.existsSync(mt)) return mt;
    }
  } catch {
    // Windows SDK가 없다
  }
  return null;
};

const work = fs.mkdtempSync(path.join(os.tmpdir(), "wnv-eng-"));
let flavor = "";
try {
  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(target, { recursive: true });
  if (process.platform === "win32") {
    const sdk = process.env.VULKAN_SDK;
    let from;
    if (sdk && !cpuOnly) {
      if (!fs.existsSync(sdk)) throw new Error(`VULKAN_SDK 폴더가 없어요: ${sdk}`);
      from = await buildWindowsVulkan(work, sdk);
      if (!fs.existsSync(path.join(from, "ggml-vulkan.dll"))) throw new Error("ggml-vulkan.dll이 만들어지지 않았어요.");
      flavor = "vulkan";
    } else {
      if (!cpuOnly) console.warn("Vulkan SDK(VULKAN_SDK)가 없어 CPU판 엔진을 받아요. 이 엔진은 그래픽 카드를 쓰지 않아요.");
      const zip = await download(WINDOWS.url);
      const hash = crypto.createHash("sha256").update(zip).digest("hex");
      if (hash !== WINDOWS.sha256) throw new Error(`확인 값이 달라요: ${hash}`);
      const zipFile = path.join(work, "engine.zip");
      fs.writeFileSync(zipFile, zip);
      // Windows 10 이상에 들어 있는 tar(bsdtar)는 zip도 푼다
      execFileSync(windowsTar, ["-xf", zipFile, "-C", work]);
      from = path.join(work, "Release");
      flavor = "cpu";
    }
    for (const name of fs.readdirSync(from).filter(keepWindows)) fs.copyFileSync(path.join(from, name), path.join(target, name));
    const mt = findMt();
    if (mt) {
      const manifest = path.join(work, "utf8.manifest");
      fs.writeFileSync(manifest, UTF8_MANIFEST);
      execFileSync(mt, ["-nologo", "-manifest", manifest, `-outputresource:${exe};#1`], { stdio: "inherit" });
      flavor += " utf8";
    } else {
      console.warn("Windows SDK의 mt.exe가 없어 UTF-8 설정을 넣지 못했어요. 단어장(한글)은 쓰지 않아요.");
    }
  } else if (process.platform === "darwin") {
    const tarball = await download(`https://github.com/ggml-org/whisper.cpp/archive/refs/tags/${SOURCE_TAG}.tar.gz`);
    fs.writeFileSync(path.join(work, "src.tar.gz"), tarball);
    execFileSync("tar", ["-xzf", "src.tar.gz"], { cwd: work });
    const src = path.join(work, `whisper.cpp-${SOURCE_TAG.replace(/^v/, "")}`);
    const build = path.join(src, "build");
    execFileSync("cmake", ["-S", src, "-B", build, "-DCMAKE_BUILD_TYPE=Release", "-DBUILD_SHARED_LIBS=OFF", "-DGGML_METAL=ON", "-DGGML_METAL_EMBED_LIBRARY=ON", "-DWHISPER_BUILD_TESTS=OFF", "-DCMAKE_OSX_DEPLOYMENT_TARGET=12.0"], { stdio: "inherit" });
    execFileSync("cmake", ["--build", build, "--config", "Release", "-j", String(os.cpus().length), "--target", "whisper-cli"], { stdio: "inherit" });
    fs.copyFileSync(path.join(build, "bin", "whisper-cli"), exe);
    fs.chmodSync(exe, 0o755);
    flavor = "metal";
  } else {
    throw new Error("이 운영체제의 엔진은 아직 준비하지 않았어요.");
  }
  fs.writeFileSync(path.join(target, "VERSION.txt"), `whisper.cpp ${process.platform === "win32" ? RELEASE : SOURCE_TAG} ${flavor} (MIT) https://github.com/ggml-org/whisper.cpp\n`);
  console.log(`엔진을 받았어요 (${flavor}): ${target}`);
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
