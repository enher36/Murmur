import { expect, it, afterEach, vi } from "vitest";
import { lookup } from "node:dns/promises";
import type { LookupAddress } from "node:dns";
import https from "node:https";
import { SafeHttpClient } from "../src/security/ssrf.js";
import { randomBytes } from "node:crypto";
import { mkdtemp, mkdir, writeFile, rm, symlink, rename } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import {
  bootstrap,
  loadConfig,
  openDatabase,
  scanLibrary,
  LocalStorageProvider,
  builtins,
} from "../src/index.js";
import { normalizeKey, resolveInside } from "../src/security/path-guard.js";
import { encrypt, decrypt, hashPassword, verifyPassword } from "../src/security/crypto.js";
vi.mock("node:dns/promises", { spy: true });
const lookupAll: (host: string, options: { all: true }) => Promise<LookupAddress[]> = lookup;

it("enables Fake-IP only for explicit opt-in values", () => {
  expect(loadConfig({}).allowFakeIp).toBe(false);
  for (const value of ["1", "true", "false", "0", "yes"])
    expect(loadConfig({ MURMUR_ALLOW_FAKE_IP: value }).allowFakeIp).toBe(
      value === "1" || value === "true",
    );
});

it.each(["198.18.1.162", "2001:2::191"])("limits Fake-IP %s to HTTPS DNS answers", async (address) => {
  const family = address.includes(":") ? 6 : 4;
  const url = "https://mirror.test/audio";
  const client = new SafeHttpClient(["mirror.test:80"], [], true);
  const request = vi.spyOn(https, "request").mockImplementation(() => {
    throw Error("REACHED_TRANSPORT");
  });
  try {
    vi.mocked(lookupAll).mockResolvedValue([{ address, family }]);
    await expect(new SafeHttpClient().request(url)).rejects.toThrow("SSRF_BLOCKED");
    await expect(client.request("http://mirror.test")).rejects.toThrow("SSRF_BLOCKED");
    const literal = family === 6 ? `[${address}]` : address;
    await expect(client.request(`https://${literal}/audio`)).rejects.toThrow("SSRF_BLOCKED");
    await expect(client.request(url)).rejects.toThrow("REACHED_TRANSPORT");
    expect(request).toHaveBeenCalledTimes(1);
  } finally {
    request.mockRestore();
    vi.mocked(lookupAll).mockReset();
  }
});

