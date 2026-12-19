// 파일 저장이 실패했을 때 사용자에게 보여 줄 말 (영어 원문 대신 원인별 쉬운 우리말)
const saveErrorMessage = (error) => {
  if (error?.asidePath) {
    // 원본을 되돌리지 못한 경우: 원본이 숨은 파일로 남아 있으니 경로를 꼭 알린다
    const kept = error.tempPath ? ` 새로 저장하던 내용은 ${error.tempPath} 파일에 남아 있어요.` : "";
    return `저장하다가 문제가 생겨 원래 파일이 ${error.asidePath} 이름으로 옮겨져 있어요. 이 파일의 이름을 원래대로 되돌려 주세요.${kept}`;
  }
  switch (error?.code) {
    case "EACCES":
      return "이 폴더에 저장할 권한이 없어요.";
    case "EPERM":
    case "EBUSY":
    case "EROFS":
      return "파일이 다른 곳에서 열려 있거나 읽기 전용이에요. 다른 이름으로 저장해 보세요.";
    case "ENOSPC":
      return "저장 공간이 부족해요. 공간을 비우고 다시 저장해 주세요.";
    case "ENOENT":
      return "저장할 폴더를 찾지 못했어요. 다른 폴더에 저장해 보세요.";
    case "ENAMETOOLONG":
      return "파일 이름이 너무 길어요. 더 짧은 이름으로 저장해 주세요.";
    default:
      // 영어 원문은 사용자에게 보이지 않고 기록에만 남긴다
      if (error?.message) console.error("[저장 오류]", error.code || "", error.message);
      return "저장하지 못했어요. 잠시 뒤 다시 저장하거나 다른 이름으로 저장해 보세요.";
  }
};

// 영상 내보내기에서 ffmpeg가 남긴 영어 오류를 쉬운 우리말로 (모르는 것은 원문 대신 일반 안내, 원문은 기록에)
const exportErrorMessage = (detail) => {
  const text = String(detail || "");
  const known = [
    [/no space left|disk full/i, "저장 공간이 부족해요. 공간을 비우고 다시 내보내 주세요."],
    [/permission denied|access is denied|operation not permitted/i, "그 폴더에 저장할 권한이 없거나 같은 이름의 파일이 열려 있어요. 다른 폴더나 이름으로 내보내 주세요."],
    [/no such file|does not exist|cannot find the (?:path|file)/i, "필요한 파일이나 폴더(원본 영상, 저장할 폴더, 글꼴 등)를 찾지 못했을 수 있어요. 위치를 확인해 주세요."],
    [/invalid data found|moov atom not found|could not find codec|unsupported codec|error while decoding/i, "영상을 읽거나 만드는 데 문제가 있었어요. 파일이 깨졌거나 지원하지 않는 형식일 수 있어요."],
    [/out of memory|cannot allocate memory/i, "메모리가 부족해요. 다른 프로그램을 닫고 다시 내보내 주세요."],
  ].find(([pattern]) => pattern.test(text));
  if (known) return `내보내지 못했어요. ${known[1]}`;
  if (text.trim()) console.error("[내보내기 오류]", text.trim());
  return "내보내지 못했어요. 잠시 뒤 다시 해 보고, 계속 안 되면 다른 폴더나 낮은 화질로 내보내 주세요.";
};

module.exports = { saveErrorMessage, exportErrorMessage };
