// 끌기 한 번 = 실행 취소 한 단계.
// 크기 막대·색 고르기는 끄는 동안 값이 계속 바뀐다. 누르기(포인터·글쇠)마다 새 "몸짓" 번호를 받고,
// 같은 번호로 들어온 편집은 실행 취소 기록에서 하나로 합친다 (Editor.jsx historyReducer의 merge).
import { useMemo, useRef } from "react";

let serial = 0;

/**
 * @returns {{ begin: () => void, key: (name: string) => string, props: object }}
 *   props를 막대·색 고르기에 펼쳐 주고, 바꿀 때 key("이름")을 merge 열쇠로 넘긴다.
 */
export const useGesture = () => {
  const ref = useRef(0);
  return useMemo(() => {
    const begin = () => {
      serial += 1;
      ref.current = serial;
    };
    return { begin, key: (name) => (ref.current ? `${name}#${ref.current}` : null), props: { onPointerDown: begin, onKeyDown: begin } };
  }, []);
};
