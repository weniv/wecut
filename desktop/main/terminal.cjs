// AI 터미널 실행 공통 코드. wenote에서 고친 뒤 sync:claude-code로 가족 앱에 복사한다.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createRequire } = require("node:module");
const { spawn } = require("node:child_process");

const isFile = (file) => {
  try { return fs.statSync(file).isFile(); } catch { return false; }
};

// .cmd/.ps1을 셸로 실행하지 않고 npm 패키지 안의 실제 실행 파일을 찾는다.
const findCli = (name, env = process.env, platform = process.platform, exists = isFile, arch = process.arch) => {
  const win = platform === "win32";
  const p = win ? path.win32 : path.posix;
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === "PATH");
  const home = (win ? env.USERPROFILE : env.HOME) || env.HOME || os.homedir();
  const dirs = [...String(env[pathKey] || "").split(win ? ";" : ":"),
    p.join(home, ".local", "bin"), ...(name === "claude" ? [p.join(home, ".claude", "local")] : []),
    ...(win && env.APPDATA ? [p.join(env.APPDATA, "npm")] : []),
    ...(platform === "darwin" ? ["/opt/homebrew/bin", "/usr/local/bin"] : [])]
    .map((dir) => dir.trim().replace(/^"(.*)"$/, "$1")).filter(Boolean);
  const binary = `${name}${win ? ".exe" : ""}`;
  for (const dir of dirs) {
    const candidate = p.join(dir, binary);
    if (exists(candidate)) return candidate;
  }
  if (!win) return null;
  const packageName = name === "claude" ? "@anthropic-ai/claude-code" : "@openai/codex";
  const platformPackage = name === "claude" ? `@anthropic-ai/claude-code-win32-${arch}` : `@openai/codex-win32-${arch}`;
  const triple = `${arch === "arm64" ? "aarch64" : "x86_64"}-pc-windows-msvc`;
  for (const dir of dirs) {
    const root = p.join(dir, "node_modules", packageName);
    const candidates = [p.join(root, "bin", binary)];
    try {
      const pkg = JSON.parse(fs.readFileSync(p.join(root, "package.json"), "utf8"));
      const bin = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.[name];
      if (bin && /\.exe$/i.test(bin)) candidates.unshift(p.resolve(root, bin));
    } catch { /* 패키지가 없거나 예전 설치 방식 */ }
    let platformRoot = p.join(root, "node_modules", platformPackage);
    try { platformRoot = p.dirname(createRequire(p.join(root, "package.json")).resolve(`${platformPackage}/package.json`)); } catch { /* 기본 자리 */ }
    for (const vendor of [p.join(platformRoot, "vendor"), p.join(root, "vendor")]) {
      candidates.push(p.join(vendor, triple, "bin", binary), p.join(vendor, triple, name, binary));
    }
    candidates.push(p.join(platformRoot, binary), p.join(platformRoot, "bin", binary));
    for (const candidate of candidates) if (exists(candidate)) return candidate;
  }
  return null;
};

const isDirectory = (dir) => {
  try { return fs.statSync(dir).isDirectory(); } catch { return false; }
};
const startFolder = ({ activeFile, folders = [], home = os.homedir(), isDir = isDirectory } = {}) => {
  for (const dir of [activeFile ? path.dirname(activeFile) : null, ...folders]) if (dir && isDir(dir)) return dir;
  return home;
};

const psText = (value) => `'${String(value).replace(/'/g, "''")}'`;
const shArg = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`;
const appleText = (value) => String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
// ProcessStartInfo.Arguments는 셸을 거치지 않는다. Windows의 argv 규칙만 적용한다.
const windowsArg = (value) => `"${String(value).replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`;

const launchCommand = ({ executable, args = [], cwd, title, platform = process.platform }) => {
  if ([executable, cwd, title, ...args].some((value) => String(value).includes("\0"))) throw new Error("터미널 인자에 잘못된 문자가 있어요.");
  if (platform === "win32") {
    // PowerShell을 직접 detached로 띄우면 입력 핸들이 끊긴다. start가 새 콘솔을 만들고,
    // 경로·부탁은 base64 안에서만 전달해 cmd가 %, !, &, 따옴표를 해석하지 못하게 한다.
    const script = ["$ErrorActionPreference = 'Stop'", "$ProgressPreference = 'SilentlyContinue'", `$Host.UI.RawUI.WindowTitle = ${psText(title)}`,
      `$start = New-Object System.Diagnostics.ProcessStartInfo`, `$start.FileName = ${psText(executable)}`,
      `$start.Arguments = ${psText(args.map(windowsArg).join(" "))}`, `$start.WorkingDirectory = ${psText(cwd)}`,
      "$start.UseShellExecute = $false", "$process = [System.Diagnostics.Process]::Start($start)", "$process.WaitForExit()"].join("\n");
    const encodedCommand = Buffer.from(script, "utf16le").toString("base64");
    return { file: "cmd.exe", args: [`/d /v:off /s /c "start "" powershell.exe -NoLogo -NoProfile -NoExit -EncodedCommand ${encodedCommand}"`], encodedCommand,
      options: { cwd, detached: true, stdio: ["ignore", "ignore", "pipe"], windowsVerbatimArguments: true, windowsHide: true }, waitForExit: true };
  }
  if (platform === "darwin") {
    const shell = `cd ${shArg(cwd)} && ${[executable, ...args].map(shArg).join(" ")}`;
    return { file: "osascript", args: ["-e", 'tell application "Terminal"', "-e", "activate", "-e", `do script "${appleText(shell)}"`, "-e", "end tell"],
      options: { cwd, stdio: ["ignore", "ignore", "pipe"] }, waitForExit: true };
  }
  return null;
};

const openTerminal = ({ executable, args, cwd, title, platform = process.platform, spawn: spawnProcess = spawn }) =>
  new Promise((resolve, reject) => {
    const command = launchCommand({ executable, args, cwd, title, platform });
    if (!command) return reject(new Error("이 운영체제에서는 터미널을 열 수 없어요. 터미널에서 직접 실행해 주세요."));
    const child = spawnProcess(command.file, command.args, command.options);
    child.once("error", reject);
    if (command.waitForExit) {
      let stderr = "";
      child.stderr?.on("data", (chunk) => { stderr = (stderr + chunk).slice(-4096); });
      child.once("close", (code) => code === 0 ? resolve() : reject(new Error(`터미널을 열지 못했어요 (${code}). ${stderr.trim()}`)));
    } else {
      child.once("spawn", () => { child.unref(); resolve(); });
    }
  });

module.exports = { findCli, launchCommand, openTerminal, startFolder, windowsArg };
