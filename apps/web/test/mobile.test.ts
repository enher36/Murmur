import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function mobile() {
  vi.stubGlobal("window", { Capacitor: { isNativePlatform: () => true } });
  vi.stubGlobal("localStorage", { getItem: (key: string) => key === "server" ? "https://music.example" : null });
  vi.stubGlobal("location", { href: "capacitor://localhost/" });
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const client = await import("../src/api");
  expect(client.bearer).toBe(true);
  client.session.token = "secret";
  return { fetch, media: client.media, signal: new AbortController().signal };
}

it("uses a ticket for native Range playback without buffering audio", async () => {
  const { fetch, media, signal } = await mobile();
  const path = "/tracks/a/stream?delivery=proxy";
  fetch.mockResolvedValue(Response.json({ ticket: "abc", expiresAt: Date.now() + 300000 }));
  expect(await media(path, signal)).toBe("https://music.example/api/v1" + path + "&ticket=abc");
  expect(fetch).toHaveBeenCalledTimes(1);
  const [url, init] = fetch.mock.calls[0]!;
  expect(url).toBe("https://music.example/api/v1/media/ticket");
  expect(init.method).toBe("POST");
  expect(init.headers.get("Authorization")).toBe("Bearer secret");
  expect(JSON.parse(init.body)).toEqual({ path: "/api/v1" + path });
});

it("falls back to authenticated Blob fetch on an older server", async () => {
  const { fetch, media, signal } = await mobile();
  fetch.mockResolvedValueOnce(Response.json({}, { status: 404 })).mockResolvedValueOnce(new Response("audio"));
  const src = await media("/tracks/a/stream", signal);
  expect(src).toMatch(/^blob:/);
  expect(fetch.mock.calls[1]![1].headers.get("Authorization")).toBe("Bearer secret");
  URL.revokeObjectURL(src);
});
