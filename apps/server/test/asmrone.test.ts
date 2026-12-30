import { beforeAll, afterAll, it, expect } from "vitest";
import { createServer, type Server } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DiscoverDetail, DiscoverPage, buildOpenApiDocument } from "@murmur/shared";
import { bootstrap, loadConfig, scanLibrary, AsmrOneClient, openDatabase } from "../src/index.js";
import { migrations } from "../src/db/migrations.js";
import { AsmrOneScraper, workFields } from "../src/scraping/asmrone.js";
import { ScraperPipeline } from "../src/scraping/pipeline.js";
import { createHttpServer } from "../src/http/server.js";
import { SafeHttpClient } from "../src/security/ssrf.js";

const code = "RJ01714306",
  id = 1714306,
  lyrics = "[00:01.20]Hello",
  audio = "abcdef";
const work = {
  id,
  source_id: code.toLowerCase(),
  title: "Moon",
  vas: [{ name: "VA" }],
  circle: { name: "Studio" },
  tags: [{ name: "ASMR", i18n: { "zh-cn": { name: "耳语" } } }, "Sleep"],
  age_category_string: "r15",
  nsfw: true,
  has_subtitle: true,
  release: "2025-01-01",
  duration: 4,
};
let app: Awaited<ReturnType<typeof bootstrap>>,
  server: ReturnType<typeof createHttpServer>,
  root: string,
  remote: string,
  base: string,
  token: string;
