import { afterEach, expect, it, vi } from "vitest";
import { media, session } from "../src/api";
import { clearDesktop, configureDesktop } from "../src/desktop";

afterEach(() => {
  session.token = "";
  vi.unstubAllGlobals();
});

const path = "/tracks/abc/stream?delivery=proxy";
const signal = new AbortController().signal;

it("uses loopback tickets for desktop audio and covers without fetching blobs", async () => {
  const address = "http://127.0.0.1:4444/media?ticket=" + "a".repeat(32);
  const invoke = vi.fn().mockResolvedValue(address);
  const fetch = vi.fn();
  vi.stubGlobal("window", { __TAURI_INTERNALS__: { invoke } });
  vi.stubGlobal("fetch", fetch);
  session.token = "secret";
  await configureDesktop("https://example.org", session.token);
  for (const route of [path, "/works/abc/cover"]) {
    expect(await media(route, signal)).toBe(address);
    expect(invoke).toHaveBeenLastCalledWith("issue_media_ticket", { relativePath: "/api/v1" + route });
  }
  invoke.mockRejectedValueOnce(Error("offline"));
  await expect(media(path, signal)).rejects.toThrow("offline");
  expect(fetch).not.toHaveBeenCalled();
  await clearDesktop();
  expect(invoke).toHaveBeenLastCalledWith("clear_server_config");
});

it("keeps browser cookie URLs and Bearer blob fallback", async () => {
  vi.stubGlobal("location", { href: "https://example.org/" });
  expect(await media(path, signal)).toBe("https://example.org/api/v1" + path);
  session.token = "secret";
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("audio")));
  const src = await media(path, signal);
  expect(src.startsWith("blob:")).toBe(true);
  URL.revokeObjectURL(src);
});
