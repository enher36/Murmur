import { describe, expect, it, vi } from "vitest";
import { parsePreview } from "../src/preview/options";
import { createMock } from "../src/preview/mock";

describe("UI preview options & mock", () => {
  it("stays completely inactive without preview=1", () => {
    expect(parsePreview("")).toBeUndefined();
    expect(parsePreview("?scene=home&theme=light")).toBeUndefined();
  });

  it("parses preview scene, viewport, player and error flags", () => {
    expect(parsePreview("?preview=1&mobile=1&scene=discover&player=lyrics&theme=light")).toEqual({
      scene: "discover",
      theme: "light",
      mobile: true,
      player: "lyrics",
      error: false,
    });
    expect(parsePreview("?preview=1&previewError=1")).toEqual({
      scene: "auth-error",
      theme: "dark",
      mobile: undefined,
      player: "error",
      error: true,
    });
  });

  it("serves mock library, discover, subtitles and auth errors without network calls", async () => {
    const fallback = vi.fn<typeof fetch>();
    const options = parsePreview("?preview=1&scene=home&player=mini&theme=dark")!;
    const mockFetch = createMock(options, fallback);

    const worksRes = await mockFetch("http://localhost/api/v1/works");
    expect(worksRes.status).toBe(200);
    const works = (await worksRes.json()) as { items: { title: string }[] };
    expect(works.items.length).toBeGreaterThanOrEqual(4);

    const cuesRes = await mockFetch("http://localhost/api/v1/subtitles/sub-1/cues");
    expect(cuesRes.status).toBe(200);
    const cues = (await cuesRes.json()) as { cues: { translation: string }[] };
    expect(cues.cues.length).toBeGreaterThan(0);
    expect(cues.cues[0].translation).toBeTruthy();

    const errMock = createMock(parsePreview("?preview=1&scene=auth-error")!, fallback);
    const loginRes = await errMock("http://localhost/api/v1/auth/login", { method: "POST" });
    expect(loginRes.status).toBe(401);
    expect(fallback).not.toHaveBeenCalled();
  });
});
