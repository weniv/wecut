// 미리 보기 배속 목록 (재생 단추 옆에서 고르기, Shift+< >). 내보내는 영상에는 쓰지 않는다.
export const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];

/** 배속 목록에서 한 단계 느리게(-1)·빠르게(1). 끝에서는 그대로 */
export const stepRate = (rate, direction) => {
  if (direction > 0) return RATES.find((item) => item > rate + 0.001) ?? RATES[RATES.length - 1];
  return RATES.findLast((item) => item < rate - 0.001) ?? RATES[0];
};
