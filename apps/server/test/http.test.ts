import { Readable } from "node:stream";
import type { IncomingMessage } from "node:http";
import { z } from "zod";
import { beforeAll, afterAll, it, expect, vi } from "vitest";
import { createServer, type Server } from "node:http";
import { once } from "node:events";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { bootstrap, loadConfig } from "../src/index.js";
import { createHttpServer } from "../src/http/server.js";
import { Work, ProgressResult } from "@murmur/shared";
import { setTimeout as delay } from "node:timers/promises";
async function listen(s: Server) {
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  return "http://127.0.0.1:" + (s.address() as { port: number }).port;
}
let app: Awaited<ReturnType<typeof bootstrap>>;
let root: string,
  base: string,
  remote: string,
  server: ReturnType<typeof createHttpServer>,
  admin: string,
  other: string,
  work: Work,
  track: string;
const audio = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256)),
  png = Buffer.from("89504e470d0a1a0a", "hex");
const upstream = createServer((req, res) => {
  const file = { name: "remote.wav", is_dir: false, size: 1000, raw_url: remote + "/bytes" };
  if (req.url === "/bytes") {
    res.end(audio);
    return;
  }
  res.end(
    JSON.stringify({
      code: 200,
      data: req.url === "/api/fs/list" ? { content: [file], total: 1 } : file,
    }),
  );
});
function request(
  path: string,
  method = "GET",
  body?: unknown,
  token = admin,
  headers: Record<string, string> = {},
) {
  return fetch(base + "/api/v1/" + path, {
    method,
    headers: { ...(token ? { authorization: "Bearer " + token } : {}), ...headers },
    body: JSON.stringify(body),
  });
}
async function api(
  path: string,
  method = "GET",
  body?: unknown,
  token = admin,
  status = 200,
  headers?: Record<string, string>,
) {
  const r = await request(path, method, body, token, headers),
    v = r.status === 204 ? null : await r.json();
  expect(r.status, path + " " + JSON.stringify(v)).toBe(status);
  return v;
}
async function wait(path: string) {
  for (let i = 0; i < 100; i++) {
    const v = await api(path);
    if (!["running", "queued"].includes(v.state)) return v;
    await delay(25);
  }
  throw Error("timeout");
}
const login = { login: "admin", password: "secret", deviceId: "pc" };
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "murmur-api-"));
  const album = join(root, "RJ123456 sample");
  await mkdir(album);
  await writeFile(join(album, "01.wav"), audio);
  await writeFile(join(album, "01.ja.lrc"), "[00:01.00]Hello");
  await writeFile(join(album, "FoLdEr.PNG"), png);
  await writeFile(join(album, "info.nfo"), "title=Sound\ncircle=Studio\nva=Voice\ntags=Sleep,ASMR");
  await writeFile(join(root, "index.html"), "SPA");
  remote = await listen(upstream);
  app = await bootstrap(
    loadConfig({
      MURMUR_CORS_ORIGINS: "http://tauri.localhost, tauri://localhost",
      MURMUR_DB: ":memory:",
      MURMUR_DATA_DIR: root,
      MURMUR_WEB_DIST: root,
      MURMUR_LOCAL_ROOTS: root,
      MURMUR_ALLOW_PRIVATE_HOSTS: new URL(remote).host,
    }),
  );
  server = createHttpServer(app);
  base = await listen(server.server);
  expect(await api("auth/status")).toEqual({ needsSetup: true, registrationMode: "closed", singleUserMode: false });
  await api("auth/setup", "POST", login, "", 201);
  app.db.accounts.addUser("guest", String(app.db.accounts.user("admin")!.password_hash));
  admin = (await api("auth/login", "POST", login)).token;
  other = (await api("auth/login", "POST", { ...login, login: "guest" })).token;
  const src = await api(
    "sources",
    "POST",
    {
      kind: "local",
      root,
      name: "Disk",
      config: { online: false, autoScrape: true },
      delivery: "proxy",
    },
    admin,
    201,
  );
  expect(src.root).toBeUndefined();
  await api("sources/" + src.id + "/probe", "POST");
  const entries = await api("sources/" + src.id + "/entries");
  const key = entries.items.find((x: { directory: boolean }) => x.directory).key;
  expect((await api("sources/" + src.id + "/entries?parent=" + key)).items.length).toBeGreaterThan(0);
  await api("sources/" + src.id + "/entries?parent=invalid", "GET", undefined, admin, 400);

  const scan = await api("sources/" + src.id + "/scans", "POST", {}, admin, 202);
  expect((await wait("scans/" + scan.id)).state).toBe("succeeded");
  const job = (await api("scrape-jobs")).items[0];
  expect((await wait("scrape-jobs/" + job.id)).state).toBe("succeeded");
  work = Work.parse(await api("works/" + job.workId));
  track = work.tracks![0].id;
}, 15000);
afterAll(async () => {
  await server?.close();
  upstream.close();
  await rm(root, { recursive: true, force: true });
});
it("protects setup, roles, cookies, CSRF and session revocation", async () => {
  await api("auth/setup", "POST", login, "", 409);
  expect((await api("auth/me")).role).toBe("admin");
  await api("sources", "GET", undefined, other, 403);
  await api("works", "GET", undefined, "", 401);
  const r = await request("auth/login", "POST", login, "", { origin: base }),
    cookie = r.headers.get("set-cookie")!;
  expect(cookie).toContain("HttpOnly; SameSite=Lax");
  const headers = { cookie: cookie.split(";")[0], origin: base };
  await api("auth/logout", "POST", {}, "", 403, headers);
  await api("auth/logout", "POST", {}, "", 204, {
    ...headers,
    "x-csrf-token": (await r.json()).csrfToken,
  });
  await api("auth/me", "GET", undefined, "", 401, headers);
  expect(await (await fetch(base + "/library")).text()).toBe("SPA");
  expect((await api("openapi.json")).paths["/scrape-jobs"]).toBeDefined();
});
it("filters library, caches cover, parses subtitles and preserves manual locks", async () => {
  expect(work.title).toBe("Sound");
  const path = "works/" + work.id;
  const q = new URLSearchParams({
    q: "sound",
    tagId: work.tags[0].id,
    vaId: work.vas[0].id,
    circleId: work.circles[0].id,
    sourceId: work.sourceId,
  });
  expect((await api("works?" + q)).items).toHaveLength(1);
  const r = await request(path + "/cover");
  expect(Buffer.from(await r.arrayBuffer())).toEqual(png);
  expect(
    (
      await request(path + "/cover", "GET", undefined, admin, {
        "if-none-match": r.headers.get("etag")!,
      })
    ).status,
  ).toBe(304);
  expect((await api("subtitles/" + work.tracks![0].subtitles[0].id + "/cues")).cues[0].text).toBe(
    "Hello",
  );
  await api(path + "/metadata", "PATCH", {
    fields: { title: "Locked" },
    lockedFields: ["title"],
    revision: work.revision,
  });
  const j = await api(path + "/scrape", "POST", {}, admin, 202);
  expect((await wait("scrape-jobs/" + j.id)).state).toBe("succeeded");
  expect((await api(path)).title).toBe("Locked");
  expect((await api(path)).lockedFields).toEqual(["title"]);
  const names = await api("work-sources", "GET", undefined, other);
  expect(names.items).toContainEqual({id:work.sourceId,name:expect.any(String)});
  expect((await api("works?sort=added")).items[0].id).toBe(work.id);
});
it("probes and scans OpenList, handles ignored range and persists uncertain candidates", async () => {
  const s = await api(
    "sources",
    "POST",
    { name: "NAS", kind: "openlist", root: "/", config: { url: remote }, delivery: "auto" },
    admin,
    201,
  );
  await api("sources/" + s.id + "/probe", "POST");
  const task = await api("sources/" + s.id + "/scans", "POST", { mode: "incremental" }, admin, 202);
  expect((await wait("scans/" + task.id)).state).toBe("succeeded");
  const id = (await api("works?sourceId=" + s.id)).items[0].id;
  const j = await api("works/" + id + "/scrape", "POST", {}, admin, 202);
  expect(await wait("scrape-jobs/" + j.id)).toMatchObject({
    state: "needs_review",
    candidates: [{ confidence: 0.6 }],
  });
  const detail = await api("works/" + id);
  const review = {reviewJobId:j.id,revision:detail.revision,fields:{title:"Reviewed"},lockedFields:[]};
  const patch = "works/" + id + "/metadata";
  const accepted = await api(patch, "PATCH", review);
  expect(accepted.title).toBe("Reviewed");
  expect((await api("scrape-jobs/" + j.id)).state).toBe("succeeded");
  await api(patch, "PATCH", {...review,revision:accepted.revision,fields:{title:"Stale"}},admin,409);
  expect((await api("works/" + id)).title).toBe("Reviewed");
  const t = detail.tracks[0];
  const r = await request("tracks/" + t.id + "/stream", "GET", undefined, admin, { range: "bytes=1-2" });
  expect(r.status).toBe(200);
  expect((await r.arrayBuffer()).byteLength).toBe(1000);
});
it.each([
  ["0-0", 206, 0, 1],
  ["-100", 206, 900, 100],
  ["500-", 206, 500, 500],
  ["990-1100", 206, 990, 10],
  ["1000-", 416, 0, 0],
  ["-0", 416, 0, 0],
  ["bad", 200, 0, 1000],
  ["0-2,5-6", 200, 0, 1000],
] as const)("serves bytes=%s", async (spec, status, start, n) => {
  const r = await request("tracks/" + track + "/stream", "GET", undefined, admin, {
    range: "bytes=" + spec,
  });
  expect(r.status).toBe(status);
  if (status === 416) {
    expect(r.headers.get("content-range")).toBe("bytes */1000");
    return;
  }
  if (status === 206)
    expect(r.headers.get("content-range")).toBe("bytes " + start + "-" + (start + n - 1) + "/1000");
  expect(Buffer.from(await r.arrayBuffer())).toEqual(audio.subarray(start, start + n));
});
it("ignores Range for HEAD and If-Range mismatch", async () => {
  for (const method of ["HEAD", "GET"]) {
    const r = await request("tracks/" + track + "/stream", method, undefined, admin, {
      range: "bytes=0-0",
      ...(method === "GET" ? { "if-range": '"old"' } : {}),
    });
    expect(r.status).toBe(200);
    expect(r.headers.get("content-length")).toBe("1000");
    expect((await r.arrayBuffer()).byteLength).toBe(method === "HEAD" ? 0 : 1000);
  }
});
it("checks both versions, favorite ownership, playlist isolation and ETags", async () => {
  const device = (await api("auth/login", "POST", { ...login, deviceId: "phone" })).token;
  const input = { positionMs: 123, completed: false, trackVersion: 0, resumeVersion: 0 },
    path = "me/progress/" + track;
  const saved = ProgressResult.parse(await api(path, "PUT", input));
  expect((await api(path, "PUT", input, device, 409)).details).toEqual(saved);
  await api("me/favorites/" + work.id, "PUT", {}, admin, 204);
  expect((await api("me/favorites", "GET", undefined, other)).items).toEqual([]);
  expect((await api("works?favorite=true")).items).toHaveLength(1);
  const list = await api("me/playlists", "POST", { name: "Sleep" }, admin, 201),
    url = "me/playlists/" + list.id;
  await api(url, "GET", undefined, other, 404);
  await api(url + "/items", "POST", { trackId: track }, admin, 412);
  const r = await request(url + "/items", "POST", { trackId: track }, admin, { "if-match": '"1"' });
  expect(r.headers.get("etag")).toBe('"2"');
  const item = (await r.json()).items[0];
  expect(item).toMatchObject({workId:work.id,title:work.tracks![0].title});
  await api(url + "/order", "PUT", { itemIds: [item.id] }, admin, 200, { "if-match": '"2"' });
  await api(url + "/items/" + item.id, "DELETE", {}, admin, 200, { "if-match": '"3"' });
  await api("auth/logout", "POST", {}, device, 204);
  await api("auth/me", "GET", undefined, device, 401);
});
it("redirects only approved short-lived direct links and aborts upstream on disconnect", async () => {
  const cap = { range: true, stableIds: true, directLink: true, requiresHeaders: false };
  const file = { key: "test.wav", name: "test.wav", directory: false, size: 1000, etag: '"version"' };
  let aborted = false,
    privateHeader = false;
  const link = "https://cdn.example/audio?sign=temporary";
  app.registry.register("test", z.object({}), cap, () => ({
    probe: async () => cap,
    list: async () => ({ items: [file] }),
    stat: async () => file,
    resolveLink: async () => ({
      url: link,
      exposable: true,
      headers: privateHeader ? { authorization: "secret" } : ({} as Record<string, string>),
      expiresAt: Date.now() + 60000,
    }),
    openRead: async (_, options) => {
      const stream = new Readable({ read() {} });
      options?.signal?.addEventListener("abort", () => {
        aborted = true;
        stream.destroy();
      });
      stream.push(audio.subarray(0, 10));
      return { status: 200, stream, headers: { "content-length": "1000" } };
    },
    dispose() {},
  }));
  const src = await api(
    "sources",
    "POST",
    { kind: "test", root: "", name: "CDN", delivery: "auto", config: { directHosts: ["cdn.example"] } },
    admin,
    201,
  );
  const scan = await api("sources/" + src.id + "/scans", "POST", {}, admin, 202);
  await wait("scans/" + scan.id);
  const id = (await api("works?sourceId=" + src.id)).items[0].id;
  const tid = (await api("works/" + id)).tracks[0].id;
  const path = base + "/api/v1/tracks/" + tid + "/stream?delivery=auto";
  const spy = vi.spyOn(app.http, "request").mockResolvedValue({
    statusCode: 200,
    headers: { "accept-ranges": "bytes", "access-control-allow-origin": "*" },
    destroy() {},
  } as unknown as IncomingMessage);
  try {
    const opts = { redirect: "manual" as const, headers: { authorization: "Bearer " + admin } };
    const r = await fetch(path, opts);
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe(link);
    expect(r.headers.get("referrer-policy")).toBe("no-referrer");
    privateHeader = true;
    const cancel = new AbortController();
    const proxy = await fetch(path, { ...opts, signal: cancel.signal });
    expect(proxy.status).toBe(200);
    cancel.abort();
    await vi.waitFor(() => expect(aborted).toBe(true));
    expect(spy).toHaveBeenCalledTimes(1);
  } finally {
    spy.mockRestore();
  }
});

