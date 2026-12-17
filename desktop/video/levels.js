// 소리 크기 자료(levels)로 하는 일: 무음 구간 찾기, 구간의 소리 크기, 파형.
//
// levels는 원본 소리를 10ms마다 잰 크기(dBFS, Float32Array)다. 앱 메인이 ffmpeg로 소리를 풀어 만들고(main/media.cjs)
// 화면과 AI 명령이 함께 쓴다. 아주 조용한 곳(디지털 무음)은 -100으로 둔다.

export const LEVEL_RATE = 100;
export const FLOOR_DB = -100;

const percentile = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * p)))] : FLOOR_DB);

const slice = (levels, start = 0, end = Infinity) => {
  const from = Math.max(0, Math.floor(start * LEVEL_RATE));
  const to = Math.min(levels.length, Math.ceil(Math.min(end, levels.length / LEVEL_RATE) * LEVEL_RATE));
  return levels.subarray(from, Math.max(from, to));
};

/**
 * 말소리와 바탕 소음의 가운데쯤을 무음 기준으로 잡는다.
 * 소음(아래 10%)과 말소리(위 10%) 사이의 35% 자리. -60 ~ -20 dB 안.
 */
export const autoThreshold = (levels) => {
  const values = Float32Array.from(levels).sort();
  if (!values.length) return -45;
  const noise = percentile(values, 0.1);
  const speech = percentile(values, 0.9);
  const threshold = noise + (speech - noise) * 0.35;
  return Math.round(Math.min(-20, Math.max(-60, threshold)) * 10) / 10;
};

/**
 * 무음 구간 찾기 (원본 시간).
 * 기준보다 조용한 곳이 minSilence초 이상 이어지면 무음이다. 사이에 낀 아주 짧은 소리(딸깍 등, 80ms 미만)는 무음으로 본다.
 * 돌려주는 구간은 앞뒤를 padding만큼 남긴(말 앞뒤 숨 쉴 틈) 잘라도 되는 구간이다. 파일 처음과 끝은 남기지 않는다.
 * @param {Float32Array} levels
 * @param {{ threshold?: number, minSilence?: number, padding?: number, from?: number, to?: number }} options
 * @returns {{ start: number, end: number, threshold: number }[]}
 */
export const findSilences = (levels, { threshold, minSilence = 0.6, padding = 0.15, from = 0, to = Infinity } = {}) => {
  const limit = threshold ?? autoThreshold(levels);
  const total = levels.length;
  const silent = new Uint8Array(total);
  for (let i = 0; i < total; i += 1) silent[i] = levels[i] < limit ? 1 : 0;
  // 무음 사이의 짧은 소리를 메운다
  const blip = Math.round(0.08 * LEVEL_RATE);
  for (let i = 0; i < total; ) {
    if (silent[i]) {
      i += 1;
      continue;
    }
    let j = i;
    while (j < total && !silent[j]) j += 1;
    if (j - i < blip && i > 0 && j < total) silent.fill(1, i, j);
    i = j;
  }
  const result = [];
  const duration = total / LEVEL_RATE;
  for (let i = 0; i < total; ) {
    if (!silent[i]) {
      i += 1;
      continue;
    }
    let j = i;
    while (j < total && silent[j]) j += 1;
    const runStart = i / LEVEL_RATE;
    const runEnd = j / LEVEL_RATE;
    if (runEnd - runStart >= minSilence) {
      const start = runStart <= 0 ? 0 : runStart + padding;
      const end = j >= total ? duration : runEnd - padding;
      const clippedStart = Math.max(start, from);
      const clippedEnd = Math.min(end, to);
      if (clippedEnd - clippedStart >= 0.05) result.push({ start: Math.round(clippedStart * 1000) / 1000, end: Math.round(clippedEnd * 1000) / 1000 });
    }
    i = j;
  }
  return result.map((range) => ({ ...range, threshold: limit }));
};

/** 구간에서 기준보다 큰 소리(말소리)가 차지하는 비율 */
export const voicedRatio = (levels, start, end, threshold = autoThreshold(levels)) => {
  const part = slice(levels, start, end);
  if (!part.length) return 0;
  let voiced = 0;
  for (const value of part) if (value >= threshold) voiced += 1;
  return voiced / part.length;
};

/**
 * 구간의 소리 크기: 평균(에너지 평균, dB), 큰 소리(95%), 가장 큰 소리, 말소리 평균(기준 이상만)
 */
export const loudness = (levels, start = 0, end = Infinity, threshold = autoThreshold(levels)) => {
  const part = slice(levels, start, end);
  if (!part.length) return { mean: FLOOR_DB, p95: FLOOR_DB, peak: FLOOR_DB, speech: FLOOR_DB };
  let energy = 0;
  let speechEnergy = 0;
  let speechCount = 0;
  let peak = FLOOR_DB;
  for (const value of part) {
    const power = 10 ** (value / 10);
    energy += power;
    if (value >= threshold) {
      speechEnergy += power;
      speechCount += 1;
    }
    if (value > peak) peak = value;
  }
  const sorted = Float32Array.from(part).sort();
  const db = (power) => (power > 0 ? Math.round(10 * Math.log10(power) * 10) / 10 : FLOOR_DB);
  return { mean: db(energy / part.length), p95: Math.round(percentile(sorted, 0.95) * 10) / 10, peak: Math.round(peak * 10) / 10, speech: speechCount ? db(speechEnergy / speechCount) : FLOOR_DB };
};

/**
 * 파형 그리기용: 원본 구간을 columns칸으로 나눠 칸마다 가장 큰 소리(0~1)
 */
export const waveform = (levels, start, end, columns) => {
  const out = new Float32Array(Math.max(0, columns));
  if (!levels?.length || columns <= 0 || end <= start) return out;
  const step = (end - start) / columns;
  for (let column = 0; column < columns; column += 1) {
    const from = Math.floor((start + column * step) * LEVEL_RATE);
    const to = Math.max(from + 1, Math.floor((start + (column + 1) * step) * LEVEL_RATE));
    let max = FLOOR_DB;
    for (let i = Math.max(0, from); i < Math.min(levels.length, to); i += 1) if (levels[i] > max) max = levels[i];
    // -60dB ~ 0dB를 0 ~ 1로
    out[column] = Math.max(0, Math.min(1, (max + 60) / 60));
  }
  return out;
};

/** 메인이 보낸 바이트(Int8, dB 반올림)를 Float32Array로 */
export const levelsFromBytes = (bytes) => {
  const view = bytes instanceof Int8Array ? bytes : new Int8Array(bytes.buffer ?? bytes, bytes.byteOffset ?? 0, bytes.byteLength ?? bytes.length);
  const out = new Float32Array(view.length);
  for (let i = 0; i < view.length; i += 1) out[i] = view[i];
  return out;
};
