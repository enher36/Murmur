import { it, expect, vi, afterEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ProxyServers } from "@murmur/shared";

const state = vi.hoisted(() => ({ value: undefined as ProxyServers | undefined }));
vi.mock("../src/ui", async (original) => ({
  ...(await original<typeof import("../src/ui")>()),
  useData: () => ({ value: state.value, refresh: vi.fn() }),
}));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});
function storage() {
  const data = new Map([
    ["server", "https://first.example"],
    ["mode", "bearer"],
    ["murmur.session", "original"],
  ]);
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => data.set(k, v),
    removeItem: (k: string) => data.delete(k),
  });
  vi.stubGlobal("window", { dispatchEvent: vi.fn(), addEventListener: vi.fn() });
  return data;
}
const second = { id: "other", name: "second", url: "https://other.example/", mode: "bearer" as const };
it("migrates once and isolates credentials when switching, editing or deleting profiles", async () => {
  const data = storage();
  let profiles = await import("../src/servers");
  expect((await import("../src/auth")).savedToken()).toBe("original");
  profiles.saveProfile(second);
  profiles.activate(second.id);
  vi.resetModules();
  profiles = await import("../src/servers");
  const auth = await import("../src/auth");
  expect(auth.savedToken()).toBe("");
  auth.rememberToken("another", true);
  const client = await import("../src/api");
  expect(client.base).toBe("https://other.example");
  profiles.saveProfile({ ...second, name: "changed" });
  expect(auth.savedToken()).toBe("another");
  profiles.saveProfile({ ...second, url: "https://changed.example" });
  expect(auth.savedToken()).toBe("");
  auth.rememberToken("another", true);
  profiles.saveProfile({ ...second, mode: "cookie" });
  expect(auth.savedToken()).toBe("");
  profiles.saveProfile(second);
  auth.rememberToken("another", true);
  profiles.removeProfile(second.id);
  expect(data.has(auth.TOKEN_KEY)).toBe(false);
  expect(profiles.current().id).toBe("default");
  expect(data.has("murmur.session")).toBe(false);
  expect(data.get(profiles.tokenKey(profiles.current()))).toBe("original");
  expect(() => profiles.cleanUrl("https://a:b@host")).toThrow();
  expect(() => profiles.cleanUrl("https://host/?x")).toThrow();
});
it("ignores stale tab logins and unauthorized responses after an address change", async () => {
  storage();
  const old = await import("../src/auth");
  const oldClient = await import("../src/api");
  vi.resetModules();
  const profiles = await import("../src/servers");
  profiles.saveProfile({ ...profiles.current(), url: "https://new.example" });
  vi.resetModules();
  const fresh = await import("../src/auth");
  expect(fresh.savedToken()).toBe("");
  fresh.rememberToken("fresh", true);
  old.rememberToken("stale", true);
  expect(old.savedToken()).toBe("");
  vi.stubGlobal("fetch", async () => Response.json({ code: "UNAUTHORIZED" }, { status: 401 }));
  await expect(oldClient.api("/auth/me")).rejects.toMatchObject({ status: 401 });
  expect(fresh.savedToken()).toBe("fresh");
});
it("only probes on opt-in and chooses the fastest responsive server without using credentials", async () => {
  storage();
  const p = await import("../src/servers");
  p.saveProfile(second);
  p.saveProfile({ ...second, id: "fast", url: "https://fast.example" });
  let now = 0;
  vi.stubGlobal("performance", { now: () => now });
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    expect(init.credentials).toBe("omit");
    if (url.includes("first.")) throw TypeError("offline");
    await new Promise((r) => setTimeout(r, url.includes("fast.") ? 1 : 15));
    now += url.includes("fast.") ? 4 : 25;
    return Response.json(url.endsWith("health") ? { ok: true } : { needsSetup: false });
  });
  vi.stubGlobal("fetch", fetch);
  expect(await p.bestFallback()).toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
  p.setAuto(true);
  const picked = await p.bestFallback();
  expect(picked?.id).toBe("fast");
  expect(picked?.lastLatencyMs).not.toBeNull();
  expect(fetch).toHaveBeenCalledTimes(5);
  expect(p.current().lastLatencyMs).toBeNull();
});
it("preserves sibling tab changes and drops only corrupted server entries (P1-5)", async () => {
  const data = storage();
  const p = await import("../src/servers");
  // Simulate another tab adding a profile directly into localStorage
  const raw = JSON.parse(data.get("murmur.servers")!);
  raw.items.push({ id: "tab2", name: "Tab 2", url: "https://tab2.example", mode: "bearer" });
  raw.items.push({ id: "broken", name: "Bad", url: "https://user:pw@bad.example", mode: "bearer" });
  data.set("murmur.servers", JSON.stringify(raw));
  p.setAuto(true);
  const after = JSON.parse(data.get("murmur.servers")!);
  expect(after.items.map((x: { id: string }) => x.id)).toEqual(["default", "tab2"]);
  expect(after.autoSelect).toBe(true);
});
it("binds the desktop media proxy with the restored profile", async () => {
  storage();
  const invoke = vi.fn();
  vi.stubGlobal("window", {
    __TAURI_INTERNALS__: { invoke },
    dispatchEvent: vi.fn(),
    addEventListener: vi.fn(),
  });
  vi.stubGlobal("fetch", async (url: string) =>
    Response.json(url.endsWith("status") ? { needsSetup: false } : { id: "u" }),
  );
  const p = await import("../src/servers");
  p.saveProfile({
    ...p.current(),
    proxyMode: "custom",
    proxyUrl: "http://127.0.0.1:7890",
    mode: "cookie",
  });
  vi.resetModules();
  await (await import("../src/auth")).restoreSession();
  expect(invoke).toHaveBeenCalledWith("configure_server", {
    server: "https://first.example",
    token: "original",
    proxyMode: "custom",
    proxyUrl: "http://127.0.0.1:7890",
  });
});
it("renders proxy management and persists per-service rules through the preview API", async () => {
  const getItem = vi.fn(),
    setItem = vi.fn();
  vi.stubGlobal("localStorage", { getItem, setItem });
  vi.stubGlobal("location", { search: "?preview=1&scene=proxies" });
  const { createMock } = await import("../src/preview/mock");
  const { preview } = await import("../src/preview/options");
  vi.stubGlobal("fetch", createMock(preview!, vi.fn()));
  const { api } = await import("../src/api");
  const path = "/admin/proxies";
  const p = await api<{ id: string }>(path, "POST", {
    name: "test proxy",
    host: "localhost",
    protocol: "http",
    port: 88,
    password: "hidden",
    enabled: true,
  });
  state.value = await api<ProxyServers>(path);
  const { ProxyAdmin, saveRouting } = await import("../src/ProxyAdmin");
  const html = renderToStaticMarkup(<ProxyAdmin />);
  expect(html).toContain("test proxy");
  expect(html).toContain("保存规则");
  expect(JSON.stringify(state.value)).not.toContain("hidden");
  expect(html).not.toContain("<select");
  await saveRouting({ ...state.value.routing, cloud: p.id, bypassLocal: false });
  expect((await api<ProxyServers>(path)).routing).toMatchObject({ cloud: p.id, bypassLocal: false });
  await api(path + "/" + p.id, "DELETE");
  expect((await api<ProxyServers>(path)).routing.cloud).toBe("direct");
  expect(getItem).not.toHaveBeenCalled();
  expect(setItem).not.toHaveBeenCalled();
});