it("limits preflight and cross-origin writes to explicit Bearer clients", async () => {
  const origin = "tauri://localhost";
  const pre = await request("auth/login", "OPTIONS", undefined, "", {
    origin, "Access-Control-Request-Method": "POST",
  });
  expect(pre.status).toBe(204);
  expect(pre.headers.get("vary")).toBe("Origin");
  expect(pre.headers.get("access-control-allow-origin")).toBe(origin);
  expect(pre.headers.get("access-control-allow-headers")).toContain("If-Range");
  expect(pre.headers.has("access-control-allow-credentials")).toBe(false);
  for (const bad of ["http://tauri.localhost.evil", "null"]) {
    const res = await request("health", "OPTIONS", undefined, "", { origin: bad });
    expect(res.status).toBe(403);
    expect(res.headers.has("access-control-allow-origin")).toBe(false);
    await api("auth/logout", "POST", undefined, admin, 403, { origin: bad });
  }
  await api("auth/login", "POST", { ...login, mode: "cookie" }, "", 403, { origin });
  const { token } = await api("auth/login", "POST",
    { ...login, deviceId: "desktop", mode: "bearer" }, "", 200, { origin });
  await api("auth/logout", "POST", undefined, token, 204, { origin });
});

it("limits Range and HEAD tickets to one resource and one live session", async () => {
  const token = (await api("auth/login", "POST", { ...login, deviceId: "mobile" })).token;
  const target = "tracks/" + track + "/stream?delivery=proxy";
  const path = "/api/v1/" + target;
  const { ticket, expiresAt } = await api("media/ticket", "POST", { path }, token);
  expect(expiresAt).toBeGreaterThan(Date.now() + 290_000);
  const read = (resource: string, method = "GET") =>
    request(resource + (resource.includes("?") ? "&" : "?") + "ticket=" + ticket,
      method, undefined, "", { range: "bytes=1-2" });
  const r = await read(target);
  expect(r.status).toBe(206);
  expect(Buffer.from(await r.arrayBuffer())).toEqual(audio.subarray(1, 3));
  expect((await read(target, "HEAD")).ok).toBe(true);
  for (const other of ["tracks/other/stream?delivery=proxy", target.split("?")[0]!, "auth/me", "health", target + "&ticket=x"])
    expect((await read(other)).status).toBe(401);
  expect((await read(target, "POST")).status).toBe(401);
  const clock = vi.spyOn(Date, "now").mockReturnValue(expiresAt);
  try {
    expect((await read(target)).status).toBe(401);
  } finally {
    clock.mockRestore();
  }
  expect((await read(target, "HEAD")).ok).toBe(true);
  await api("auth/logout", "POST", undefined, token, 204);
  expect((await read(target)).status).toBe(401);
});

it("accepts only canonical media ticket paths", async () => {
  for (const route of ["tracks/x/stream", "works/x/cover", "discover/asmrone/cover/123",
    "discover/asmrone/cover/123?sourceId=a-b",
    "discover/asmrone/stream?workId=12&hash=a%2Fb&sourceId=a-b",
    "discover/asmrone/stream?workId=12&hash=a%2Fb"])
    await api("media/ticket", "POST", { path: "/api/v1/" + route });
  for (const route of ["auth/me", "tracks/../stream", "works/%2e%2e/cover", "tracks/x/stream?delivery=auto",
    "discover/asmrone/cover/x", "discover/asmrone/stream?workId=12&hash=x&extra=y"])
    expect((await request("media/ticket", "POST", { path: "/api/v1/" + route })).status).toBe(400);
});
