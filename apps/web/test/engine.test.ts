import { expect, it, vi, afterEach } from "vitest";
import type { Track, Work } from "@murmur/shared";

it("在线直连使用代理路径，切歌、暂停及定时保存均不访问进度", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("window", Object.assign(new EventTarget(), { setInterval, setTimeout }));
  vi.stubGlobal("document", new EventTarget());
  vi.stubGlobal("location", new URL("http://localhost:5173/"));
  vi.stubGlobal("localStorage", { getItem: () => null });
  vi.stubGlobal("Audio", FakeAudio);
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  const { player } = await import("../src/player/engine");
  const queue = ["a", "b"].map(id => ({
    ephemeral: true as const,
    streamPath: "/discover/asmrone/stream?workId=1&hash=" + id,
    coverPath: "/discover/asmrone/cover/1",
    work: { id: "asmrone:1", title: "雨", vas: [] },
    track: { id, title: id, subtitles: [] },
  }));
  player.start(queue);
  await vi.advanceTimersByTimeAsync(16000);
  expect(player.state).toBe("playing");
  expect(player.audio.src).toBe("http://localhost:5173/api/v1" + queue[0].streamPath);
  player.skip(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(player.audio.src).toBe("http://localhost:5173/api/v1" + queue[1].streamPath);
  player.audio.pause();
  await player.save(true);
  player.reset();
  expect(request).not.toHaveBeenCalled();
});

// Browser media URLs are absolute even when the source was assigned as a path.
class FakeAudio extends EventTarget {
  src = "";
  paused = true;
  currentTime = 0;
  ended = false;
  get currentSrc() {
    return this.src ? new URL(this.src, "http://localhost:5173/").href : "";
  }
  removeAttribute() {
    this.src = "";
  }
  load() {}
  pause() {
    this.paused = true;
    this.dispatchEvent(new Event("pause"));
  }
  async play() {
    this.paused = false;
    this.dispatchEvent(new Event("loadedmetadata"));
    this.dispatchEvent(new Event("playing"));
  }
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});
it("接收绝对媒体地址事件，冲突期间停止上报并以新版本覆盖", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("window", Object.assign(new EventTarget(), { setInterval, setTimeout }));
  vi.stubGlobal("document", new EventTarget());
  vi.stubGlobal("location", new URL("http://localhost:5173/"));
  vi.stubGlobal("localStorage", { getItem: () => null });
  vi.stubGlobal("Audio", FakeAudio);
  const calls: unknown[] = [];
  const cloud = {
    progress: { trackId: "t", version: 2, positionMs: 8000 },
    resume: { trackId: "t", version: 5 },
  };
  vi.stubGlobal("fetch", async (_: string, options: RequestInit) => {
    if (options.method === "GET")
      return Response.json(
        calls.length
          ? { items: [cloud.progress], resume: cloud.resume }
          : { items: [], resume: null },
      );
    calls.push(JSON.parse(String(options.body)));
    if (calls.length === 1)
      return Response.json({ code: "VERSION_CONFLICT", details: cloud }, { status: 409 });
    return Response.json(cloud);
  });
  const { player } = await import("../src/player/engine");
  const track = { id: "t" } as Track;
  const work = { id: "w", tracks: [track] } as Work;
  player.start([{ work, track }]);
  await vi.advanceTimersByTimeAsync(1);
  expect(player.state).toBe("playing");
  player.audio.currentTime = 12;
  await vi.advanceTimersByTimeAsync(15000);
  expect(player.conflict?.positionMs).toBe(12000);
  await vi.advanceTimersByTimeAsync(16000);
  expect(calls).toHaveLength(1);
  await player.resolve(false);
  expect(calls[1]).toMatchObject({ positionMs: 12000, trackVersion: 2, resumeVersion: 5 });
  player.sleep(1);
  await vi.advanceTimersByTimeAsync(60000);
  expect(player.state).toBe("paused");
  expect(player.deadline).toBeNull();
  expect(player.audio.volume).toBe(1);
  player.reset();
});

it("桌面长音轨在过期后重新取票并保留位置", async () => {
  vi.useFakeTimers();
  const prefix = "http://127.0.0.1:4444/media?ticket=";
  const invoke = vi.fn()
    .mockResolvedValueOnce(prefix + "a".repeat(32))
    .mockResolvedValueOnce(prefix + "b".repeat(32));
  vi.stubGlobal("window", Object.assign(new EventTarget(), {
    setInterval, setTimeout, __TAURI_INTERNALS__: { invoke },
  }));
  vi.stubGlobal("document", new EventTarget());
  vi.stubGlobal("localStorage", { getItem: () => null });
  vi.stubGlobal("Audio", FakeAudio);
  vi.stubGlobal("fetch", async () => Response.json({ items: [], resume: null }));
  const { session } = await import("../src/api");
  session.token = "secret";
  const { player } = await import("../src/player/engine");
  player.start([{ work: { id: "w" } as Work, track: { id: "t" } as Track }]);
  await vi.advanceTimersByTimeAsync(1);
  expect(player.audio.crossOrigin).toBe("anonymous");
  expect(player.audio.src).toBe(prefix + "a".repeat(32));
  player.audio.currentTime = 211;
  vi.spyOn(performance, "now").mockReturnValue(301000);
  try {
    Object.assign(player.audio, { error: {} });
    player.audio.dispatchEvent(new Event("error"));
    await vi.advanceTimersByTimeAsync(1);
    expect(player.audio.src).toBe(prefix + "b".repeat(32));
    expect(player.audio.currentTime).toBe(211);
  } finally {
    vi.restoreAllMocks();
    player.reset();
  }
});
