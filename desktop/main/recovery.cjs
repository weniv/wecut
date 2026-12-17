// 복구 파일: 저장하지 않은 편집을 사용자 데이터 폴더의 recovery/에 틈틈이 적어 둔다.
//
// 앱이 멈추거나 실수로 꺼져도(AI가 한 시간 동안 편집한 뒤처럼) 다음에 켜면 되살릴 수 있다. 저장하거나 '저장 안 함'으로 닫으면 지운다.
// 탭마다 <id>.wnv(프로젝트 글 그대로)와 <id>.json(원래 프로젝트 경로·제목·적은 시각)을 둔다. 원본 영상은 적지 않는다.
// 같은 id의 쓰기·지우기는 부른 차례대로 한다(저장 직후 늦게 끝난 쓰기가 지운 파일을 되살리지 않게).
const fs = require("node:fs");
const path = require("node:path");

/** 이보다 오래된 복구 파일은 지운다 (원본 영상이 이미 없을 수 있다) */
const KEEP_DAYS = 14;

const safeId = (id) => String(id).replace(/[^\w.-]/g, "_").slice(0, 80);

/**
 * @param {string} dir 복구 폴더 (사용자 데이터 폴더/recovery)
 */
const createRecovery = (dir) => {
  const files = (id) => ({ text: path.join(dir, `${safeId(id)}.wnv`), meta: path.join(dir, `${safeId(id)}.json`) });
  const queues = new Map();
  /** id마다 차례로 */
  const enqueue = (id, job) => {
    const key = safeId(id);
    const next = (queues.get(key) || Promise.resolve()).then(job, job);
    queues.set(key, next.catch(() => {}));
    return next;
  };

  /** 적기 (같은 id는 덮어쓴다). 반쯤 쓴 파일이 남지 않게 임시 파일에 쓴 뒤 바꾼다 */
  const write = (id, { text, filePath = null, title = "", mediaPaths = [] }) =>
    enqueue(id, async () => {
      await fs.promises.mkdir(dir, { recursive: true });
      const target = files(id);
      for (const [file, body] of [
        [target.text, String(text)],
        [target.meta, JSON.stringify({ filePath, title, mediaPaths, savedAt: new Date().toISOString() })],
      ]) {
        const temp = `${file}.${process.pid}.tmp`;
        await fs.promises.writeFile(temp, body, "utf8");
        await fs.promises.rename(temp, file);
      }
    });

  const clear = (id) =>
    enqueue(id, async () => {
      const target = files(id);
      await Promise.all([target.text, target.meta].map((file) => fs.promises.rm(file, { force: true })));
    });

  /** 바로 지운다 (앱을 끝낼 때: 비동기 지우기가 끝나기 전에 꺼질 수 있다). 앞서 줄 선 쓰기가 다시 만들면 그 뒤에 한 번 더 지운다 */
  const clearSync = (id) => {
    const target = files(id);
    for (const file of [target.text, target.meta]) fs.rmSync(file, { force: true });
    clear(id).catch(() => {});
  };

  /**
   * 남은 복구 파일들 (새것부터). skip: 지금 열린 탭의 id
   * @returns {{ id: string, filePath: string|null, title: string, savedAt: string, mediaPaths: string[] }[]}
   */
  const list = ({ skip = [], now = Date.now() } = {}) => {
    let names = [];
    try {
      names = fs.readdirSync(dir).filter((name) => name.endsWith(".json"));
    } catch {
      return [];
    }
    const skipped = new Set(skip.filter(Boolean).map(safeId));
    const out = [];
    for (const name of names) {
      const id = name.slice(0, -5);
      if (skipped.has(id)) continue;
      const target = files(id);
      try {
        const meta = JSON.parse(fs.readFileSync(target.meta, "utf8"));
        if (!fs.existsSync(target.text)) throw new Error("글 없음");
        if (now - Date.parse(meta.savedAt) > KEEP_DAYS * 86400000) {
          clear(id).catch(() => {});
          continue;
        }
        out.push({ id, filePath: meta.filePath || null, title: String(meta.title || ""), savedAt: meta.savedAt, mediaPaths: Array.isArray(meta.mediaPaths) ? meta.mediaPaths : [] });
      } catch {
        clear(id).catch(() => {});
      }
    }
    return out.sort((a, b) => String(b.savedAt).localeCompare(String(a.savedAt)));
  };

  const read = (id) => fs.promises.readFile(files(id).text, "utf8");

  return { write, clear, clearSync, list, read, dir };
};

module.exports = { createRecovery, KEEP_DAYS };
