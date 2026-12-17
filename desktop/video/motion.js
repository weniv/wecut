// 화면 움직임 자료(motion)로 하는 일: 화면이 멈춘 구간 찾기, 구간별 움직임·밝기 훑어보기.
//
// 말소리 없이 음악만 깐 화면 녹화·게임 녹화는 무음 자르기로 다듬을 수 없다. 대신 화면이 한동안 움직이지 않는 곳을 찾아 자른다.
// motion은 원본 화면을 0.1초마다 앞 장면과 견주어 "눈에 띄게 바뀐 점의 비율"(0~1, Float32Array)이다. 앱 메인이 ffmpeg로
// 작게 줄인 회색 장면을 풀어 만든다(main/media.cjs). 평균 밝기 차이가 아니라 바뀐 점의 비율을 쓰므로, 낮·밤처럼 화면 전체가
// 서서히 어두워지거나 압축 잡음이 끼어도 멈춘 화면으로 본다. 같은 자료에 평균 밝기(0~1)도 있어 밤·낮이 바뀌는 곳을 안다.
// 화면 녹화는 바뀐 것이 없으면 장면을 적지 않기도 해서, 화면이 소리보다 먼저 끝나는 파일이 있다. 그 뒤(장면 없음)도 멈춘 화면이다.

export const MOTION_RATE = 10;
/** 이보다 적게 바뀌면 멈춘 장면 (점의 0.3%: 마우스 포인터나 깜빡임 정도는 멈춘 것으로 본다) */
export const STILL_RATIO = 0.003;

const words = (bytes) => {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes.buffer ?? bytes, bytes.byteOffset ?? 0, bytes.byteLength ?? bytes.length);
  const count = Math.floor(view.length / 4);
  return { count, at: (index, slot) => view[4 * index + 2 * slot] | (view[4 * index + 2 * slot + 1] << 8) };
};

/** 메인이 보낸 바이트([바뀐 점 만분율, 밝기×10] Uint16 LE 두 개씩)에서 움직임 (Float32Array, 0~1) */
export const motionFromBytes = (bytes) => {
  const { count, at } = words(bytes);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i += 1) out[i] = at(i, 0) / 10000;
  return out;
};

/** 같은 바이트에서 평균 밝기 (Float32Array, 0 검정 ~ 1 흰색) */
export const brightnessFromBytes = (bytes) => {
  const { count, at } = words(bytes);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i += 1) out[i] = at(i, 1) / 2550;
  return out;
};

/** 화면이 있는 길이 (초). 이 뒤로는 장면이 없다 */
export const pictureEnd = (motion) => motion.length / MOTION_RATE;

/**
 * 멈춘 구간 찾기 (원본 시간).
 * 바뀐 점이 threshold보다 적은 장면이 minStill초 이상 이어지면 멈춘 구간이다. 사이에 낀 0.1초짜리 움직임(깜빡임)은 멈춘 것으로 본다.
 * 오래 멈춘 두 곳 사이(또는 파일 처음·끝과 오래 멈춘 곳 사이)에서 minMotion초보다 짧게 움직인 곳은 "멈칫"으로 보고 함께 자른다.
 * 돌려주는 구간은 앞뒤를 keep초씩 남긴(움직임이 멈췄다 다시 움직이는 틈) 잘라도 되는 구간이다.
 * 파일 처음과 끝, 장면이 없는 꼬리의 시작(얼어붙은 마지막 장면)은 남기지 않는다.
 * @param {Float32Array} motion
 * @param {{ threshold?: number, minStill?: number, minMotion?: number, keep?: number, duration?: number, from?: number, to?: number }} options duration은 원본 길이(소리 포함)
 * @returns {{ start: number, end: number, length: number, noPicture: boolean, twitches: number }[]}
 *   length는 멈춘 길이 전체, noPicture는 장면이 없는 꼬리가 들어 있는지, twitches는 함께 자른 멈칫 수
 */
