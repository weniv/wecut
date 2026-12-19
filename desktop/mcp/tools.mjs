// MCP 도구의 실제 일. server.cjs가 처음 도구를 부를 때 이 파일을 읽는다.
//
// 편집은 모두 켜져 있는 wecut 앱의 편집 화면이 한다: 프로젝트를 탭으로 열고(꺼져 있으면 앱을 켠다),
// 화면이 같은 명령(desktop/video/commands.js)을 실행해 바뀐 곳을 바로 보여 준다. 여기서는 경로 확인과 앱에 부탁만 한다.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { BridgeError, createBridge } from "./bridge.mjs";
import { characterListLines } from "../video/characters.js";
import { checkSlides, deckHtml, MAX_SLIDE_HTML } from "../video/slides.js";

/** 묻지 않고 쓰는 읽기 도구(server.cjs의 readOnlyHint) 가운데 편집 화면에 부탁하는 것들: 열린 탭만 대상으로 한다 */
export const READ_ONLY_RUN = new Set(["read_project", "read_transcript", "find_silences", "find_stills", "screen_overview", "find_scenes", "audio_levels", "get_frames", "list_subtitles", "export_status"]);

export class ToolError extends Error {}
export { BridgeError };

const require = createRequire(import.meta.url);
const VIDEO = /\.(mp4|mov|m4v|mkv|webm|avi|wmv|mts|m2ts|3gp|flv)$/i;
const PROJECT = /\.wnv$/i;
const caseless = process.platform !== "darwin" && process.platform !== "linux";
const samePath = (a, b) => !!a && !!b && (caseless ? a.toLowerCase() === b.toLowerCase() : a === b);
const isInside = (folder, file) => {
  const relative = path.relative(folder, file);
  return relative === "" || (!!relative && !relative.startsWith("..") && !path.isAbsolute(relative));
};

const readSettings = (userDataDir) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(userDataDir, "settings.json"), "utf8"));
  } catch {
    return {};
  }
};

/** 이미 있으면 ' (2)', ' (3)'… 을 붙인다 */
const freeName = (file) => {
  if (!fs.existsSync(file)) return file;
  const { dir, name, ext } = path.parse(file);
  for (let n = 2; n < 1000; n += 1) {
    const candidate = path.join(dir, `${name} (${n})${ext}`);
    if (!fs.existsSync(candidate)) return candidate;
  }
  throw new ToolError("저장할 새 파일 이름을 정하지 못했어요.");
};

