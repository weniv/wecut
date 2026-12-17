// 열린 뒤 다른 프로그램이 고친 파일을 조용히 덮어쓰지 않는다.
export const fileRevision = (file) => file ? { size: file.size, lastModified: file.lastModified } : null;

export const assertFileUnchanged = async (handle, expected) => {
  if (!expected) return;
  let current;
  try {
    current = await handle.getFile();
  } catch (error) {
    if (error?.name !== "NotFoundError") throw error;
    throw new Error("열었던 파일이 없어졌어요. 다른 이름으로 저장해 주세요.");
  }
  if (current.size !== expected.size || current.lastModified !== expected.lastModified) {
    const error = new Error("다른 프로그램에서 이 파일을 고쳤어요. 다른 이름으로 저장하면 두 내용을 모두 남길 수 있어요.");
    error.name = "FileChangedError";
    throw error;
  }
};