export const findStills = (motion, { threshold = STILL_RATIO, minStill = 1.5, minMotion = 2, keep = 0.3, duration, from = 0, to = Infinity } = {}) => {
  const frames = motion.length;
  const picture = frames / MOTION_RATE;
  const end = Math.max(duration ?? 0, picture);
  const still = new Uint8Array(frames);
  for (let i = 0; i < frames; i += 1) still[i] = motion[i] < threshold ? 1 : 0;
  // 첫 장면은 견줄 앞 장면이 없다: 다음 장면을 따른다
  if (frames > 1) still[0] = still[1];
  // 멈춘 사이에 낀 한 장면짜리 움직임을 메운다
  for (let i = 1; i < frames - 1; i += 1) if (!still[i] && still[i - 1] && still[i + 1]) still[i] = 1;
  let runs = [];
  for (let i = 0; i < frames; ) {
    if (!still[i]) {
      i += 1;
      continue;
    }
    let j = i;
    while (j < frames && still[j]) j += 1;
    // 장면 i는 (i-1)/R ~ i/R 사이의 바뀜이다
    runs.push({ start: Math.max(0, (i - 1) / MOTION_RATE), end: j >= frames ? picture : (j - 1) / MOTION_RATE, noPicture: false, twitches: 0 });
    i = j;
  }
  // 화면이 소리보다 먼저 끝난 꼬리
  if (end - picture > 0.15) {
    const last = runs.at(-1);
    if (last && Math.abs(last.end - picture) < 1e-6) last.end = end;
    else runs.push({ start: picture, end, tailOnly: true, twitches: 0 });
    runs.at(-1).noPicture = true;
  } else if (runs.length && Math.abs(runs.at(-1).end - picture) < 1e-6) runs.at(-1).end = end;
  runs = runs.filter((run) => run.end - run.start >= minStill);
  // 멈칫: 오래 멈춘 곳 사이의 짧은 움직임
  if (minMotion > 0) {
    const merged = [];
    for (const run of runs) {
      const last = merged.at(-1);
      if (last && run.start - last.end < minMotion) {
        last.end = run.end;
        last.noPicture = last.noPicture || run.noPicture;
        last.tailOnly = false;
        last.twitches += 1 + run.twitches;
      } else merged.push({ ...run });
    }
    const first = merged[0];
    if (first && first.start > 0 && first.start < minMotion) {
      first.start = 0;
      first.twitches += 1;
    }
    const last = merged.at(-1);
    if (last && last.end < end && end - last.end < minMotion) {
      last.end = end;
      last.twitches += 1;
    }
    runs = merged;
  }
  const result = [];
  for (const run of runs) {
    const start = run.start <= 0 || run.tailOnly ? run.start : run.start + keep;
    const stop = run.end >= end - 1e-6 ? end : run.end - keep;
    const clippedStart = Math.max(start, from);
    const clippedEnd = Math.min(stop, to);
    if (clippedEnd - clippedStart >= 0.05) {
      result.push({
        start: Math.round(clippedStart * 1000) / 1000,
        end: Math.round(clippedEnd * 1000) / 1000,
        length: Math.round((run.end - run.start) * 10) / 10,
        noPicture: !!run.noPicture,
        twitches: run.twitches,
      });
    }
  }
  return result;
};

/**
 * 장면이 바뀌는 시각들 (원본 시간). 말("헐크가 있습니다")과 화면이 실제로 바뀌는 때가 5~15초씩 달라, 구간 제목·자막 자리를 화면에 맞출 때 쓴다.
 * - cut: 화면 대부분이 한순간에 바뀐 곳 (장면 넘김, 메뉴·지도 화면 들어가기·나오기). 앞뒤 3초의 흔한 움직임보다 크게 튄 곳만.
 * - light: 밝기가 1초 안에 크게 바뀐 곳 (암전, 밤·낮, 하얀 메뉴 화면)
 * - stop / move: 움직이던 화면이 2초 넘게 멈추기 시작한 곳 / 멈췄던 화면이 다시 움직이는 곳 (정지 메뉴·설명 화면)
 * 1초 안에 여럿이면 가장 센 것 하나만 남긴다 (cut > light > stop·move).
 * @param {Float32Array} motion
 * @param {Float32Array} [brightness]
 * @param {{ cut?: number, light?: number, minStill?: number, from?: number, to?: number }} options cut: 바뀐 점 비율 기준(0~1), light: 밝기 차 기준
 * @returns {{ time: number, kind: "cut"|"light"|"stop"|"move", change: number }[]} change: cut이면 바뀐 점 비율, light면 밝기 차(+ 밝아짐)
 */