const calls: string[] = [];
let expired = false;
let disconnected = false;
const mock = createServer((req, res) => {
  const path = req.url!;
  calls.push(path);
  const json = (value: unknown) => res.end(JSON.stringify(value));
  if (path.startsWith("/bad/")) {
    res.writeHead(503);
    return res.end();
  }
  if (path.startsWith("/rate/")) {
    res.writeHead(429);
    return res.end();
  }
  if (path.startsWith("/missing/")) {
    res.writeHead(404);
    return res.end();
  }
  if (path === "/api/workInfo/RJ243448") {
    res.writeHead(400);
    return res.end();
  }
  if (path === "/api/work/243448") return json({ id: 243448, title: "Legacy", tags: ["old"] });
  if (path.startsWith("/api/workInfo/")) return json(work);
  if (path.startsWith("/api/works?") || path.startsWith("/api/search/"))
    return json({ works: [work], pagination: { totalCount: 1 } });
  if (path === "/api/tracks/" + id + "?v=1")
    return json([
      {
        type: "folder",
        title: "WAV",
        children: [
          {
            type: "audio",
            title: "01.wav",
            hash: id + "/1",
            size: 6,
            duration: 4,
            mediaStreamUrl: remote + (expired ? "/expired" : "/audio"),
          },
          ...["01.lrc", "Tr2.lrc", "Tr3.lrc", "03 alternate.srt", "04.lrc", "05.lrc"].map(
            (title, i) => ({
              title,
              type: "text",
              hash: id + "/" + (i + 2),
              mediaDownloadUrl: remote + (i === 5 ? "/invalid" : "/lyrics"),
            }),
          ),
          { type: "other", title: "secret", hash: "other", mediaStreamUrl: remote + "/audio" },
        ],
      },
    ]);
  if (path === "/api/tracks/99?v=1")
    return json(
      ["slow", "gone", "parts"].map((hash) => ({
        type: "audio",
        title: hash + ".wav",
        hash,
        mediaStreamUrl: remote + "/" + hash,
      })),
    );
  if (path === "/slow") {
    res.on("close", () => {
      disconnected = true;
    });
    res.write("chunk");
    return;
  }
  if (path === "/gone") {
    res.writeHead(416, { "Content-Range": "bytes */5" });
    return res.end();
  }
  if (path === "/parts" && req.headers.range === "bytes=0-0,5-5") {
    res.writeHead(206, { "Content-Type": "multipart/byteranges; boundary=sep" });
    return res.end(
      "--sep\r\nContent-Range: bytes 0-0/6\r\n\r\na\r\n--sep\r\nContent-Range: bytes 5-5/6\r\n\r\nf\r\n--sep--\r\n",
    );
  }
  if (path === "/expired") {
    expired = false;
    res.writeHead(410);
    return res.end();
  }
  if (path === "/audio") {
    const m = req.headers.range?.match(/^bytes=(\d+)-(\d+)$/);
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Content-Type", "audio/wav");
    if (m) {
      res.writeHead(206, { "Content-Range": "bytes " + m[1] + "-" + m[2] + "/6" });
      return res.end(audio.slice(+m[1], +m[2] + 1));
    }
    res.setHeader("Content-Length", 6);
    return res.end(audio);
  }
  if (path === "/lyrics") return res.end(lyrics);
  if (path === "/invalid") return res.end("invalid");
  if (path.startsWith("/api/cover/")) {
    res.writeHead(200, {
      "Content-Type": path.includes("/0.") ? "text/html" : "image/jpeg",
      ETag: '"test"',
    });
    return res.end(Buffer.from("ffd8ff", "hex"));
  }
  res.writeHead(404);
  res.end();
});
async function listen(s: Server) {
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  return "http://127.0.0.1:" + (s.address() as { port: number }).port;
}
const prefix = "/api/v1/discover/asmrone/";
function get(path: string, method = "GET", range?: string) {
  return fetch(base + (path.startsWith("/") ? path : prefix + path), {
    method,
    headers: { authorization: "Bearer " + token, ...(range ? { range } : {}) },
  });
}
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "murmur-asmr-"));
  remote = await listen(mock);
  app = await bootstrap(
    loadConfig({
      MURMUR_DB: ":memory:",
      MURMUR_DATA_DIR: root,
      MURMUR_LOCAL_ROOTS: root,
      MURMUR_ASMRONE_BASE_URLS: remote + "/bad, " + remote,
      MURMUR_ALLOW_PRIVATE_HOSTS: new URL(remote).host,
    }),
  );
  const a = app.db.accounts;
  token = a.createSession(a.addUser("guest", "unused"), "test", Date.now() + 60000);
  server = createHttpServer(app);
  base = await listen(server.server);
});
afterAll(async () => {
  await server.close();
  mock.close();
  await rm(root, { recursive: true, force: true });
});
it("fails over on 503 and 429 but stops on 404 and keeps private hosts blocked", async () => {
  const s = new AsmrOneScraper(app.http, [remote + "/bad", remote + "/rate", remote]);
  expect(await s.scrape(code)).toMatchObject({
    code,
    confidence: 1,
    fields: { tags: ["耳语", "Sleep"], rating: "R15" },
  });
  expect(calls.slice(-3)).toEqual(["/bad", "/rate", ""].map((p) => p + "/api/workInfo/" + code));
  const client = new AsmrOneClient(app.http, [remote + "/missing", remote]);
  await expect(client.workInfo(code)).rejects.toMatchObject({ status: 404 });
  expect(calls.at(-1)).toContain("/missing/");
  const blocked = new AsmrOneClient(new SafeHttpClient(), remote);
  await expect(blocked.workInfo(code)).rejects.toThrow("SSRF_BLOCKED");
  await expect(blocked.openMediaStream(remote + "/audio")).rejects.toThrow("SSRF_BLOCKED");
});
it("supports legacy metadata, source_id precedence and all age categories", async () => {
  const scraper = new AsmrOneScraper(app.http, remote);
  expect(await scraper.scrape("RJ243448")).toMatchObject({
    code: "RJ243448",
    confidence: 1,
    fields: { tags: ["old"] },
  });
  expect(await scraper.scrape("RJ123456")).toMatchObject({ code, confidence: 0.6 });
  expect(
    ["general", "r15", "adult", undefined].map(
      (age_category_string) => workFields({ ...work, age_category_string }).rating,
    ),
  ).toEqual(["全年龄", "R15", "R18", "R18"]);
  expect(
    workFields({ ...work, age_category_string: undefined, nsfw: false, rating: "custom" }).rating,
  ).toBe("custom");
});
it("creates a bounded query source through the admin API", async () => {
  const a = app.db.accounts,
    admin = a.createSession(a.addUser("admin", "unused", "admin"), "test", Date.now() + 60000);
  expect(await (await get("/api/v1/discover/sources")).json()).toEqual({hasConfigured:false,items:[]});
  const create = (maxWorks: number) =>
    fetch(base + "/api/v1/sources", {
      method: "POST",
      headers: { authorization: "Bearer " + admin, "content-type": "application/json" },
      body: JSON.stringify({
        kind: "asmrone",
        name: "VA",
        root: "",
        delivery: "proxy",
        config: { baseUrls: [remote], query: "$va:Voice$", subtitleOnly: true, maxWorks },
      }),
    });
  expect((await create(101)).status).toBe(400);
  const response = await create(1);
  expect(response.status).toBe(201);
  const data = (await response.json()) as { id: string };
  expect(data).toMatchObject({
    kind: "asmrone",
    config: { subtitleOnly: true, maxWorks: 1, autoScrape: true },
  });
  const p = await app.provider(data.id);
  expect((await p.list("")).items).toHaveLength(1);
  expect(calls.at(-1)).toContain("/api/search/%24va%3AVoice%24?page=1&pageSize=1&subtitle=1");
  expect(await (await get("/api/v1/discover/sources")).json()).toEqual({
    hasConfigured:true,items:[{id:data.id,name:"VA",mirrorCount:1,subtitleOnly:true}],
  });
  const start = calls.length;
  const list = DiscoverPage.parse(await (await get("works?sourceId="+data.id)).json());
  expect(calls.slice(start)).toHaveLength(1);
  expect(list.items[0].coverPath).toContain("?sourceId="+data.id);
  const detail = DiscoverDetail.parse(await (await get("works/"+code+"?sourceId="+data.id)).json());
  expect(detail.tracks[0].children[0].streamPath).toContain("&sourceId="+data.id);
  expect(detail.tracks[0].children[1].subtitlePath).toContain("&sourceId="+data.id);
  expect((await get("works?sourceId=missing")).status).toBe(404);
  const toggle = async (enabled:boolean) => {
    const result = await fetch(base+"/api/v1/sources/"+data.id,{
      method:"PATCH",headers:{authorization:"Bearer "+admin,"content-type":"application/json"},
      body:JSON.stringify({enabled}),
    });
    expect(await result.json()).toMatchObject({enabled,workCount:0});
  };
  await toggle(false);
  expect(await (await get("/api/v1/discover/sources")).json()).toEqual({hasConfigured:true,items:[]});
  for (const path of ["works","works?sourceId="+data.id]) {
    const disabled=await get(path);
    expect(disabled.status).toBe(503);
    expect(await disabled.text()).toContain("SOURCE_DISABLED");
  }
  await toggle(true);
  const edited = await fetch(base + "/api/v1/sources/" + data.id, {
    method: "PATCH",
    headers: { authorization: "Bearer " + admin, "content-type": "application/json" },
    body: JSON.stringify({ clearOptions: ["query", "baseUrls"], config: { codes: [code] } }),
  });
  expect(edited.status).toBe(200);
  const { config } = await edited.json() as { config: Record<string, unknown> };
  expect(config).toMatchObject({ codes: [code], maxWorks: 1 });
  expect(config).not.toHaveProperty("query");
  expect(config).not.toHaveProperty("baseUrls");
});
it("lists, scans and refreshes expired signed URLs once while preserving Range", async () => {
  const source = app.db.sources.create({
    kind: "asmrone",
    name: "Cloud",
    root: "",
    delivery: "proxy",
    config: { codes: [code], baseUrls: [remote] },
  });
  const p = await app.provider(source);
  expect(await p.probe()).toMatchObject({ range: true });
  const album = (await p.list("")).items[0];
  expect(album.name).toBe("[" + code + "] Moon");
  const folder = (await p.list(album.key)).items[0];
  const file = (await p.list(folder.key)).items[0];
  expect(await p.stat(file.key)).toMatchObject({ size: 6, durationMs: 4000 });
  expired = true;
  expect((await scanLibrary(app.db.library, source, p)).added).toBe(1);
  const accounts=app.db.accounts;
  const admin=accounts.createSession(accounts.addUser("counts","unused","admin"),"test",Date.now()+60000);
  const view=await fetch(base+"/api/v1/sources/"+source,{headers:{authorization:"Bearer "+admin}});
  expect(await view.json()).toMatchObject({workCount:1});
  const track = app.db.library.tracks(String(app.db.library.works(source)[0].id))[0];
  expect(app.db.library.subtitles(String(track.id))).toHaveLength(1);
  const r = await p.openRead(file.key, { range: { start: 1, end: 3 } });
  expect(r.status).toBe(206);
  let body = "";
  for await (const chunk of r.stream) body += chunk;
  expect(body).toBe("bcd");
  expect(calls.slice(-3)).toEqual(["/expired", "/api/tracks/" + id + "?v=1", "/audio"]);
});
it("stores only safe review candidates when there is no code", async () => {
  const dir = join(root, "titles");
  await mkdir(dir);
  await writeFile(join(dir, "track.wav"), audio);
  await writeFile(join(dir, "info.nfo"), "title=Moon Extended\ncircle=Studio");
  const source = app.db.sources.create({
    kind: "local",
    name: "Titles",
    root: dir,
    delivery: "proxy",
    config: { titleSearch: true },
  });
  const { library, metadata } = app.db;
  await scanLibrary(library, source, await app.provider(source));
  const key = String(library.works(source)[0].id);
  const job = server.admin.queue.enqueue(key);
  server.admin.queue.tick();
  await expect.poll(() => metadata.job(String(job.id))?.state).toBe("needs_review");
  const candidates = JSON.parse(String(metadata.job(String(job.id))?.candidates_json));
  expect(candidates).toMatchObject([{ confidence: 0.8, code }]);
  expect(library.work(key)).toMatchObject({ title: "Moon Extended", external_code: null });
  expect((await new AsmrOneScraper(app.http, remote).searchByTitle("Moon"))[0].confidence).toBe(
    0.6,
  );
});
it("caches exact and unique ordinal cues, skips ambiguity, invalid cues and local files, survives rescan", async () => {
  const dir = join(root, code),
    album = join(dir, code);
  await mkdir(album, { recursive: true });
  for (const name of ["01", "02 extra", "03", "04", "05"])
    await writeFile(join(album, name + ".wav"), audio);
  await writeFile(join(album, "04.lrc"), "[00:00]local");
  const source = app.db.sources.create({
    kind: "local",
    name: "Disk",
    root: dir,
    delivery: "proxy",
    config: {},
  });
  const l = app.db.library,
    p = await app.provider(source);
  await scanLibrary(l, source, p);
  const key = String(l.works(source)[0].id);
  const before = calls.filter((s) => s.includes("/api/tracks/")).length;
  await new ScraperPipeline(app).run(key, {
    providers: ["asmrone"],
    fields: ["title"],
    subtitles: false,
  });
  expect(calls.filter((s) => s.includes("/api/tracks/"))).toHaveLength(before);
  await new ScraperPipeline(app).run(key, { providers: ["asmrone"], fields: ["title"] });
  await scanLibrary(l, source, p);
  const subs = l
    .tracks(key)
    .map((t) => l.subtitles(String(t.id)).filter((s) => s.state === "available"));
  expect(subs.map((s) => s.length)).toEqual([1, 1, 0, 1, 0]);
  expect(subs[3][0].cache_hash).toBeNull();
  const hash = createHash("sha256").update(lyrics).digest("hex");
  expect(subs[0][0]).toMatchObject({ file_key: "asmrone:" + hash, cache_hash: hash });
  expect(
    await readFile(join(root, "subtitles", hash.slice(0, 2), hash.slice(2, 4), hash), "utf8"),
  ).toBe(lyrics);
  const count = calls.length;
  expect(await (await get("/api/v1/subtitles/" + subs[0][0].id + "/cues")).json()).toMatchObject({
    offsetMs: 0,
    cues: [{ text: "Hello", startMs: 1200 }],
  });
  expect(calls).toHaveLength(count);
});
it("authenticates discovery and exposes only server paths, including slash hashes", async () => {
  expect((await fetch(base + prefix + "works")).status).toBe(401);
  const list = DiscoverPage.parse(await (await get("works")).json());
  expect(list.items[0]).toMatchObject({
    code,
    tags: ["耳语", "Sleep"],
    rating: "R15",
    circle: "Studio",
    hasSubtitle: true,
  });
  expect((await get("works?q=A%2FB&subtitle=1&pageSize=5")).status).toBe(200);
  expect(calls.at(-1)).toBe(
    "/api/search/A%2FB?page=1&pageSize=5&order=dl_count&sort=desc&subtitle=1",
  );
  const raw = await (await get("works/" + code)).json();
  expect(JSON.stringify(raw)).not.toContain(remote);
  const detail = DiscoverDetail.parse(raw);
  const [a, b] = detail.tracks[0].children;
  expect(a.streamPath).toContain("%2F");
  const cover = await get(detail.coverPath);
  expect(cover.headers.get("etag")).toBe('"test"');
  expect(cover.headers.get("content-type")).toBe("image/jpeg");
  expect((await get(detail.coverPath, "HEAD")).status).toBe(200);
  expect((await get("cover/0")).status).toBe(502);
  const part = await get(a.streamPath!, "GET", "bytes=1-3");
  expect(part.status).toBe(206);
  expect(part.headers.get("content-range")).toBe("bytes 1-3/6");
  expect(await part.text()).toBe("bcd");
  expect(await (await get(a.streamPath!, "GET", "bytes=-2")).text()).toBe("ef");
  expect((await get(a.streamPath!, "HEAD")).headers.get("content-length")).toBe("6");
  const invalid = await get(a.streamPath!, "GET", "bytes=6-");
  expect(invalid.status).toBe(416);
  expect(invalid.headers.get("content-range")).toBe("bytes */6");
  expect(await (await get(b.subtitlePath!)).json()).toMatchObject({
    lang: null,
    offsetMs: 0,
    cues: [{ text: "Hello" }],
  });
  expect(JSON.stringify(buildOpenApiDocument().components.schemas.DiscoverNode)).toContain(
    "#/components/schemas/DiscoverNode",
  );
  expect(buildOpenApiDocument().paths["/discover/asmrone/stream"]).toHaveProperty("head");
});
it("propagates cancellation, upstream 416 and multipart ranges", async () => {
  const stream = "stream?workId=99&hash=";
  const gone = await get(stream + "gone", "GET", "bytes=7-");
  expect(gone.status).toBe(416);
  expect(gone.headers.get("content-range")).toBe("bytes */5");
  const parts = await get(stream + "parts", "GET", "bytes=0-0,5-5");
  expect(parts.status).toBe(206);
  expect(parts.headers.get("content-type")).toBe("multipart/byteranges; boundary=sep");
  expect(await parts.text()).toContain("--sep--");
  const reader = (await get(stream + "slow")).body!.getReader();
  expect((await reader.read()).done).toBe(false);
  await reader.cancel();
  await expect.poll(() => disconnected).toBe(true);
});
it("blocks arbitrary targets, invalid selectors and wrong node types", async () => {
  for (const path of [
    "works?pageSize=41",
    "works/AB1",
    "cover/abc",
    "stream?workId=a&hash=1",
    "stream?workId=1&hash=..",
    "subtitle?workId=1&hash=http://localhost",
    "stream?workId=1&hash=1&url=http://localhost",
  ])
    expect((await get(path)).status).toBe(400);
  for (const path of [
    "stream?workId=" + id + "&hash=other",
    "subtitle?workId=" + id + "&hash=" + id + "/1",
  ])
    expect((await get(path)).status).toBe(404);
});
it("upgrades populated v2 subtitles without changing offsets or local paths", async () => {
  const file = join(root, "v2.sqlite"),
    db = new DatabaseSync(file);
  db.exec(
    migrations.slice(0, 2).join(";") +
      ";pragma user_version=2;" +
      "insert into sources(id,kind,name,root,config_json,enabled,delivery) values('s','local','Disk','','{}',1,'proxy');" +
      "insert into works(id,source_id,root_key,title,confidence,state,seen_generation) values('w','s','','Old',0,'available',1);" +
      "insert into tracks(id,work_id,file_key,title,disc_no,sort_no,mime,size_bytes,state,seen_generation) values('t','w','01.wav','01',1,1,'audio/wav',1,'available',1);" +
      "insert into subtitles(id,track_id,file_key,format,offset_ms,seen_generation,state) values('x','t','01.lrc','lrc',125,1,'available');",
  );
  db.close();
  const upgraded = await openDatabase(file);
  try {
    expect(upgraded.library.subtitle("x")).toMatchObject({
      file_key: "01.lrc",
      cache_hash: null,
      offset_ms: 125,
    });
  } finally {
    upgraded.close();
  }
});
