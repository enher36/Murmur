import { expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, writeFile, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { migrations } from "../src/db/migrations.js";
import { bootstrap, loadConfig, openDatabase, scanLibrary, StorageError } from "../src/index.js";
import { SafeHttpClient } from "../src/security/ssrf.js";
import { DLsiteScraper } from "../src/scraping/dlsite.js";
import { AsmrOneScraper } from "../src/scraping/asmrone.js";
import { CoverCache } from "../src/scraping/cover-cache.js";
import { ScraperPipeline, ScrapeQueue } from "../src/scraping/pipeline.js";
import { parseNfo, embedded } from "../src/scraping/local-parser.js";
const temp = () => mkdtemp(join(tmpdir(), "murmur-scrape-"));
it("migrates populated v1 jobs with active lease and retry uniqueness", async () => {
  const dir = await temp(),
    file = join(dir, "old.db");
  try {
    const db = new DatabaseSync(file);
    db.exec(
      migrations[0] +
        ";pragma user_version=1;" +
        "insert into sources(id,kind,name,root,config_json,enabled,delivery) values('s','local','Disk','','{}',1,'proxy');" +
        "insert into works(id,source_id,root_key,title,confidence,state,seen_generation) values('w','s','','Old',0,'available',1);" +
        "insert into scrape_jobs(id,work_id,policy_json,state,lease_token,lease_until,attempts,next_run_at,created_at) values('j','w','{}','running','lease',9999999999999,1,0,0);",
    );
    db.close();
    const v2 = await openDatabase(file);
    try {
      expect(v2.metadata.job("j")).toMatchObject({
        state: "running",
        attempts: 1,
        candidates_json: "[]",
      });
      v2.metadata.settle("j", "lease", "RATE_LIMITED", Date.now() + 60000);
      expect(v2.metadata.enqueue("w", {})).toMatchObject({ id: "j", state: "retry_wait" });
      expect(v2.metadata.claim()).toBeUndefined();
      v2.metadata.cancel("j");
      expect(v2.metadata.job("j")?.state).toBe("cancelled");
    } finally {
      v2.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
it("parses XML, key value, ID3v2 APIC and FLAC comments", () => {
  expect(
    parseNfo(
      "<work><title>Album</title><va>Actor</va><tags><tag>A</tag><tag>B</tag></tags><releaseDate>2024/2/2</releaseDate></work>\nrating=R18",
    ),
  ).toMatchObject({
    title: "Album",
    vas: ["Actor"],
    tags: ["A", "B"],
    release_date: "2024-02-02",
    rating: "R18",
  });
  const frame = (key: string, b: Buffer) =>
    Buffer.concat([Buffer.from(key), Buffer.from([0, 0, 0, b.length, 0, 0]), b]);
  const image = Buffer.from("ffd8ff01", "hex");
  const frames = Buffer.concat([
    frame("TALB", Buffer.from("\x03Album")),
    frame("APIC", Buffer.concat([Buffer.from("\x00image/jpeg\x00\x03\x00"), image])),
  ]);
  const id3 = Buffer.concat([Buffer.from("ID3\x03\0\0\0\0\0"), Buffer.from([frames.length]), frames]);
  expect(embedded(id3)).toEqual({ fields: { title: "Album" }, cover: image });
  const tag = Buffer.from("ARTIST=Actor");
  const flac = Buffer.concat([
    Buffer.from("fLaC"),
    Buffer.from([132, 0, 0, 12 + tag.length, 0, 0, 0, 0, 1, 0, 0, 0, tag.length, 0, 0, 0]),
    tag,
  ]);
  expect(embedded(flac).fields.vas).toEqual(["Actor"]);
});
it("deduplicates by SHA-256 and rejects oversized or active content", async () => {
  const dir = await temp(),
    db = await openDatabase();
  try {
    const cache = new CoverCache(dir, db.metadata, new SafeHttpClient()),
      b = Buffer.from("ffd8ff1234", "hex"),
      hash = createHash("sha256").update(b).digest("hex");
    const first = await cache.save(b);
    expect(await cache.save(b)).toBe(first);
    const large = Buffer.alloc(24);
    Buffer.from("89504e470d0a1a0a", "hex").copy(large);
    large.writeUInt32BE(10000, 16);
    large.writeUInt32BE(10000, 20);
    await expect(cache.save(large)).rejects.toThrow("IMAGE_LIMIT");
    expect(db.metadata.cover(first)?.content_hash).toBe(hash);
    expect(await readFile(cache.path(hash))).toEqual(b);
    await expect(cache.save(Buffer.from("<svg/>"))).rejects.toThrow("INVALID_IMAGE");
    await expect(cache.save(Buffer.alloc(8 * 1024 * 1024 + 1))).rejects.toThrow("BODY_LIMIT");
  } finally {
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
});
it("handles DLsite and Kikoeru formats, missing entries and rate limits", async () => {
  const server = createServer((req, res) => {
    if (req.url?.includes("VJ")) {
      res.writeHead(429, { "Retry-After": "5" });
      res.end();
      return;
    }
    if (req.url?.includes("BJ")) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.end(
      JSON.stringify(
        req.url?.startsWith("/api/work/")
          ? {
              id: 123456,
              title: "Other",
              vas: [{ name: "VA" }],
              tags: [{ name: "relax" }],
              circle: { name: "Studio" },
            }
          : {
              RJ123456: {
                work_name: "Audio",
                work_image: "//cdn.example/p.jpg",
                maker_name: "Circle",
                creaters: { voice_by: ["Actor"] },
                genres: [{ name: "tag" }],
                regist_date: "2024-03-01",
              },
            },
      ),
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const host = "127.0.0.1:" + (server.address() as { port: number }).port,
      client = new SafeHttpClient([host]),
      base = "http://" + host;
    const dl = new DLsiteScraper(client, base),
      asmr = new AsmrOneScraper(client, base);
    expect(await dl.scrape("RJ123456")).toMatchObject({
      confidence: 1,
      fields: {
        title: "Audio",
        circles: ["Circle"],
        vas: ["Actor"],
        tags: ["tag"],
        release_date: "2024-03-01",
      },
    });
    expect(await asmr.scrape("RJ123456")).toMatchObject({
      fields: { title: "Other", vas: ["VA"], tags: ["relax"] },
    });
    expect(await dl.scrape("BJ123456")).toBeNull();
    await expect(dl.scrape("VJ123456")).rejects.toMatchObject({ status: 429, retryAfter: "5" });
    await expect(new SafeHttpClient([], [Number(host.split(":")[1])]).request(base)).rejects.toThrow(
      "SSRF_BLOCKED",
    );
  } finally {
    server.close();
  }
});
it("honors autoScrape=false, priority, candidate threshold and backoff", async () => {
  const dir = await temp(),
    app = await bootstrap(loadConfig({ MURMUR_DB: ":memory:", MURMUR_LOCAL_ROOTS: dir }));
  try {
    await writeFile(join(dir, "RJ123456.wav"), "a");
    await writeFile(join(dir, "a.nfo"), "title=NFO");
    const id = app.db.sources.create({
      kind: "local",
      root: dir,
      name: "Test",
      delivery: "proxy",
      config: { autoScrape: false },
    });
    const { library, metadata } = app.db;
    await scanLibrary(library, id, await app.provider(id));
    expect(metadata.jobs()).toEqual([]);
    const work = String(library.works(id)[0].id);
    const plugin = {
      name: "mock",
      baseUrl: "https://mock.test",
      supports: () => true,
      scrape: async (code: string) => ({
        code,
        provider: "mock",
        fields: { title: "Remote", summary: "Info" },
        confidence: 1,
      }),
    };
    await new ScraperPipeline(app, [plugin]).run(work);
    expect(library.work(work)).toMatchObject({ title: "NFO", summary: "Info" });
    const weak = {
      ...plugin,
      scrape: async (code: string) => ({
        code,
        provider: "mock",
        fields: { summary: "Unverified" },
        confidence: 0.8,
      }),
    };
    const queue = new ScrapeQueue(app, new ScraperPipeline(app, [weak]));
    const j = queue.enqueue(work);
    queue.tick();
    await vi.waitFor(() => expect(metadata.job(String(j.id))?.state).toBe("needs_review"));
    expect(library.work(work)?.summary).toBe("Info");
    const failing = new ScrapeQueue(
      app,
      new ScraperPipeline(app, [
        {
          ...plugin,
          scrape: async () => {
            throw new StorageError(429, "10");
          },
        },
      ]),
    );
    const retry = failing.enqueue(work),
      now = Date.now();
    failing.tick();
    await vi.waitFor(() => expect(metadata.job(String(retry.id))?.state).toBe("retry_wait"));
    expect(Number(metadata.job(String(retry.id))?.next_run_at)).toBeGreaterThanOrEqual(now + 10000);
    await failing.stop();
  } finally {
    app.db.close();
    await rm(dir, { recursive: true, force: true });
  }
});
it("restricts HTTPS exceptions by port and private origin without relaxing address checks", async () => {
  const h = new SafeHttpClient([], [5244]);
  for (const port of [443, 8443, 5244])
    expect(h.allowsPort(new URL("https://example.org:" + port))).toBe(true);
  const custom = new URL("https://example.org:9443");
  expect(h.allowsPort(custom)).toBe(false);
  expect(h.allowsPort(custom, custom.origin)).toBe(true);
  expect(h.allowsPort(custom, "https://example.org:9444")).toBe(false);
  for (const host of ["127.0.0.1", "10.1.1.2", "169.254.169.254", "[::1]", "[::ffff:127.0.0.1]"]) {
    const u = new URL("https://" + host + ":5244");
    await expect(h.request(u, { privateOrigin: u.origin })).rejects.toThrow("SSRF_BLOCKED");
  }
});
it("caps workers at two, cancels running work and exhausts exactly three retries", async () => {
  const root = await temp(),
    app = await bootstrap(loadConfig({ MURMUR_DB: ":memory:", MURMUR_LOCAL_ROOTS: root }));
  const queue = new ScrapeQueue(app);
  try {
    const { metadata, library, sources } = app.db;
    for (let i = 0; i < 3; i++) {
      const source = sources.create({
        kind: "local",
        root,
        name: String(i),
        delivery: "proxy",
        config: { autoScrape: true },
      });
      await writeFile(join(root, "demo.wav"), "data");
      await scanLibrary(library, source, await app.provider(source));
    }
    const mock = vi.spyOn(queue.pipeline, "run").mockImplementation(async (_id, _policy, signal) => {
      await once(signal!, "abort");
      throw Error("cancelled");
    });
    queue.tick();
    queue.tick();
    expect(mock).toHaveBeenCalledTimes(2);
    const jobs = metadata.jobs();
    expect(jobs.filter((j) => j.state === "running")).toHaveLength(2);
    for (const j of jobs) if (j.state === "running") queue.cancel(String(j.id));
    await queue.stop();
    expect(metadata.jobs().filter((j) => j.state === "cancelled")).toHaveLength(2);
    const remaining = String(jobs.find((j) => j.state === "queued")!.id);
    mock.mockRejectedValue(new StorageError(429));
    let now = Date.now() + 1;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    for (let attempt = 1; attempt <= 4; attempt++) {
      queue.tick();
      await new Promise<void>((resolve) => setImmediate(resolve));
      const j = metadata.job(remaining)!;
      expect(j.attempts).toBe(attempt);
      expect(j.state).toBe(attempt === 4 ? "failed" : "retry_wait");
      if (attempt < 4)
        expect(Number(j.next_run_at) - now).toBeGreaterThanOrEqual(1000 * 2 ** (attempt - 1));
      now = Number(j.next_run_at) + 1;
    }
  } finally {
    vi.restoreAllMocks();
    await queue.stop();
    app.db.close();
    await rm(root, { recursive: true, force: true });
  }
});