export const findSceneChanges = (motion, brightness = null, { cut = 0.3, light = 0.15, minStill = 2, from = 0, to = Infinity } = {}) => {
  const frames = motion.length;
  const events = [];
  const window = 3 * MOTION_RATE;
  for (let i = 1; i < frames; i += 1) {
    const value = motion[i];
    if (value < cut) continue;
    // 앞뒤 3초(바로 옆 두 장면 빼고)의 가운데값보다 훨씬 커야 장면 넘김이다 (계속 움직이는 게임 화면은 늘 크다)
    const around = [];
    for (let k = Math.max(1, i - window); k < Math.min(frames, i + window + 1); k += 1) if (Math.abs(k - i) > 2) around.push(motion[k]);
    around.sort((a, b) => a - b);
    const median = around.length ? around[Math.floor(around.length / 2)] : 0;
    if (value < median * 2.5 + 0.05) continue;
    // 이웃 장면보다 크거나 같을 때만 (한 번의 넘김이 두세 장면에 걸치면 가장 큰 곳)
    if (value < (motion[i - 1] ?? 0) || value < (motion[i + 1] ?? 0)) continue;
    events.push({ time: (i - 0.5) / MOTION_RATE, kind: "cut", change: value, rank: 3 });
  }
  if (brightness?.length) {
    const span = 5; // 0.5초 앞뒤
    for (let i = span; i < brightness.length - span; i += 1) {
      const diff = brightness[i + span] - brightness[i - span];
      if (Math.abs(diff) < light) continue;
      // 가장 크게 바뀌는 자리 하나 (앞뒤 장면보다 차이가 커야)
      const before = brightness[i + span - 1] - brightness[i - span - 1];
      const after = (brightness[i + span + 1] ?? brightness.at(-1)) - brightness[i - span + 1];
      if (Math.abs(diff) < Math.abs(before) || Math.abs(diff) < Math.abs(after)) continue;
      events.push({ time: i / MOTION_RATE, kind: "light", change: diff, rank: 2 });
    }
  }
  // 멈춤 시작·끝: 멈춘 장면이 minStill초 넘게 이어지는 곳
  const still = (i) => motion[i] < STILL_RATIO;
  for (let i = 1; i < frames; ) {
    if (!still(i)) {
      i += 1;
      continue;
    }
    let j = i;
    while (j < frames && still(j)) j += 1;
    if ((j - i) / MOTION_RATE >= minStill) {
      if (i > 1) events.push({ time: (i - 1) / MOTION_RATE, kind: "stop", change: 0, rank: 1 });
      if (j < frames) events.push({ time: (j - 1) / MOTION_RATE, kind: "move", change: motion[j], rank: 1 });
    }
    i = j;
  }
  events.sort((a, b) => a.time - b.time);
  const kept = [];
  for (const event of events) {
    const last = kept.at(-1);
    if (last && event.time - last.time < 1) {
      if (event.rank > last.rank || (event.rank === last.rank && Math.abs(event.change) > Math.abs(last.change))) kept[kept.length - 1] = event;
      continue;
    }
    kept.push(event);
  }
  return kept
    .filter((event) => event.time >= from && event.time <= to)
    .map(({ time, kind, change }) => ({ time: Math.round(time * 100) / 100, kind, change: Math.round(change * 100) / 100 }));
};

/** 구간에서 화면이 움직이는 비율 (0~1). 장면이 없는 곳은 멈춘 것으로 센다 */
export const movingRatio = (motion, start, end, threshold = STILL_RATIO) => {
  const from = Math.max(0, Math.floor(start * MOTION_RATE));
  const to = Math.ceil(end * MOTION_RATE);
  if (to <= from) return 0;
  let moving = 0;
  for (let i = from; i < Math.min(to, motion.length); i += 1) if (motion[i] >= threshold) moving += 1;
  return moving / (to - from);
};

/** 구간의 평균 밝기 (0~1). 장면이 없으면 null */
export const meanBrightness = (brightness, start, end) => {
  const from = Math.max(0, Math.floor(start * MOTION_RATE));
  const to = Math.min(brightness?.length ?? 0, Math.ceil(end * MOTION_RATE));
  if (to <= from) return null;
  let sum = 0;
  for (let i = from; i < to; i += 1) sum += brightness[i];
  return sum / (to - from);
};
