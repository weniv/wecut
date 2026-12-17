// 남은 시간 어림 (음성 인식·내보내기 진행률).
//
// 처음 몇 초는 준비(파일 읽기·그래픽 카드 깨우기·모델 읽기)라 진행률이 거의 움직이지 않는다. 그 시간까지 넣어 재면
// "1분에 2%"처럼 보여 40분 넘게 걸릴 것처럼 보인다(실제 6분). 그래서 진행률이 처음 움직인 때부터, 최근 window초 동안의 빠르기로 잰다.

/**
 * @param {{ window?: number, minElapsed?: number, minProgress?: number }} options
 *   window: 빠르기를 재는 최근 시간(초). minElapsed·minProgress: 이만큼 지나고 나아가기 전에는 어림하지 않는다(null).
 */
export const createEta = ({ window = 60, minElapsed = 4, minProgress = 0.01 } = {}) => {
  let samples = [];
  return {
    /**
     * @param {number} ratio 0~1
     * @param {number} [now] 밀리초
     * @returns {number|null} 남은 초 (아직 모르면 null)
     */
    update(ratio, now = Date.now()) {
      if (!(ratio > 0)) return null;
      if (ratio >= 1) return 0;
      // 거꾸로 가면(다음 파일로 넘어가 0부터 등) 다시 잰다
      if (samples.length && ratio < samples.at(-1).ratio - 1e-9) samples = [];
      samples.push({ ratio, now });
      while (samples.length > 2 && now - samples[1].now > window * 1000) samples.shift();
      const first = samples[0];
      const elapsed = (now - first.now) / 1000;
      const done = ratio - first.ratio;
      if (elapsed < minElapsed || done < minProgress) return null;
      return Math.max(0, ((1 - ratio) * elapsed) / done);
    },
    reset() {
      samples = [];
    },
  };
};

/** 남은 시간 글: "약 40초", "약 6분", "약 1시간 5분" (모르면 빈 글) */
export const formatRemaining = (seconds) => {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return "";
  if (seconds < 60) return `약 ${Math.max(5, Math.round(seconds / 5) * 5)}초`;
  if (seconds < 3600) return `약 ${Math.round(seconds / 60)}분`;
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.round((seconds % 3600) / 60);
  return minutes ? `약 ${hours}시간 ${minutes}분` : `약 ${hours}시간`;
};

/**
 * 여러 영상을 차례로 인식할 때 전체 진행률 (영상 길이로 무게를 둔다)
 * @param {{ duration: number }[]} items 인식할 영상들 (차례대로)
 * @param {number} index 지금 영상 (0부터)
 * @param {number} ratio 지금 영상의 진행률 0~1
 */
export const overallRatio = (items, index, ratio) => {
  const weights = items.map((item) => Math.max(1, Number(item.duration) || 1));
  const total = weights.reduce((sum, value) => sum + value, 0);
  const before = weights.slice(0, Math.max(0, index)).reduce((sum, value) => sum + value, 0);
  return Math.min(1, Math.max(0, (before + (weights[index] || 0) * Math.min(1, Math.max(0, ratio))) / total));
};
