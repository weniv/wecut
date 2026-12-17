// 소리 크기 맞추기 (웹판, ITU-R BS.1770-4 / EBU R128). 브라우저 안에서 재고 이득을 준다.
//
// 데스크톱은 ffmpeg loudnorm(I=-14, TP=-1.5)을 쓴다. 웹판은 결과 영상의 소리를 한 번 미리 풀어 통합 라우드니스(LUFS)를 재고,
// 목표와의 차이만큼 이득을 준 뒤, 넘치는 곳만 미리 보고 누르는 리미터로 -1.5 dBFS 위를 막는다(소리 결은 그대로, 크기만 맞춘다).
// 48kHz 두 채널 기준 (내보내기는 모두 48kHz로 만든다).

// K 필터 (BS.1770, 48kHz): 높은 소리 선반(+4dB) → 낮은 소리 거르기(38Hz)
const SHELF = { b: [1.53512485958697, -2.69169618940638, 1.19839281085285], a: [-1.69065929318241, 0.73248077421585] };
const HIGHPASS = { b: [1.0, -2.0, 1.0], a: [-1.99004745483398, 0.99007225036621] };

const biquad = ({ b, a }) => {
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  return (x) => {
    const y = b[0] * x + b[1] * x1 + b[2] * x2 - a[0] * y1 - a[1] * y2;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    return y;
  };
};

/** 통합 라우드니스 재기: add(channels)를 차례로 부르고 result()로 { integrated (LUFS), peak (dBFS) } */
export const createLoudnessMeter = (sampleRate = 48000, channelCount = 2) => {
  const filters = Array.from({ length: channelCount }, () => [biquad(SHELF), biquad(HIGHPASS)]);
  const step = Math.round(sampleRate * 0.1);
  const powers = []; // 100ms 조각마다 채널 합 평균 제곱
  let sum = 0;
  let count = 0;
  let peak = 0;
  return {
    add(channels) {
      const n = channels[0].length;
      for (let i = 0; i < n; i += 1) {
        let energy = 0;
        for (let c = 0; c < channelCount; c += 1) {
          const x = channels[Math.min(c, channels.length - 1)][i];
          const ax = Math.abs(x);
          if (ax > peak) peak = ax;
          const [shelf, highpass] = filters[c];
          const y = highpass(shelf(x));
          energy += y * y;
        }
        sum += energy;
        count += 1;
        if (count === step) {
          powers.push(sum / step);
          sum = 0;
          count = 0;
        }
      }
    },
    result() {
      // 400ms 창, 75% 겹침 (100ms 조각 4개)
      const blocks = [];
      for (let i = 0; i + 4 <= powers.length; i += 1) blocks.push((powers[i] + powers[i + 1] + powers[i + 2] + powers[i + 3]) / 4);
      const lufs = (power) => -0.691 + 10 * Math.log10(power);
      const absolute = blocks.filter((power) => power > 0 && lufs(power) > -70);
      if (!absolute.length) return { integrated: -Infinity, peak: peak > 0 ? 20 * Math.log10(peak) : -Infinity };
      const relative = lufs(absolute.reduce((s, p) => s + p, 0) / absolute.length) - 10;
      const gated = absolute.filter((power) => lufs(power) > relative);
      const integrated = lufs(gated.reduce((s, p) => s + p, 0) / gated.length);
      return { integrated, peak: peak > 0 ? 20 * Math.log10(peak) : -Infinity };
    },
  };
};

/** 목표 라우드니스까지 줄 이득(dB). 소리가 거의 없으면(-70 LUFS 아래) 0 */
export const loudnessGain = (integrated, target = -14) => (Number.isFinite(integrated) && integrated > -70 ? Math.max(-30, Math.min(30, target - integrated)) : 0);

/**
 * 미리 보고 누르는 리미터 (흐름). 넘칠 표본을 5ms 앞에서부터 서서히 누르고, 80ms 동안 천천히 푼다.
 * 지연이 생기므로 process()는 그만큼 늦게 내보내고, flush()로 남은 것을 내보낸다. 마지막 안전판으로 천장에서 자른다.
 * @param {{ ceilingDb?: number, gainDb?: number, sampleRate?: number, channels?: number }} options
 */
export const createLimiter = ({ ceilingDb = -1.5, gainDb = 0, sampleRate = 48000, channels = 2 } = {}) => {
  const ceiling = 10 ** (ceilingDb / 20);
  const gain = 10 ** (gainDb / 20);
  const look = Math.max(1, Math.round(sampleRate * 0.005));
  const attackCoef = Math.exp(-4.6 / look);
  const releaseCoef = Math.exp(-1 / (sampleRate * 0.08));
  const delay = Array.from({ length: channels }, () => new Float32Array(look));
  // 앞으로 look 표본 안의 가장 작은 "필요한 이득": 단조 덱 (번호, 값)
  const dequeIndex = new Float64Array(look + 1);
  const dequeValue = new Float32Array(look + 1);
  let head = 0;
  let tail = 0;
  const size = look + 1;
  let index = 0;
  let current = 1;
  const run = (input, n) => {
    const out = Array.from({ length: channels }, () => new Float32Array(n));
    let written = 0;
    for (let i = 0; i < n; i += 1) {
      let amp = 0;
      const samples = [];
      for (let c = 0; c < channels; c += 1) {
        const x = input ? input[Math.min(c, input.length - 1)][i] * gain : 0;
        samples.push(x);
        const ax = x < 0 ? -x : x;
        if (ax > amp) amp = ax;
      }
      const required = amp > ceiling ? ceiling / amp : 1;
      while (tail !== head && dequeValue[(tail - 1 + size) % size] >= required) tail = (tail - 1 + size) % size;
      dequeIndex[tail] = index;
      dequeValue[tail] = required;
      tail = (tail + 1) % size;
      while (dequeIndex[head] <= index - look) head = (head + 1) % size;
      const target = dequeValue[head];
      current = target < current ? target + (current - target) * attackCoef : target + (current - target) * releaseCoef;
      if (current < target && target === 1) current = Math.min(1, current);
      const slot = index % look;
      if (index >= look) {
        // 지연된 표본 (look 앞에 들어온 것)에 지금 이득. 그 표본 자신의 필요한 이득보다 크면 그 값으로
        for (let c = 0; c < channels; c += 1) {
          let y = delay[c][slot] * current;
          if (y > ceiling) y = ceiling;
          else if (y < -ceiling) y = -ceiling;
          out[c][written] = y;
        }
        written += 1;
      }
      for (let c = 0; c < channels; c += 1) delay[c][slot] = samples[c];
      index += 1;
    }
    return out.map((plane) => plane.subarray(0, written));
  };
  return {
    /** @param {Float32Array[]} input */
    process: (input) => run(input, input[0].length),
    flush: () => run(null, look),
    latency: look,
  };
};