it.each([
  "127.0.0.1", "10.0.0.1", "172.16.0.1", "192.168.1.1", "169.254.169.254",
  "100.100.100.200", "168.63.129.16", "fd00:ec2::254", "192.0.2.1",
])("still blocks %s in mixed Fake-IP DNS answers", async (address) => {
  vi.mocked(lookupAll).mockResolvedValueOnce([
    { address: "198.18.1.162", family: 4 },
    { address, family: address.includes(":") ? 6 : 4 },
  ]);
  await expect(new SafeHttpClient([], [], true).request("https://mirror.test")).rejects.toThrow(
    "SSRF_BLOCKED",
  );
});
it("loads allowed roots and invalidates providers on configuration changes", async () => {
  const first = await temp(),
    second = await temp();
  await writeFile(join(second, "example.mp3"), "abc");
  const app = await bootstrap({ ...loadConfig({ MURMUR_DB: ":memory:" }), roots: [first, second] });
  try {
    const s = { kind: "local", name: "Disk", root: first, config: {}, delivery: "proxy" as const };
    expect(() => app.db.sources.create({ ...s, config: { directoryPassword: "secret" } })).toThrow(
      "USE_SECRET_STORE",
    );
    const id = app.db.sources.create(s);
    expect((await (await app.provider(id)).list("")).items).toHaveLength(0);
    app.db.sources.update(id, { ...s, root: second });
    expect((await (await app.provider(id)).list("")).items[0].name).toBe("example.mp3");
    app.db.sources.disable(id);
    expect(() => app.provider(id)).toThrow("SOURCE_DISABLED");
  } finally {
    app.db.close();
  }
});
const dirs: string[] = [];
async function temp() {
  const root = await mkdtemp(join(tmpdir(), "murmur-"));
  dirs.push(root);
  return root;
}
afterEach(async () => {
  for (const path of dirs.splice(0)) await rm(path, { recursive: true, force: true });
});
it("authenticates ciphertext, AAD, passwords and config", async () => {
  const key = randomBytes(32),
    s = encrypt(key, "source", 1, "secret");
  expect(decrypt(key, "source", s)).toBe("secret");
  expect(encrypt(key, "source", 1, "secret").nonce).not.toEqual(s.nonce);
  expect(() => decrypt(key, "other", s)).toThrow();
  expect(() => decrypt(key, "source", { ...s, keyVersion: 2 })).toThrow();
  s.ciphertext[0] ^= 1;
  expect(() => decrypt(key, "source", s)).toThrow();
  const hash = await hashPassword("secret");
  expect(await verifyPassword("secret", hash)).toBe(true);
  expect(await verifyPassword("wrong", hash)).toBe(false);
  expect(() => loadConfig({ MURMUR_ADMIN_USER: "admin" })).toThrow();
  expect(() => loadConfig({ MURMUR_ALLOW_PRIVATE_HOSTS: "*:80" })).toThrow();
  expect(() => loadConfig({ MURMUR_MASTER_KEY: "bad" })).toThrow();
});
it("rejects unsafe keys and directory links", async () => {
  for (const key of [
    "/foo",
    "a//b",
    "..",
    "a/../b",
    "a/.",
    "C:/data",
    "a:b",
    "\\\\host",
    "a\0",
    "%2F",
    "%252e",
    "a\\b",
    "con.txt",
  ])
    expect(() => normalizeKey(key)).toThrow();
  const root = await temp(),
    other = await temp();
  await symlink(other, join(root, "escape"), "junction");
  await expect(resolveInside(root, "escape")).rejects.toThrow();
  const registry = builtins([root]);
  await expect(registry.describe("local").create({ root: other }, {} as never)).rejects.toThrow();
});
it("migrates once, initializes only once and stores encrypted secrets", async () => {
  const file = join(await temp(), "db.sqlite"),
    cfg = loadConfig({ MURMUR_DB: file, MURMUR_ADMIN_USER: "admin", MURMUR_ADMIN_PASSWORD: "secret" });
  const { db } = await bootstrap(cfg);
  try {
    const uid = String(db.accounts.user("admin")!.id),
      token = db.accounts.createSession(uid, "device", Date.now() + 50000);
    expect(db.accounts.session(token)?.user_id).toBe(uid);
    db.accounts.logout(token);
    expect(db.accounts.session(token)).toBeUndefined();
    await expect(db.accounts.setup("x", "y")).rejects.toThrow("ALREADY_CONFIGURED");
    const id = db.sources.create({
      kind: "local",
      name: "test",
      root: "",
      config: {},
      delivery: "proxy",
    });
    const key = randomBytes(32);
    db.sources.saveSecret(id, key, 1, { password: "secret" });
    expect(db.sources.secret(id, new Map([[1, key]]))).toEqual({ password: "secret" });
    expect(() => db.sources.secret(id, new Map())).toThrow();
    db.sources.disable(id);
    expect(db.sources.secret(id, new Map())).toBeNull();
  } finally {
    db.close();
  }
  const again = await openDatabase(file);
  expect(again.accounts.needsSetup()).toBe(false);
  again.close();
  const raw = new DatabaseSync(file);
  try {
    expect(raw.prepare("pragma user_version").get()?.user_version).toBe(7);
    expect(raw.prepare("pragma journal_mode").get()?.journal_mode).toBe("wal");
    expect(raw.prepare("pragma foreign_key_check").all()).toEqual([]);
    expect(raw.prepare("select count(*) n from sqlite_schema where type='table'").get()?.n).toBe(30);
  } finally {
    raw.close();
  }
});
it("streams inclusive ranges for all supported formats", async () => {
  const root = await temp(),
    local = new LocalStorageProvider(root),
    data = randomBytes(1000);
  for (const ext of ["mp3", "m4a", "flac", "wav", "ogg", "opus"]) {
    const file = "test." + ext;
    await writeFile(join(root, file), data);
    for (const [start, end] of [
      [0, 0],
      [900, 1100],
    ]) {
      const r = await local.openRead(file, { range: { start, end } });
      expect(r.status).toBe(206);
      expect(Buffer.concat(await r.stream.toArray())).toEqual(data.subarray(start, end + 1));
    }
    await expect(local.openRead(file, { range: { start: 1000, end: 1200 } })).rejects.toThrow();
  }
});
it("indexes, rescans, protects personal data, preserves moves and gates missing on success", async () => {
  const root = await temp(),
    dir = join(root, "[RJ123456] Album", "CD2");
  await mkdir(dir, { recursive: true });
  for (const f of ["10.wav", "2.mp3", "2.zh-CN.lrc", "2.srt", "readme.txt"])
    await writeFile(join(dir, f), "hello");
  await writeFile(join(root, "leaf.ogg"), "abc");
  const file = join(await temp(), "library.sqlite"),
    db = await openDatabase(file),
    peer = await openDatabase(file);
  try {
    const l = db.library,
      p = db.personal,
      a = db.accounts.addUser("a", "hash"),
      b = db.accounts.addUser("b", "hash");
    const source = db.sources.create({
        name: "disk",
        kind: "local",
        root,
        config: {},
        delivery: "proxy",
      }),
      local = new LocalStorageProvider(root);
    const scan = () => scanLibrary(l, source, local, { pageSize: 2 });
    expect((await scan()).added).toBe(3);
    expect((await scan()).added).toBe(0);
    expect(l.works(source)).toHaveLength(2);
    const work = String(l.works(source).find((w) => w.external_code === "RJ123456")!.id);
    const tracks = l.tracks(work),
      id = String(tracks[0].id);
    expect(tracks.map((t) => t.title)).toEqual(["2", "10"]);
    expect(tracks[0].disc_no).toBe(2);
    expect(l.subtitles(id)).toHaveLength(2);
    const input = { positionMs: 42, completed: false, trackVersion: 0, resumeVersion: 0 };
    const results = await Promise.allSettled(
      [p, peer.personal].map(async (repo, i) => repo.saveProgress(a, id, String(i), input)),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(() => p.saveProgress(a, String(tracks[1].id), "device", input)).toThrow("VERSION_CONFLICT");
    expect(
      p.saveProgress(a, id, "device", { ...input, positionMs: 1, trackVersion: 1, resumeVersion: 1 })
        .resumeVersion,
    ).toBe(2);
    expect(p.resume(b)).toEqual([]);
    p.favorite(a, work, true);
    p.favorite(a, work, true);
    expect(p.favorites(a)).toHaveLength(1);
    expect(p.favorites(b)).toHaveLength(0);
    const list = p.createPlaylist(a, "songs");
    p.editPlaylist(a, list, 1, { add: id });
    p.editPlaylist(a, list, 2, { add: id });
    expect(() => p.playlist(b, list)).toThrow();
    expect(() => p.editPlaylist(a, list, 2, { name: "stale" })).toThrow();
    const ids = p
      .playlist(a, list)
      .items.map((i) => String(i.id))
      .reverse();
    p.editPlaylist(a, list, 3, { order: ids });
    expect(p.playlist(a, list).items.map((i) => i.id)).toEqual(ids);
    const meta = db.metadata,
      field = { value: "Manual", confidence: 1, provider: "manual", locked: true };
    meta.save(work, 1, { title: field, tags: { ...field, value: ["Tag", "TAG"] } }, true);
    meta.save(work, 2, { title: { ...field, value: "Other" } });
    expect(l.work(work)?.title).toBe("Manual");
    expect(meta.entities("tags", work)).toHaveLength(1);
    expect(meta.enqueue(work, {}).id).toBe(meta.enqueue(work, {}).id);
    const job = meta.claim()!;
    expect(meta.settle(String(job.id), "wrong")).toBe(0);
    expect(meta.settle(String(job.id), String(job.lease_token))).toBe(1);
    await rename(join(dir, "2.mp3"), join(dir, "3.mp3"));
    await scan();
    expect(l.track(id)?.file_key).toContain("3.mp3");
    await rm(join(dir, "3.mp3"));
    await expect(scanLibrary(l, source, local, { maxEntries: 1 })).rejects.toThrow();
    await expect(scanLibrary(l, source, local, { maxDepth: 0 })).rejects.toThrow();
    await expect(scanLibrary(l, source, local, { signal: AbortSignal.abort() })).rejects.toThrow();
    const partial = new LocalStorageProvider(root);
    partial.list = async (key) => {
      if (key) throw Error("offline");
      return local.list(key);
    };
    await expect(scanLibrary(l, source, partial)).rejects.toThrow("offline");
    expect(l.track(id)?.state).toBe("available");
    await scan();
    expect(l.track(id)?.state).toBe("missing");
    expect(p.playlist(a, list).items[0].available).toBe(0);
    expect(p.resume(a)[0].track_id).toBe(id);
    const leaf = String(l.works(source).find((w) => w.root_key === "")!.id);
    const leafTrack = String(l.tracks(leaf)[0].id);
    p.saveProgress(b, leafTrack, "test", input);
    await rename(join(root, "leaf.ogg"), join(dir, "leaf.ogg"));
    await scan();
    expect(l.track(leafTrack)?.work_id).toBe(work);
    expect(p.resume(b)).toMatchObject([{ work_id: work, track_id: leafTrack }]);
    expect(p.progress(b, work).items[0].position_ms).toBe(42);
    const s = l.start(source);
    expect(() => peer.library.start(source)).toThrow();
    l.fail(s.id);
    expect(() => l.finish(s, {})).toThrow("STALE_SCAN");
  } finally {
    peer.close();
    db.close();
  }
});
