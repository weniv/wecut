// AI 통로(앱 쪽): MCP 서버(desktop/mcp)가 켜져 있는 앱에 부탁을 보내는 곳.
//
// 앱이 켜지면 이름 있는 통로(Windows: \\.\pipe\…, Mac·리눅스: 사용자 데이터 폴더의 소켓)를 열고, 통로 이름과 매번 새로 만든
// 열쇠(token)를 사용자 데이터 폴더의 ai-session.json에 적는다. MCP 서버는 그 파일을 읽어 연결한다.
// 한 줄에 JSON 하나: { id, token, method, params } → { id, result } 또는 { id, error: { message, code } }
const crypto = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

/**
 * 통로 이름. 사용자마다 다르게 (같은 컴퓨터의 다른 사용자와 섞이지 않게).
 * Windows 파이프는 누구나 같은 이름으로 먼저 만들 수 있으므로, 켤 때마다 바뀌는 무작위 값을 붙여 미리 짐작할 수 없게 한다
 * (남이 먼저 만든 파이프로 MCP 서버가 열쇠·경로를 보내고 가짜 답을 믿지 않게). MCP 서버는 ai-session.json에서 이름을 읽는다.
 */
const pipePath = (userDataDir, nonce = crypto.randomBytes(8).toString("hex")) => {
  if (process.platform === "win32") {
    const hash = crypto.createHash("sha1").update(`${os.userInfo().username}|${userDataDir}`).digest("hex").slice(0, 12);
    return `\\\\.\\pipe\\wecut-${hash}-${nonce}`;
  }
  return path.join(userDataDir, "ai.sock");
};

/**
 * @param {{ userDataDir: string, version: string, handlers: Record<string, (params) => Promise<any>>, onActivity?: (method, params) => void }} options
 */
const startBridge = ({ userDataDir, version, handlers, onActivity }) => {
  const token = crypto.randomBytes(24).toString("hex");
  const pipe = pipePath(userDataDir);
  if (process.platform !== "win32") fs.rmSync(pipe, { force: true });
  const sessionFile = path.join(userDataDir, "ai-session.json");
  let projects = [];
  // 통로를 실제로 연 뒤에만 이름·열쇠를 적는다 (못 열었는데 적으면 MCP 서버가 남의 통로로 열쇠를 보낼 수 있다)
  let listening = false;

  const writeSession = () => {
    if (!listening) return;
    try {
      fs.mkdirSync(userDataDir, { recursive: true });
      const temp = `${sessionFile}.${process.pid}.tmp`;
      fs.writeFileSync(temp, JSON.stringify({ pid: process.pid, version, pipe, token, projects }, null, 2), { mode: 0o600 });
      fs.renameSync(temp, sessionFile);
    } catch {
      // 적지 못해도 앱은 쓸 수 있다 (AI 연결만 앱을 찾지 못한다)
    }
  };

  const server = net.createServer((socket) => {
    socket.setEncoding("utf8");
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk;
      if (buffer.length > 64 * 1024 * 1024) {
        socket.destroy();
        return;
      }
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
        handleLine(socket, line);
      }
    });
    socket.on("error", () => {});
  });

  const reply = (socket, message) => {
    if (!socket.destroyed) socket.write(`${JSON.stringify(message)}\n`);
  };

  const handleLine = async (socket, line) => {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    const { id, method, params } = message || {};
    if (message?.token !== token) {
      reply(socket, { id, error: { message: "열쇠가 맞지 않아요.", code: "AUTH" } });
      return;
    }
    const handler = Object.hasOwn(handlers, method) ? handlers[method] : null;
    if (!handler) {
      reply(socket, { id, error: { message: `알 수 없는 부탁: ${method}`, code: "METHOD" } });
      return;
    }
    try {
      if (method !== "ping" && method !== "list") onActivity?.(method, params || {});
      const result = await handler(params || {});
      reply(socket, { id, result });
    } catch (error) {
      reply(socket, { id, error: { message: error.message || String(error), code: error.code || "APP" } });
    }
  };

  server.on("error", (error) => {
    console.error("[wecut] AI 통로를 열지 못했어요.", error.message);
  });
  server.listen(pipe, () => {
    if (process.platform !== "win32") fs.chmodSync(pipe, 0o600);
    listening = true;
    writeSession();
  });

  return {
    /** 열린 프로젝트 목록이 바뀌면 적어 둔다 */
    setProjects(list) {
      projects = list;
      writeSession();
    },
    stop() {
      server.close();
      try {
        const current = JSON.parse(fs.readFileSync(sessionFile, "utf8"));
        if (current.pid === process.pid) fs.rmSync(sessionFile, { force: true });
      } catch {
        // 이미 없다
      }
      if (process.platform !== "win32") fs.rmSync(pipe, { force: true });
    },
  };
};

module.exports = { startBridge, pipePath };
