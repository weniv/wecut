// 대화창(내보내기·무음 자르기·단축키 등)이 떠 있는 동안 뒤쪽 편집 글쇠·메뉴 명령을 막는 계산.
// DOM을 직접 부르지 않고 root(document 또는 비슷한 것)를 받아서 시험에서 흉내 낼 수 있다.

/** 열린 대화창(aria-modal)이 있는가 */
export const isModalOpen = (root) => !!root?.querySelector?.('[aria-modal="true"]');

// 창 뒤의 영상을 바꾸거나 재생 위치를 옮기는 명령. 저장·내보내기·도움말 같은 것은 막지 않는다.
const BLOCKED = /^(edit:|clip:|mark:|player:|subtitles:(?!exportSrt)|panel:|frame:|overlay:)/;

/** 대화창이 떠 있을 때 이 메뉴·글쇠 명령을 무시해야 하는가 */
export const blockedByModal = (command, root) => BLOCKED.test(command || "") && isModalOpen(root);
