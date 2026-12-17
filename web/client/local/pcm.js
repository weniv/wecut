// 소리 표본 다루기: 시간에 맞춰 잇기(빈 곳은 0으로 채우고 겹친 곳은 버린다), 표본 수 바꾸기(윈도 sinc), 한 채널로 모으기.
// 브라우저(웹판)와 시험(node)이 함께 쓴다.

/**
 * 시간에 맞춰 이어 붙이기: 디코더가 주는 조각(첫 표본의 시간 t)을 start초부터 빈틈없는 흐름으로 바꾼다.
 * @param {number} start 흐름의 0번 표본 시간 (초)
 * @param {(channels: Float32Array[]) => void | Promise<void>} push
 */
export const createAligner = (start, push) => {
  let cursor = 0;
  let rate = 0;
  let width = 0;
  return {
    /** @param {Float32Array[]} channels @param {number} sampleRate @param {number} t */
    async add(channels, sampleRate, t) {
      rate = sampleRate;
      width = channels.length;
      const at = Math.round((t - start) * sampleRate);
      if (at > cursor) {
        // 빈 곳은 무음
        const gap = at - cursor;
        await push(channels.map(() => new Float32Array(gap)));
        cursor = at;
      }
      const skip = cursor - at;
      if (skip >= channels[0].length) return;
      const parts = skip > 0 ? channels.map((plane) => plane.subarray(skip)) : channels;
      cursor += parts[0].length;
      await push(parts);
    },
    /** 흐름을 total표본까지 0으로 채운다 */
    async pad(total, channels = width || 1) {
      if (total > cursor) {
        await push(Array.from({ length: channels }, () => new Float32Array(total - cursor)));
        cursor = total;
      }
    },
    get position() {
      return cursor;
    },
    get rate() {
      return rate;
    },
  };
};

/** 여러 채널 → 한 채널 (평균, ffmpeg -ac 1과 같다) */
export const downmix = (channels) => {
  if (channels.length === 1) return channels[0];
  const out = new Float32Array(channels[0].length);
  for (const plane of channels) for (let i = 0; i < out.length; i += 1) out[i] += plane[i];
  const scale = 1 / channels.length;
  for (let i = 0; i < out.length; i += 1) out[i] *= scale;
  return out;
};

/** 채널 수 맞추기: 한 채널은 둘로 복사, 셋 이상은 앞 두 채널 (ffmpeg aformat=stereo의 간단한 꼴) */
export const toStereo = (channels) => (channels.length >= 2 ? channels.slice(0, 2) : [channels[0], channels[0]]);

const HALF = 16;
const PHASES = 512;

/**
 * 흐름으로 표본 수 바꾸기 (블랙먼 창을 씌운 sinc, 양쪽 16표본). 같은 비율이면 그대로 넘긴다.
 * push(channels)로 넣으면 바꾼 표본을 돌려준다. 끝에 flush()로 남은 것을 받는다.
 */
export class Resampler {
  constructor(fromRate, toRate, channels) {
    this.from = fromRate;
    this.to = toRate;
    this.channels = channels;
    this.step = fromRate / toRate;
    this.same = fromRate === toRate;
    this.buffers = Array.from({ length: channels }, () => new Float32Array(0));
    this.base = -HALF; // buffers[0] 의 절대 번호 (앞에 0을 HALF개 깔고 시작)
    this.buffers = this.buffers.map(() => new Float32Array(HALF));
    this.next = 0; // 다음에 만들 출력 표본 번호
    if (!this.same) {
      const cutoff = Math.min(1, toRate / fromRate) * 0.97;
      this.cutoff = cutoff;
      const taps = HALF * 2;
      this.table = new Float32Array((PHASES + 1) * taps);
      for (let phase = 0; phase <= PHASES; phase += 1) {
        const frac = phase / PHASES;
        let sum = 0;
        for (let k = 0; k < taps; k += 1) {
          const x = k - HALF + 1 - frac; // 표본 (i0 - HALF + 1 + k) 까지의 거리
          const arg = Math.PI * cutoff * x;
          const sinc = Math.abs(x) < 1e-9 ? 1 : Math.sin(arg) / arg;
          const n = (x + HALF) / (2 * HALF);
          const window = n <= 0 || n >= 1 ? 0 : 0.42 - 0.5 * Math.cos(2 * Math.PI * n) + 0.08 * Math.cos(4 * Math.PI * n);
          const value = cutoff * sinc * window;
          this.table[phase * taps + k] = value;
          sum += value;
        }
        // 이득이 1이 되게
        for (let k = 0; k < taps; k += 1) this.table[phase * taps + k] /= sum;
      }
    }
  }

  push(channels) {
    if (this.same) return channels;
    this.buffers = this.buffers.map((buffer, c) => {
      const next = new Float32Array(buffer.length + channels[c].length);
      next.set(buffer);
      next.set(channels[c], buffer.length);
      return next;
    });
    return this.#run(false);
  }

  flush() {
    if (this.same) return Array.from({ length: this.channels }, () => new Float32Array(0));
    this.buffers = this.buffers.map((buffer) => {
      const next = new Float32Array(buffer.length + HALF * 2);
      next.set(buffer);
      return next;
    });
    return this.#run(true);
  }

  #run() {
    const length = this.buffers[0].length;
    const available = this.base + length; // 이 번호 앞까지 입력이 있다
    const taps = HALF * 2;
    const outputs = [];
    let count = 0;
    // 출력 n의 입력 위치 p = n * step. 필요한 입력: floor(p) - HALF + 1 … floor(p) + HALF
    while (Math.floor(this.next * this.step) + HALF < available) {
      count += 1;
      this.next += 1;
    }
    this.next -= count;
    for (let c = 0; c < this.channels; c += 1) outputs.push(new Float32Array(count));
    for (let o = 0; o < count; o += 1) {
      const p = (this.next + o) * this.step;
      const i0 = Math.floor(p);
      const phase = Math.round((p - i0) * PHASES);
      const offset = phase * taps;
      const first = i0 - HALF + 1 - this.base;
      for (let c = 0; c < this.channels; c += 1) {
        const buffer = this.buffers[c];
        let sum = 0;
        for (let k = 0; k < taps; k += 1) sum += buffer[first + k] * this.table[offset + k];
        outputs[c][o] = sum;
      }
    }
    this.next += count;
    // 더 쓰지 않을 앞부분을 버린다
    const keepFrom = Math.floor(this.next * this.step) - HALF + 1 - this.base;
    if (keepFrom > 0) {
      this.buffers = this.buffers.map((buffer) => buffer.slice(keepFrom));
      this.base += keepFrom;
    }
    return outputs;
  }
}

/** 10ms마다 소리 크기 dBFS (Int8, -100 ~ 0) — desktop/main/media.cjs levels와 같은 값 */
export const createLevelMeter = (sampleRate) => {
  const window = Math.round(sampleRate / 100);
  const out = [];
  let sum = 0;
  let count = 0;
  const flush = () => {
    const rms = Math.sqrt(sum / Math.max(1, count));
    out.push(rms > 1e-5 ? Math.max(-100, Math.min(0, Math.round(20 * Math.log10(rms)))) : -100);
    sum = 0;
    count = 0;
  };
  return {
    add(mono) {
      for (let i = 0; i < mono.length; i += 1) {
        sum += mono[i] * mono[i];
        count += 1;
        if (count === window) flush();
      }
    },
    finish() {
      if (count) flush();
      return Int8Array.from(out);
    },
  };
};
