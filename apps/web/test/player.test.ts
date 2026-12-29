import { describe, it, expect } from "vitest";
import { transition, loopAt, sleepGain, cueIndex } from "../src/player/logic";

describe("播放器", () => {
  it("忽略旧加载和无效状态跳转", () => {
    expect(transition("idle", "playing", 1, 1)).toBe("idle");
    expect(transition("loading", "error", 1, 2)).toBe("loading");
    expect(transition("loading", "playing", 2, 2)).toBe("playing");
    expect(transition("playing", "buffering", 2, 2)).toBe("buffering");
    expect(transition("seeking", "paused", 2, 2)).toBe("paused");
    expect(transition("error", "playing", 2, 2)).toBe("error");
    expect(transition("ended", "loading", 3, 3)).toBe("loading");
  });
  it("进入 B 点容差即循环，主动跳出解除", () => {
    const loop = { a: 2, b: 4 };
    expect(loopAt(loop, 3.9).t).toBe(3.9);
    expect(loopAt(loop, 3.97).t).toBe(2);
    expect(loopAt(loop, 4.1).t).toBe(2);
    expect(loopAt(loop, 2, true).loop).toBe(loop);
    expect(loopAt(loop, 1, true).loop).toBeNull();
    expect(loopAt(loop, 4, true)).toEqual({ loop: null, t: 4 });
    expect(loopAt({ a: 2 }, 6).t).toBe(6);
  });
  it("绝对截止时间与淡出窗口", () => {
    expect(sleepGain(null, 100, 15)).toBe(1);
    expect(sleepGain(30000, 100, 15)).toBe(1);
    expect(sleepGain(30000, 22500, 15)).toBe(0.5);
    expect(sleepGain(30000, 30000, 0)).toBe(0);
    expect(sleepGain(30000, 29000, 0)).toBe(1);
    expect(sleepGain(30000, 90000, 15)).toBe(0);
  });
  it("字幕左闭右开，正偏移延后显示", () => {
    const cues = [
      { startMs: 0, endMs: 1000, text: "一" },
      { startMs: 1500, endMs: 2000, text: "二" },
    ];
    expect(cueIndex([], 0, 0)).toBe(-1);
    expect(cueIndex(cues, 499, 500)).toBe(-1);
    expect(cueIndex(cues, 500, 500)).toBe(0);
    expect(cueIndex(cues, 1500, 500)).toBe(-1);
    expect(cueIndex(cues, 1000, -500)).toBe(1);
    expect(cueIndex(cues, 2000, 0)).toBe(-1);
  });
});
