import type { Work, Track, ProgressResult } from "@murmur/shared";
import { url, api, Failure, media, notify, release, report, type HistoryData } from "../api";
import { Effects } from "./effects";
import { loopAt, sleepGain, transition, type State, type Loop } from "./logic";

type LibrarySong = { work: Work; track: Track; ephemeral?: false; coverPath?: never };
export type Song = LibrarySong | {
  ephemeral: true;
  work: Pick<Work, "id" | "title" | "vas">;
  track: Pick<Track, "id" | "title" | "subtitles">;
  streamPath: string;
  coverPath: string;
};
export function songs(work: Work) {
  return (work.tracks ?? [])
    .filter((t) => t.state === "available")
    .map((track) => ({ work, track }));
}
export class Player extends EventTarget {
  errorDetail = "";
  errorEntry?: import("../errors").ErrorEntry;
  private playbackError(error: unknown) {
    this.errorEntry = report(error, "播放器");
    this.errorDetail = this.errorEntry.title;
    this.move("error");
  }
  audio = new Audio();
  fx = new Effects(this.audio);
  state: State = "idle";
  queue: Song[] = [];
  index = 0;
  get song(): Song | undefined {
    return this.queue[this.index];
  }
  loop: Loop | null = null;
  deadline: number | null = null;
  stopAfter = false;
  fadeSeconds = 15;
  rate = 1;
  conflict?: { song: LibrarySong; positionMs: number; completed: boolean };
  private serial = 0;
  private generation = 0;
  private artwork = "";
  private controller = new AbortController();
  private history?: HistoryData;
  private writes = Promise.resolve();
  private active = false;
  private stamp = 0;
  private lastSaved = 0;
  private timer?: number;
  changed = () => {
    this.stamp++;
    this.dispatchEvent(new Event("change"));
  };
  snapshot = () => this.stamp;
  subscribe = (fn: () => void) => {
    this.addEventListener("change", fn);
    return () => this.removeEventListener("change", fn);
  };
  constructor() {
    super();
    document.addEventListener("visibilitychange", () => {
      this.tick();
      if (document.hidden) this.save();
    });
    window.addEventListener("pageshow", () => this.tick());
    window.addEventListener("pagehide", () => this.save());
    window.setInterval(() => this.tick(), 100);
    if ("mediaSession" in navigator) {
      const set = (key: MediaSessionAction, fn: MediaSessionActionHandler) => {
        try {
          navigator.mediaSession.setActionHandler(key, fn);
        } catch {}
      };
      set("play", () => this.play());
      set("pause", () => this.audio.pause());
      set("previoustrack", () => this.skip(-1));
      set("nexttrack", () => this.skip(1));
      set("seekto", (e) => this.seek(e.seekTime ?? 0));
      set("seekbackward", (e) => this.seek(this.audio.currentTime - (e.seekOffset ?? 10)));
      set("seekforward", (e) => this.seek(this.audio.currentTime + (e.seekOffset ?? 10)));
    }
  }
  private move(next: State, id = this.serial) {
    if ("mediaSession" in navigator && id === this.serial)
      navigator.mediaSession.playbackState =
        next === "idle" ? "none" : next === "playing" ? "playing" : "paused";
    this.state = transition(this.state, next, id, this.serial);
    this.changed();
  }
  private clear() {
    this.errorEntry = undefined;
    this.errorDetail = "";
    this.serial++;
    this.controller.abort();
    this.controller = new AbortController();
    this.active = false;
    this.history = undefined;
    this.loop = null;
    if (this.stopAfter) this.sleep(null);
    const a = this.audio;
    a.pause();
    release(this.artwork);
    this.artwork = "";
    release(a.src);
    a.removeAttribute("src");
    a.load();
  }
  reset() {
    this.generation++;
    this.clear();
    this.queue = [];
    this.conflict = undefined;
    this.sleep(null);
    this.move("idle");
    if ("mediaSession" in navigator) navigator.mediaSession.metadata = null;
  }
  start(queue: Song[], index = 0, resume = false, saveOld = true, autoplay = true) {
    if (!queue[index]) return notify("没有可用音轨");
    if (autoplay) this.fx.unlock();
    if (saveOld) this.save();
    this.clear();
    this.queue = queue;
    this.index = index;
    this.move("loading");
    const id = this.serial;
    this.load(queue[index], id, resume, autoplay).catch((err) => {
      if (id === this.serial) {
        this.playbackError(err);
      }
    });
  }
  private async load(song: Song, id: number, resume: boolean, autoplay: boolean) {
    const { track, work } = song;
    await this.writes;
    if (id !== this.serial) return;
    const data = song.ephemeral ? undefined : await api<HistoryData>("/me/progress?workId=" + work.id);
    if (id !== this.serial) return;
    const signal = this.controller.signal;
    const path = song.ephemeral ? song.streamPath : "/tracks/" + track.id + "/stream?delivery=proxy";
    let src = await media(path, signal);
    const ticketed = /[?&]ticket=/.test(src);
    let issued = performance.now();
    let restore: number | undefined;
    if (id !== this.serial) {
      release(src);
      return;
    }
    this.history = data;
    const a = this.audio;
    const listen = (key: string, fn: () => void) =>
      a.addEventListener(
        key,
        () => {
          if (id === this.serial && a.currentSrc === src) fn();
        },
        { signal },
      );
    listen("loadedmetadata", () => {
      this.errorEntry = undefined;
      this.errorDetail = "";
      const p = data?.items.find((p) => p.trackId === track.id);
      if (restore !== undefined) {
        a.currentTime = restore;
        restore = undefined;
      } else if (resume && p && !p.completed) a.currentTime = p.positionMs / 1000;
      this.active = true;
      this.lastSaved = Date.now();
      this.changed();
    });
    listen("playing", () => {
      if (!a.paused) {
        this.tick();
        if (!a.paused) this.move("playing", id);
      }
    });
    listen("waiting", () => {
      if (!a.paused) this.move("buffering", id);
    });
    listen("seeking", () => this.move("seeking", id));
    listen("seeked", () => {
      this.move(a.paused ? "paused" : "playing", id);
      this.save();
    });
    listen("pause", () => {
      if (a.paused && !a.ended) {
        this.move("paused", id);
        this.save();
      }
    });
    a.addEventListener(
      "error",
      () => {
        if (!a.error || id !== this.serial) return;
        if (!ticketed || performance.now() - issued < 295_000) {
          const {code, message} = a.error;
          const reason = [
            "音频加载失败", "音频加载中止，请重试", "网络中断或服务器不可达，请检查连接",
            "音频解码失败，请检查文件是否损坏或编码是否受支持",
            "音频格式不支持或流地址失效，请重试以刷新媒体票据",
          ][code] || "音频加载失败";
          this.playbackError({ code: "MEDIA_" + code, path, url: url(path),
            message: reason + (message ? " · " + message : "") });
          return;
        }
        // A later seek may open a new Range request after the five-minute lease.
        issued = performance.now();
        restore = a.currentTime;
        const restart = !a.paused;
        void media(path, signal).then((next) => {
          if (id !== this.serial) return;
          src = next;
          a.src = next;
          a.playbackRate = this.rate;
          if (restart) this.play();
          else a.load();
        }).catch((err) => {
          if (id === this.serial) {
            this.playbackError(err);
          }
        });
      },
      { signal },
    );
    listen("ended", () => {
      if (!a.ended) return;
      if (this.expired()) return;
      if (this.loop?.b !== undefined && !this.stopAfter) {
        a.currentTime = this.loop.a;
        this.play();
        return;
      }
      this.move("ended", id);
      this.save(true);
      if (this.stopAfter) this.sleep(null);
      else if (this.queue[this.index + 1]) this.start(this.queue, this.index + 1, false, false);
    });
    if (ticketed) a.crossOrigin = "anonymous";
    a.src = src;
    a.preservesPitch = true;
    a.playbackRate = this.rate;
    if (autoplay) this.play();
    else a.load();
    if ("mediaSession" in navigator && typeof MediaMetadata !== "undefined") {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title,
        album: work.title,
        artist: work.vas.map((v) => v.name).join(" · "),
        artwork: [],
      });
      const metadata = navigator.mediaSession.metadata;
      void media(song.coverPath ?? "/works/" + work.id + "/cover", signal)
        .then((art) => {
          if (id !== this.serial) {
            release(art);
            return;
          }
          this.artwork = art;
          metadata.artwork = [{ src: art }];
        })
        .catch(() => {});
    }
  }
  play() {
    if (!this.song) return;
    if (this.state === "error") return this.start(this.queue, this.index, true);
    if (!this.audio.src && this.state === "paused") return this.start(this.queue, this.index, true);
    if (!this.audio.src || this.expired()) return;
    this.fx.unlock();
    const id = this.serial;
    this.audio.play().catch((e) => {
      if (id !== this.serial || e.name === "AbortError") return;
      if (this.audio.error || this.state === "error") return;
      if (e.name !== "NotAllowedError") return this.playbackError(e);
      this.move("paused");
      report(new Error("浏览器阻止了自动播放，请点击播放按钮。"), "播放器");
    });
  }
  toggle() {
    if (this.audio.paused || this.state === "error") this.play();
    else this.audio.pause();
  }
  skip(delta: number) {
    if (this.queue[this.index + delta]) this.start(this.queue, this.index + delta);
  }
  seek(t: number) {
    if (!this.active) return;
    this.loop = loopAt(this.loop, t, true).loop;
    this.audio.currentTime = Math.max(0, Math.min(t, this.audio.duration || t));
    this.changed();
  }
  sleep(minutes: number | null, after = false) {
    this.deadline = minutes === null ? null : Date.now() + minutes * 60000;
    this.stopAfter = after;
    clearTimeout(this.timer);
    this.fx.ramp(1, 0);
    if (minutes !== null) {
      this.timer = window.setTimeout(() => this.tick(), minutes * 60000);
      this.tick();
    }
    this.changed();
  }
  private expired() {
    if (this.deadline === null || Date.now() < this.deadline) return false;
    this.audio.pause();
    if (!this.active && this.state === "loading") {
      this.clear();
      this.move("paused");
    }
    this.sleep(null);
    return true;
  }
  private tick() {
    const a = this.audio,
      now = Date.now();
    if (this.expired()) return;
    if (this.deadline !== null) {
      const gain = sleepGain(this.deadline, now, this.fadeSeconds);
      this.fx.ramp(gain, (this.deadline - now) / 1000, this.fadeSeconds);
      this.changed();
    }
    if (this.stopAfter && this.active && Number.isFinite(a.duration)) {
      const remaining = Math.max(0, (a.duration - a.currentTime) / a.playbackRate);
      const gain = sleepGain(remaining * 1000, 0, this.fadeSeconds);
      this.fx.ramp(gain, a.paused ? 0 : remaining, this.fadeSeconds);
    }
    if (!this.active || a.paused) return;
    const position = a.currentTime;
    const { t } = loopAt(this.loop, position);
    if (t !== position && !a.seeking) a.currentTime = t;
    if (now - this.lastSaved >= 15000) this.save();
    if ("mediaSession" in navigator && Number.isFinite(a.duration) && a.duration > 0) {
      try {
        navigator.mediaSession.setPositionState?.({
          duration: a.duration,
          position: Math.min(a.currentTime, a.duration),
          playbackRate: a.playbackRate,
        });
      } catch {}
    }
    this.changed();
  }
  save(completed = this.audio.ended) {
    if (!this.active || !this.song || this.song.ephemeral || !this.history || this.conflict || this.state === "error")
      return;
    this.lastSaved = Date.now();
    return this.write(
      this.song,
      this.history,
      Math.round(this.audio.currentTime * 1000),
      completed,
    );
  }
  private write(song: LibrarySong, data: HistoryData, positionMs: number, completed: boolean) {
    const generation = this.generation;
    this.writes = this.writes.then(async () => {
      if (this.conflict || generation !== this.generation) return;
      const track = song.track.id;
      const p = data.items.find((p) => p.trackId === track);
      try {
        const result = await api<ProgressResult>("/me/progress/" + track, "PUT", {
          positionMs,
          completed,
          trackVersion: p?.version ?? 0,
          resumeVersion: data.resume?.version ?? 0,
        });
        if (p) Object.assign(p, result.progress);
        else data.items.push(result.progress);
        data.resume = result.resume;
        window.dispatchEvent(new Event("progressSaved"));
      } catch (err) {
        if (generation !== this.generation) return;
        if (err instanceof Failure && err.conflict) {
          this.conflict = { song, positionMs, completed };
          this.changed();
        } else report(err);
      }
    });
    return this.writes;
  }
  async resolve(cloud: boolean) {
    const c = this.conflict;
    if (!c) return;
    const work = c.song.work;
    const data = await api<HistoryData>("/me/progress?workId=" + work.id);
    if (this.conflict !== c) return;
    if (cloud) {
      const queue = songs(work);
      const index = queue.findIndex(
        (s) => s.track.id === (data.resume?.trackId ?? c.song.track.id),
      );
      if (index < 0) return notify("云端音轨已不可用");
      this.conflict = undefined;
      this.start(queue, index, true, false);
    } else {
      this.conflict = undefined;
      if (this.song?.work.id === work.id) this.history = data;
      if (this.song?.track.id === c.song.track.id && this.active) await this.save();
      else await this.write(c.song, data, c.positionMs, c.completed);
    }
    this.changed();
  }
}
export const player = new Player();
