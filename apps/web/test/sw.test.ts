import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { it, expect, vi } from "vitest";

it("Service Worker 不拦截 API、媒体、带会话头的请求或其他来源", async () => {
  const handlers: Record<string, (event: unknown) => void> = {};
  const origin = "https://sound.example";
  const put = vi.fn(async () => {});
  const open = vi.fn(async () => ({ put }));
  const worker = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
  runInNewContext(worker, {
    URL,
    location: { origin },
    caches: { open },
    fetch: async () => new Response("static"),
    self: {
      addEventListener: (name: string, handler: (event: unknown) => void) => {
        handlers[name] = handler;
      },
    },
  });
  const respondWith = vi.fn();
  function request(path: string, init?: RequestInit) {
    handlers.fetch({ request: new Request(new URL(path, origin), init), respondWith });
  }
  for (const path of [
    "/api/v1/auth/me",
    "/api/v1/tracks/123/stream",
    "/api/v1/works/id/cover",
    "/assets/audio.mp3",
    "https://other.example/assets/a.js",
    "/?token=123",
  ])
    request(path);
  request("/assets/a.js", { headers: { Authorization: "Bearer secret" } });
  request("/assets/a.js", { headers: { Range: "bytes=0-" } });
  request("/", { method: "POST" });
  expect(respondWith).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
  request("/assets/app-XY.js");
  expect(respondWith).toHaveBeenCalledOnce();
  const response = await respondWith.mock.calls[0][0];
  expect(await response.text()).toBe("static");
  expect(put).toHaveBeenCalledOnce();
});
