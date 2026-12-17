// 캐릭터·그림 목록에서 고르고 찾는 일: 화면의 캐릭터 패널, 편집 명령(commands.js), MCP(mcp/tools.mjs)가 함께 쓴다.
// 목록 하나: { id, name, en, description, group?, friend?(위니브 프렌즈 이름), user?, slide?(AI가 그린 장표), retired?(예전 프로젝트에만 쓰는 그림) }

export const USER_GROUP = "내 그림";

/** 고르는 목록에 나오는 그림인가 (장표와 예전 그림은 빠진다) */
export const choosable = (item) => !item.slide && !item.retired;

export const groupOf = (item) => (item.user ? USER_GROUP : item.group || "그 밖");

/** 고를 수 있는 묶음 이름들 (목록 순서, 내 그림은 맨 앞) */
export const groupsOf = (characters) => {
  const groups = [...new Set(characters.filter(choosable).map(groupOf))];
  return groups.includes(USER_GROUP) ? [USER_GROUP, ...groups.filter((name) => name !== USER_GROUP)] : groups;
};

const lower = (value) => String(value || "").trim().toLowerCase();

/** 낱말이 모두 들어 있는 그림들. 이름에 들어 있는 것이 먼저다 */
export const searchCharacters = (characters, query) => {
  const words = lower(query).split(/\s+/).filter(Boolean);
  const items = characters.filter(choosable);
  if (!words.length) return items;
  const scored = [];
  for (const item of items) {
    const name = `${lower(item.name)} ${lower(item.en)}`;
    const all = `${name} ${lower(item.description)} ${lower(groupOf(item))}`;
    if (!words.every((word) => all.includes(word))) continue;
    scored.push({ item, rank: words.every((word) => name.includes(word)) ? 0 : 1 });
  }
  return scored.sort((a, b) => a.rank - b.rank).map((entry) => entry.item);
};

/**
 * 이름·id로 그림 하나 찾기. '라이캣'처럼 프렌즈 이름만 주면 그 얼굴, '라이캣 놀람'처럼 주면 이름·설명에 낱말이 다 든 것.
 * 예전 그림은 id(붙여넣기·복제)나 온전한 이름으로만 찾는다.
 */
export const findCharacter = (characters, query) => {
  const text = lower(query);
  if (!text) return null;
  const items = characters.filter(choosable);
  return (
    items.find((item) => lower(item.name) === text) ||
    characters.find((item) => lower(item.id) === text) ||
    items.find((item) => item.id.endsWith("-face") && [item.friend, item.en].some((name) => lower(name) === text)) ||
    items.find((item) => lower(item.en) === text) ||
    characters.find((item) => !choosable(item) && lower(item.name) === text) ||
    searchCharacters(characters, text)[0] ||
    null
  );
};

/** 찾지 못했을 때 알려 줄 글: 프렌즈 이름이 들어 있으면 그 프렌즈의 그림을, 아니면 무엇이 있는지 */
export const missingCharacterText = (characters, query) => {
  const items = characters.filter(choosable);
  const words = lower(query).split(/\s+/);
  const friend = items.find((item) => item.friend && [item.friend, item.en].some((name) => words.includes(lower(name))))?.friend;
  if (friend) return `'${query}' 캐릭터가 없어요. ${friend} 그림: ${items.filter((item) => item.friend === friend).map((item) => item.name).join(", ")}`;
  const friends = [...new Set(items.map((item) => item.friend).filter(Boolean))];
  return `'${query}' 캐릭터가 없어요. 있는 캐릭터: ${friends.join(", ")}. 화살표·말풍선 같은 그림까지 모두 보려면 list_characters를 쓰세요.`;
};

/** AI에게 보여 줄 목록 (그림이 수백 장이라 묶음·프렌즈마다 한 줄). query를 주면 맞는 것만 설명과 함께 */
export const characterListLines = (characters, query) => {
  if (lower(query)) {
    const found = searchCharacters(characters, query);
    if (!found.length) return [missingCharacterText(characters, query)];
    const shown = found.slice(0, 60);
    return [`'${query}'에 맞는 그림 ${found.length}장 (character에 이름이나 id):`, ...shown.map((item) => `- ${item.name} (id: ${item.id})${item.description ? ` — ${item.description}` : ""}`), ...(found.length > shown.length ? [`… 외 ${found.length - shown.length}장. 낱말을 더 주면 좁혀져요.`] : [])];
  }
  const items = characters.filter(choosable);
  const lines = [`넣을 수 있는 캐릭터와 그림 ${items.length}장 (character에 이름을 그대로 주세요. 설명까지 보려면 query에 낱말):`];
  for (const item of items.filter((entry) => entry.user)) lines.push(`- ${item.name} (id: ${item.id}) — ${item.description}`);
  const friends = new Map();
  for (const item of items) if (item.friend) friends.set(item.friend, [...(friends.get(item.friend) || []), item.name]);
  if (friends.size) lines.push("", "[위니브 프렌즈] 이름만 주면 얼굴이에요.");
  for (const names of friends.values()) lines.push(`- ${names.join(", ")}`);
  for (const group of groupsOf(items)) {
    const names = items.filter((item) => !item.friend && !item.user && groupOf(item) === group).map((item) => item.name);
    if (names.length) lines.push("", `[${group}]`, names.join(", "));
  }
  return lines;
};
