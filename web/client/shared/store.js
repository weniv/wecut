// 이 브라우저에 남겨 두는 것: 최근 파일(IndexedDB, 파일 접근 API로 연 파일만), 설정(localStorage).
// 데스크톱의 사용자 데이터 폴더(settings.json) 대신이다. 서버에는 올리지 않는다. 브라우저·컴퓨터가 바뀌면 따로다.

const DB_NAME = "wecut";
const DB_VERSION = 1;
const MAX_RECENT = 10;

let opening = null;
const openDb = () => {
  if (!opening) {
    opening = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("recent")) db.createObjectStore("recent", { keyPath: "id" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    opening.catch(() => {
      opening = null;
    });
  }
  return opening;
};

const done = (request) =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

const run = async (storeName, mode, work) => {
  const db = await openDb();
  const tx = db.transaction(storeName, mode);
  const result = await work(tx.objectStore(storeName));
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
  return result;
};

// ── 최근 파일 (다시 열 수 있는 파일 핸들) ────────────────────────────

/** [{ id, name, handle, opened }] 최근 것부터 */
export const recentFiles = async () => {
  try {
    const list = await run("recent", "readonly", (store) => done(store.getAll()));
    return list.sort((x, y) => y.opened - x.opened);
  } catch {
    return [];
  }
};

export const getRecent = (id) => run("recent", "readonly", (store) => done(store.get(id)));

export const rememberRecent = async (handle) => {
  if (!handle) return;
  const list = await recentFiles();
  const same = [];
  for (const entry of list) {
    if (await entry.handle.isSameEntry(handle).catch(() => false)) same.push(entry);
  }
  const id = same[0]?.id || `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const rest = list.filter((entry) => !same.includes(entry));
  await run("recent", "readwrite", (store) => {
    for (const entry of same.slice(1)) store.delete(entry.id);
    store.put({ id, name: handle.name, handle, opened: Date.now() });
    for (const removed of rest.slice(MAX_RECENT - 1)) store.delete(removed.id);
  });
};

export const removeRecent = (id) => run("recent", "readwrite", (store) => store.delete(id)).catch(() => {});
export const clearRecent = () => run("recent", "readwrite", (store) => store.clear()).catch(() => {});

// ── 설정 (localStorage. 데스크톱 settings.json의 sttModel·exportQuality) ──

const SETTING_PREFIX = "wecut-web:";
const SETTING_DEFAULTS = { sttModel: "large-v3-turbo", exportQuality: "normal" };

export const getSetting = (key) => {
  try {
    const raw = localStorage.getItem(SETTING_PREFIX + key);
    return raw == null ? SETTING_DEFAULTS[key] : JSON.parse(raw);
  } catch {
    return SETTING_DEFAULTS[key];
  }
};

export const setSetting = (key, value) => {
  try {
    localStorage.setItem(SETTING_PREFIX + key, JSON.stringify(value));
  } catch {
    // 저장 못 해도 이번 창에서는 그대로 쓴다
  }
};
