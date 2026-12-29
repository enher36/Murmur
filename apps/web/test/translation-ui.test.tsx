import { afterEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup as render } from "react-dom/server";
import { CueText, requestTranslation } from "../src/player/Translation";
import { ProviderForm } from "../src/TranslationAdmin";

afterEach(() => vi.unstubAllGlobals());

it("routes cache reads and forced translations with the caller's cancellation signal", async () => {
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ cues: null }));
  vi.stubGlobal("fetch", fetch);
  const { signal } = new AbortController();
  const options = { targetLang: "zh-TW", providerId: "p" };
  await requestTranslation("sub1", false, { ...options, cacheOnly: true }, signal);
  await requestTranslation("/discover/asmrone/subtitle?hash=a%2Bb&workId=123", true,
    { ...options, force: true }, signal);
  const [local, online] = fetch.mock.calls;
  expect(local[0]).toBe("/api/v1/subtitles/sub1/translate");
  expect(online[0]).toBe("/api/v1/discover/asmrone/subtitle/translate");
  for (const [, init] of [local, online]) {
    expect(init.method).toBe("POST");
    expect(init.signal).toBe(signal);
  }
  expect(JSON.parse(String(local[1].body))).toEqual({ ...options, cacheOnly: true });
  expect(JSON.parse(String(online[1].body))).toEqual({ ...options, force: true, workId: "123", hash: "a+b" });
});

it("switches between bilingual, translated and original cue content", () => {
  const line = (mode: string) => render(<CueText text="おやすみ" translation="晚安" mode={mode} />);
  expect(line("双语")).toBe("晚安<small>おやすみ</small>");
  expect(line("仅译文")).toBe("晚安");
  expect(line("仅原文")).toBe("おやすみ");
  expect(render(<CueText text="雨" mode="仅译文" />)).toBe("雨");
});

it("uses custom protocol and language controls and requires a new secret", () => {
  const html = render(<ProviderForm done={vi.fn()} close={vi.fn()} />);
  expect(html.match(/role="combobox"/g)).toHaveLength(2);
  expect(html).not.toContain("<select");
  expect(html).toMatch(/<input[^>]*required[^>]*type="password"|<input[^>]*type="password"[^>]*required/);
});