/** 파일 이름에 쓸 수 없는 글자를 뺀다 */
const safeName = (text) => String(text).replace(/[\\/:*?"<>|\x00-\x1f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60) || "장표";

/**
 * @param {{ userDataDir: string, launch?: () => void }} options
 */
export const createTools = ({ userDataDir, launch }) => {
  const bridge = createBridge({ userDataDir, launch });
  const folders = () => (readSettings(userDataDir).aiFolders || []).filter((folder) => typeof folder === "string" && folder);
  const inFolders = (file) => folders().some((folder) => isInside(path.resolve(folder), file));

  /** 앱이 켜져 있으면 열린 프로젝트 목록 (꺼져 있으면 null) */
  const openProjects = async () => {
    const session = await bridge.current();
    if (!session) return null;
    try {
      return await bridge.call("list", {}, { start: false });
    } catch {
      return null;
    }
  };

  /** 폴더 밖 파일: 어떻게 하면 되는지까지 알린다 */
  const outside = (filePath) =>
    new ToolError(
      `AI가 볼 수 있는 폴더 밖의 파일이에요: ${filePath}\n` +
        `request_folder_access({ path: "${filePath.replace(/\\/g, "\\\\")}" })로 사용자에게 허락을 받으면(앱에 확인 창이 떠요) 바로 다룰 수 있어요. ` +
        "또는 사용자가 wecut 메뉴 AI → 'AI가 볼 영상 폴더…'에서 더하거나, 앱에서 이 파일을 직접 열면 돼요."
    );

  const resolvePath = (input, label = "path") => {
    if (typeof input !== "string" || !input.trim()) throw new ToolError(`${label}에 파일 경로를 주세요.`);
    const raw = input.trim().replace(/^["']|["']$/g, "");
    const base = folders()[0];
    const filePath = path.isAbsolute(raw) ? path.normalize(raw) : base ? path.resolve(base, raw) : null;
    if (!filePath) throw new ToolError("상대 경로를 쓰려면 AI가 볼 영상 폴더가 있어야 해요. 절대 경로를 주세요.");
    return filePath;
  };

  const describeOpen = (list) =>
    list.length
      ? list
          .map(
            (item) =>
              `- ${item.active ? "[지금 보는 탭] " : ""}${item.title} (tab:${item.tab})${item.path ? ` 프로젝트 ${item.path}` : " (프로젝트 저장 안 함)"}${item.dirty ? " · 저장하지 않은 편집 있음" : ""}\n  원본: ${(item.media || []).join(", ") || "-"}`
          )
          .join("\n")
      : "(열린 프로젝트 없음)";

  /**
   * 어느 탭에서 할지. 비우면 지금 보는 탭. 열리지 않은 영상·프로젝트는 앱에서 연다.
   * @returns {Promise<{ tab: number, item?: object }>}
   */
  const target = async (input, { open: mayOpen = true } = {}) => {
    if (input === undefined || input === null || String(input).trim() === "") {
      const list = (await openProjects()) || [];
      const active = list.find((item) => item.active) || (list.length === 1 ? list[0] : null);
      if (!active) {
        throw new ToolError(
          list.length ? `어느 프로젝트인지 project에 주세요:\n${describeOpen(list)}` : "wecut에 열린 프로젝트가 없어요. open_video로 영상을 열어 주세요 (list_media로 영상 목록을 볼 수 있어요)."
        );
      }
      return { tab: active.tab, item: active };
    }
    const raw = String(input).trim();
    const list = (await openProjects()) || [];
    if (/^tab:\d+$/i.test(raw)) {
      const tab = Number(raw.slice(4));
      const item = list.find((entry) => entry.tab === tab);
      if (!item) throw new ToolError(`wecut에 ${raw} 탭이 없어요. get_open_projects로 확인해 주세요.`);
      return { tab, item };
    }
    const filePath = resolvePath(raw, "project");
    const open = list.find((item) => samePath(item.path, filePath) || (item.media || []).some((media) => samePath(media, filePath)));
    if (open) return { tab: open.tab, item: open };
    // 묻지 않고 쓰게 한 읽기 도구는 열려 있지 않은 파일을 대신 열지 않는다 (탭이 생기고 꺼진 앱이 켜진다)
    if (!mayOpen) throw new ToolError(`wecut에 열려 있지 않은 영상이에요. open_video로 먼저 열어 주세요: ${filePath}`);
    if (!VIDEO.test(filePath) && !PROJECT.test(filePath)) throw new ToolError("영상 파일(.mp4 .mov …)이나 wecut 프로젝트(.wnv)만 다룰 수 있어요.");
    if (!inFolders(filePath)) throw outside(filePath);
    if (!fs.existsSync(filePath)) throw new ToolError(`파일이 없어요: ${filePath}`);
    const opened = await bridge.call("open", { path: filePath });
    const after = (await openProjects()) || [];
    return { tab: opened.tab, item: after.find((item) => item.tab === opened.tab) };
  };

  /** wait_seconds만큼 기다리는 부탁은 통로도 그보다 조금 더 기다린다 (기본 통로는 2분이면 끊는다) */
  const waitOptions = (args) => (Number(args?.wait_seconds) > 0 ? { timeout: (Math.min(600, Number(args.wait_seconds)) + 40) * 1000 } : undefined);

  /** 편집 화면에 명령 하나 */
  const run = async (command, args = {}) => {
    const { project, ...rest } = args;
    const { tab } = await target(project, { open: !READ_ONLY_RUN.has(command) });
    return bridge.call("run", { tab, command, args: rest }, waitOptions(rest));
  };

  const scan = (folder) => {
    const found = [];
    const visit = (dir, depth) => {
      if (depth > 4 || found.length >= 500) return;
      let entries = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) visit(full, depth + 1);
        else if ((VIDEO.test(entry.name) || PROJECT.test(entry.name)) && !/\.part\.mp4$/i.test(entry.name)) found.push(full);
      }
    };
    visit(folder, 0);
    return found;
  };

  const tools = {
    list_media: async ({ folder } = {}) => {
      let roots = folders();
      if (folder) {
        const resolved = path.resolve(folder);
        if (!roots.some((root) => isInside(path.resolve(root), resolved))) throw new ToolError(`AI가 볼 수 있는 폴더 안이어야 해요: ${resolved}\nrequest_folder_access로 사용자에게 허락을 받을 수 있어요.`);
        roots = [resolved];
      }
      const lines = [];
      if (!roots.length) lines.push("AI가 볼 영상 폴더가 아직 없어요. request_folder_access로 사용자에게 허락을 받거나, 사용자가 wecut 메뉴 AI → 'AI가 볼 영상 폴더…'에서 고를 수 있어요.");
      for (const root of roots) {
        const files = scan(root);
        lines.push(`폴더 ${root} (${files.length}개)`);
        for (const file of files) {
          let size = "";
          try {
            size = ` ${(fs.statSync(file).size / 1024 / 1024).toFixed(1)}MB`;
          } catch {
            // 크기를 모른다
          }
          lines.push(`- ${path.relative(root, file)}${PROJECT.test(file) ? " (프로젝트)" : size}`);
        }
      }
      const open = await openProjects();
      lines.push("", "wecut에 열린 프로젝트:", open ? describeOpen(open) : "(앱이 꺼져 있음)");
      return lines.join("\n");
    },

    request_folder_access: async ({ path: input, reason } = {}) => {
      if (typeof input !== "string" || !input.trim()) throw new ToolError("path에 볼 폴더(또는 그 안의 파일) 경로를 주세요.");
      const raw = input.trim().replace(/^["']|["']$/g, "");
      if (!path.isAbsolute(raw)) throw new ToolError("절대 경로를 주세요.");
      const target = path.normalize(raw);
      if (inFolders(target)) return `이미 볼 수 있는 폴더예요: ${target}`;
      let answer;
      try {
        answer = await bridge.call("request_folder_access", { path: target, reason: reason ? String(reason) : "" });
      } catch (error) {
        throw new ToolError(`사용자에게 묻지 못했어요: ${error.message}\n사용자가 wecut 메뉴 AI → 'AI가 볼 영상 폴더…'에서 직접 더할 수 있어요.`);
      }
      if (answer.status === "already") return `이미 볼 수 있는 폴더예요: ${answer.folder}`;
      if (answer.status === "added") return `사용자가 허락했어요. 이제 이 폴더의 영상을 다룰 수 있어요: ${answer.folder}`;
      return `사용자가 거절했어요: ${answer.folder}. 이 폴더는 다루지 말고, 필요하면 사용자에게 까닭을 말해 주세요.`;
    },

    get_open_projects: async () => {
      const open = await openProjects();
      if (open === null) return "wecut이 꺼져 있어요. open_video로 영상을 열면 앱이 켜져요.";
      return describeOpen(open);
    },

    open_video: async ({ path: input } = {}) => {
      const filePath = resolvePath(input);
      if (!VIDEO.test(filePath) && !PROJECT.test(filePath)) throw new ToolError("영상 파일이나 .wnv 프로젝트만 열 수 있어요.");
      const list = (await openProjects()) || [];
      const open = list.find((item) => samePath(item.path, filePath) || (item.media || []).some((media) => samePath(media, filePath)));
      if (open) {
        await bridge.call("focus", { tab: open.tab });
        return `이미 열려 있는 '${open.title}' 탭을 앞으로 가져왔어요 (tab:${open.tab}).`;
      }
      if (!inFolders(filePath)) throw outside(filePath);
      if (!fs.existsSync(filePath)) throw new ToolError(`파일이 없어요: ${filePath}`);
      const opened = await bridge.call("open", { path: filePath, reveal: true });
      const summary = await bridge.call("run", { tab: opened.tab, command: "read_project", args: {} });
      return `wecut에서 '${opened.title}'을(를) 열었어요 (tab:${opened.tab}).\n${summary.text}`;
    },

    list_characters: async ({ query } = {}) => {
      const { listCharacters } = require("../main/characters.cjs");
      const items = await listCharacters(path.join(userDataDir, "characters"));
      return [
        ...characterListLines(items, query),
        "",
        "자리(position): top-left, top, top-right, left, center, right, bottom-left, bottom, bottom-right",
        "움직임(animation): none(그대로), fade(서서히), slide(아래에서 올라오기), bounce(통통 튀기)",
        `내 그림(PNG, 투명 배경)은 캐릭터 폴더에 넣으면 이름으로 쓸 수 있어요: ${path.join(userDataDir, "characters")}`,
      ].join("\n");
    },

    add_video: async ({ project, path: input, paths, at } = {}) => {
      const inputs = Array.isArray(paths) && paths.length ? paths : input ? [input] : [];
      if (!inputs.length) throw new ToolError("붙일 영상을 path나 paths로 주세요.");
      const files = inputs.map((item) => {
        const filePath = resolvePath(item);
        if (!VIDEO.test(filePath)) throw new ToolError(`영상 파일만 이어 붙일 수 있어요: ${filePath}`);
        if (!inFolders(filePath)) throw outside(filePath);
        if (!fs.existsSync(filePath)) throw new ToolError(`파일이 없어요: ${filePath}`);
        return filePath;
      });
      // 맨 앞에 붙일 때는 거꾸로 붙여야 주어진 차례가 된다
      const order = at === "start" ? [...files].reverse() : files;
      const texts = [];
      for (const filePath of order) texts.push((await run("add_video", { project, path: filePath, at })).text);
      return { text: texts.join("\n") };
    },

    add_slides: async ({ project, title, slides, css = "", layout, position, x, y, size, animation } = {}) => {
      let list;
      try {
        list = checkSlides(slides);
      } catch (error) {
        throw new ToolError(error.message);
      }
      if (String(css).length > MAX_SLIDE_HTML) throw new ToolError("css가 너무 길어요.");
      const { tab, item } = await target(project);
      const deckTitle = String(title || item?.title || "장표").trim().slice(0, 80) || "장표";
      // 앱이 그린다 (인터넷을 막은 창) → 같은 탭의 편집 화면이 시각에 맞춰 얹는다
      const rendered = await bridge.call("render_slides", { tab, title: deckTitle, slides: list.map((slide) => ({ html: slide.html })), css: String(css) });
      const placed = await bridge.call("run", {
        tab,
        command: "add_slides",
        args: {
          slides: rendered.slides.map((slide, index) => ({ character: slide.id, start: list[index].start, ...(list[index].end !== undefined ? { end: list[index].end } : {}) })),
          layout,
          position,
          x,
          y,
          size,
          animation,
        },
      });
      // 브라우저로 여는 발표 파일: 원본 영상(또는 프로젝트) 옆에 새 이름으로
      let note = "";
      const base = item?.path || item?.media?.[0];
      if (base) {
        try {
          const file = freeName(path.join(path.dirname(base), `${safeName(deckTitle)} 장표.html`));
          fs.writeFileSync(file, deckHtml({ title: deckTitle, slides: list, css: String(css) }));
          note = `\n발표 파일(브라우저로 열기, ←·→로 넘기기): ${file}`;
        } catch (error) {
          note = `\n발표 파일은 저장하지 못했어요: ${error.message}`;
        }
      }
      return { text: `${placed.text}${note}` };
    },

    save_project: async ({ project, path: input } = {}) => {
      const { tab, item } = await target(project);
      let as = null;
      if (input) {
        as = resolvePath(input);
        if (!PROJECT.test(as)) as += ".wnv";
        if (!inFolders(as) && !samePath(as, item?.path)) throw new ToolError("AI가 볼 수 있는 폴더 안에만 저장할 수 있어요. request_folder_access로 그 폴더를 허락받을 수 있어요.");
        if (fs.existsSync(as) && !samePath(as, item?.path)) throw new ToolError(`이미 있는 파일이에요 (덮어쓰지 않아요): ${as}`);
      } else if (!item?.path) {
        const media = item?.media?.[0];
        if (!media) throw new ToolError("저장할 곳을 path로 주세요.");
        as = freeName(path.join(path.dirname(media), `${path.parse(media).name}.wnv`));
      }
      return bridge.call("run", { tab, command: "save", args: { path: as } });
    },

    export_video: async ({ project, path: input, quality, wait_seconds: wait } = {}) => {
      const { tab, item } = await target(project);
      let output;
      if (input) {
        output = resolvePath(input);
        if (!/\.mp4$/i.test(output)) output += ".mp4";
        const near = [item?.path, ...(item?.media || [])].filter(Boolean).some((file) => samePath(path.dirname(file), path.dirname(output)));
        if (!inFolders(output) && !near) throw new ToolError("AI가 볼 수 있는 폴더나 원본 영상 옆에만 내보낼 수 있어요. request_folder_access로 그 폴더를 허락받을 수 있어요.");
        if (fs.existsSync(output)) throw new ToolError(`이미 있는 파일이에요 (덮어쓰지 않아요): ${output}`);
      } else {
        const base = item?.path || item?.media?.[0];
        if (!base) throw new ToolError("내보낼 곳을 path로 주세요.");
        output = freeName(path.join(path.dirname(base), `${path.parse(base).name} (편집).mp4`));
      }
      return bridge.call("run", { tab, command: "export_video", args: { path: output, quality, wait_seconds: wait } }, waitOptions({ wait_seconds: wait ?? 80 }));
    },
  };

  for (const name of [
    "read_project",
    "transcribe",
    "read_transcript",
    "find_silences",
    "find_stills",
    "screen_overview",
    "find_scenes",
    "audio_levels",
    "get_frames",
    "list_subtitles",
    "cut",
    "remove_silence",
    "remove_stills",
    "set_volume",
    "set_loudness",
    "rotate_video",
    "move_clip",
    "insert_clips",
    "make_subtitles",
    "add_subtitles",
    "edit_subtitles",
    "replace_in_subtitles",
    "split_subtitle",
    "merge_subtitles",
    "delete_subtitles",
    "set_subtitle_style",
    "add_character",
    "add_text",
    "update_overlay",
    "remove_overlays",
    "seek",
    "undo",
    "export_status",
  ]) {
    tools[name] = (args = {}) => run(name, args);
  }
  return { tools, bridge, target };
};
