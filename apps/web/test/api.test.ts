import { it, expect, afterEach, vi } from "vitest";
import { api, headers, session } from "../src/api";
afterEach(() => {
  session.csrfToken = session.token = "";
  vi.unstubAllGlobals();
});
it("写请求注入 CSRF 和带引号的版本号", async () => {
  session.csrfToken = "csrf";
  const fetch = vi.fn(
    async (_url: string, _options: RequestInit) => new Response(null, { status: 204 }),
  );
  vi.stubGlobal("fetch", fetch);
  await api("/me/playlists/id", "PATCH", { name: "test" }, 3);
  const h = fetch.mock.calls[0][1].headers as Headers;
  expect(h.get("if-match")).toBe('"3"');
  expect(h.get("x-csrf-token")).toBe("csrf");
  expect(headers("GET").has("x-csrf-token")).toBe(false);
  session.token = "secret";
  expect(headers("PUT").get("authorization")).toBe("Bearer secret");
  expect(headers("PUT").has("x-csrf-token")).toBe(false);
});
it("保留 409 返回的两种版本和云端位置", async () => {
  const details = { progress: { version: 4, positionMs: 7000 }, resume: { version: 6 } };
  vi.stubGlobal("fetch", async () =>
    Response.json({ code: "VERSION_CONFLICT", details }, { status: 409 }),
  );
  await expect(api("/me/progress/id", "PUT", {})).rejects.toMatchObject({
    status: 409,
    conflict: details,
  });
});
