// 미리보기 재생: <video> 하나로 원본을 틀면서, 클립 끝에 닿으면 다음 클립 자리로 건너뛴다(잘린 곳을 건너뛴다).
// 클립의 음량(gain dB, 소리 끔)은 WebAudio 배율로 바로 들린다. 시간은 결과 영상(출력) 기준이다.
import { layout, locate, totalDuration } from "../../video/timeline.js";
import { stepRate } from "./rates.js";

const toBase64Url = (text) => {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

/** 앱 메인이 내주는 영상 주소 (main.cjs serveMedia). 웹판은 통로가 정한다 (내 컴퓨터의 파일, blob:) */
export const mediaUrl = (filePath, version = 0) =>
  window.wnv?.mediaUrl ? window.wnv.mediaUrl(filePath, version) : `wnvmedia://file/${toBase64Url(filePath)}${version ? `?v=${version}` : ""}`;

const once = (target, events, timeout = 8000) =>
  new Promise((resolve) => {
    const done = (event) => {
      clearTimeout(timer);
      for (const name of events) target.removeEventListener(name, done);
      resolve(event?.type || "timeout");
    };
    const timer = setTimeout(() => done(null), timeout);
    for (const name of events) target.addEventListener(name, done);
  });

export class Player {
  /**
   * @param {HTMLVideoElement} video
   * @param {{ onTime: (t: number) => void, onPlaying: (playing: boolean) => void, onMediaError: (mediaId: string) => void, onMedia?: (mediaId: string) => void }} handlers
   */
  constructor(video, handlers) {
    this.video = video;
    this.handlers = handlers;
    this.project = null;
    this.laid = [];
    this.total = 0;
    this.t = 0;
    this.index = 0;
    this.playing = false;
    this.mediaId = null;
    this.versions = {};
    this.audio = null;
    this.gainNode = null;
    this.frame = 0;
    // 미리 보기 빠르기 (배속 고르기, L, Shift+< >). 내보내기에는 쓰지 않는다
    this.rate = 1;
    video.crossOrigin = "anonymous";
    video.preload = "auto";
    video.addEventListener("error", () => {
      if (this.mediaId) handlers.onMediaError?.(this.mediaId);
    });
    video.addEventListener("ended", () => {
      // 클립이 파일 끝에서 끝날 때만 (이미 다음 클립으로 넘어갔으면 또 넘기지 않는다)
      const clip = this.laid[this.index];
      if (this.playing && clip && this.mediaId === clip.media && this.video.currentTime >= clip.out - 0.1) this.advance();
    });
  }

  /** 프로젝트가 바뀌었다 (컷·음량 등). 재생 위치는 출력 시간으로 지킨다 */
  setProject(project) {
    this.project = project;
    this.laid = layout(project);
    this.total = totalDuration(project);
    if (this.t > this.total) this.t = this.total;
    const where = locate(project, this.t, this.laid);
    if (where) {
      this.index = where.index;
      this.applyGain();
      if (!this.playing) this.show(this.t);
      else if (where.clip.media !== this.mediaId || Math.abs(this.video.currentTime - where.src) > 0.25) this.jump(where);
    }
  }

  /** 미리보기 사본이 생기는 등 영상 주소를 새로 읽어야 할 때 */
  reloadMedia(mediaId) {
    this.versions[mediaId] = (this.versions[mediaId] || 0) + 1;
    if (this.mediaId === mediaId) {
      this.mediaId = null;
      this.show(this.t);
    }
  }

  mediaPath(id) {
    return this.project?.media.find((item) => item.id === id)?.path;
  }

  ensureAudio() {
    if (this.audio) {
      if (this.audio.state === "suspended") this.audio.resume().catch(() => {});
      return;
    }
    try {
      this.audio = new AudioContext();
      const source = this.audio.createMediaElementSource(this.video);
      this.gainNode = this.audio.createGain();
      source.connect(this.gainNode).connect(this.audio.destination);
      this.applyGain();
    } catch {
      this.audio = null;
    }
  }

  applyGain() {
    const clip = this.laid[this.index];
    if (!clip) return;
    const value = clip.muted ? 0 : 10 ** ((clip.gain || 0) / 20);
    if (this.gainNode) this.gainNode.gain.setTargetAtTime(value, this.audio.currentTime, 0.008);
    else this.video.volume = Math.min(1, value);
  }

  async load(mediaId) {
    if (this.mediaId === mediaId && this.video.src) return;
    this.mediaId = mediaId;
    this.handlers.onMedia?.(mediaId);
    const path = this.mediaPath(mediaId);
    if (!path) return;
    this.video.src = mediaUrl(path, this.versions[mediaId] || 0);
    await once(this.video, ["loadedmetadata", "error"]);
  }

  async jump(where) {
    this.index = where.index;
    const switching = this.mediaId !== where.clip.media;
    await this.load(where.clip.media);
    this.applyRate();
    this.applyGain();
    if (Math.abs(this.video.currentTime - where.src) > 0.002) this.video.currentTime = where.src;
    // 다른 파일로 바꾸면 <video>가 멈추므로 재생 중이었으면 다시 튼다
    if (switching && this.playing) this.video.play().catch(() => {});
  }

  /** 멈춘 채로 t 장면을 보인다 */
  async show(t) {
    this.t = Math.max(0, Math.min(this.total, t));
    const where = locate(this.project, this.t, this.laid);
    this.handlers.onTime?.(this.t);
    if (!where) return;
    // 마지막 장면은 끝보다 조금 앞을 보인다
    const src = this.t >= this.total ? Math.max(where.clip.in, where.clip.out - 0.04) : where.src;
    await this.jump({ ...where, src });
  }

  seek(t) {
    if (this.playing) {
      this.t = Math.max(0, Math.min(this.total, t));
      const where = locate(this.project, this.t, this.laid);
      if (where) this.jump(where);
      this.handlers.onTime?.(this.t);
    } else this.show(t);
  }

  async play() {
    if (!this.project || this.playing) return;
    if (this.t >= this.total - 0.05) this.t = 0;
    this.ensureAudio();
    this.playing = true;
    this.handlers.onPlaying?.(true);
    const where = locate(this.project, this.t, this.laid);
    if (where) await this.jump(where);
    try {
      await this.video.play();
    } catch {
      // 영상을 틀 수 없다 (형식 등) — onMediaError가 알린다
    }
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(this.tick);
  }

  pause() {
    if (!this.playing) return;
    this.playing = false;
    this.video.pause();
    cancelAnimationFrame(this.frame);
    this.handlers.onPlaying?.(false);
    this.handlers.onTime?.(this.t);
  }

  /** 영상 주소를 바꾸면 <video>가 빠르기를 1로 되돌리므로 다시 맞춘다 */
  applyRate() {
    if (this.video.defaultPlaybackRate !== this.rate) this.video.defaultPlaybackRate = this.rate;
    if (this.video.playbackRate !== this.rate) this.video.playbackRate = this.rate;
  }

  /** 미리 보기 빠르기 (0.25~4) */
  setRate(rate) {
    this.rate = Math.max(0.25, Math.min(4, Number(rate) || 1));
    this.applyRate();
    this.handlers.onRate?.(this.rate);
  }

  /** 배속 목록에서 한 단계 느리게(-1)·빠르게(1) */
  stepRate(direction) {
    this.setRate(stepRate(this.rate, direction));
  }

  toggle() {
    if (this.playing) this.pause();
    else this.play();
  }

  /** 다음 클립으로 (끝이면 멈춘다) */
  advance() {
    const next = this.laid[this.index + 1];
    if (!next) {
      this.t = this.total;
      this.pause();
      return;
    }
    const current = this.laid[this.index];
    const contiguous = next.media === current.media && Math.abs(next.in - current.out) < 0.03;
    this.index += 1;
    this.applyGain();
    if (!contiguous) this.jump({ index: this.index, clip: next, src: next.in }).then(() => this.playing && this.video.play().catch(() => {}));
  }

  tick = () => {
    if (!this.playing) return;
    const clip = this.laid[this.index];
    if (clip && !this.video.seeking && this.mediaId === clip.media) {
      const src = this.video.currentTime;
      if (src >= clip.out - 0.012) this.advance();
      else if (src >= clip.in - 0.05) this.t = clip.start + Math.max(0, src - clip.in);
      this.handlers.onTime?.(Math.min(this.t, this.total));
    }
    this.frame = requestAnimationFrame(this.tick);
  };

  destroy() {
    this.playing = false;
    cancelAnimationFrame(this.frame);
    this.video.pause();
    this.video.removeAttribute("src");
    this.video.load();
    this.audio?.close().catch(() => {});
  }
}
