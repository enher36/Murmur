import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createServer, type Server, type IncomingHttpHeaders } from "node:http";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { subtitlePath } from "../src/scraping/subtitle-sync.js";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { bootstrap, loadConfig, scanLibrary } from "../src/index.js";
import { migrations } from "../src/db/migrations.js";
import { createHttpServer } from "../src/http/server.js";
import { decrypt } from "../src/security/crypto.js";
import { Translator, parseOutput } from "../src/translation/translator.js";
import { TranslationResult, buildOpenApiDocument } from "@murmur/shared";

const key = "sk-private-translation-test",
  master = Buffer.alloc(32, 7);
const lyrics = "[00:01]one\n[00:02]two\n[00:03]three";
const providers = "admin/translation/providers",
  online = "discover/asmrone/subtitle/translate";
const media = { workId: 12, hash: "12/sub" };
let root: string,
  base: string,
  remote: string,
  admin: string,
  guest: string,
  local: string,
  cachedLocal: string;
let server: ReturnType<typeof createHttpServer>, app: Awaited<ReturnType<typeof bootstrap>>;
const calls: { path: string; headers: IncomingHttpHeaders; body: any; input: any }[] = [];
const errors: number[] = [];
const mock = createServer(async (req, res) => {
  if (req.url === "/api/tracks/12?v=1") {
    res.end(
      JSON.stringify([
        { type: "text", title: "01.lrc", hash: media.hash, mediaDownloadUrl: "/lyrics" },
      ]),
    );
    return;
  }
  if (req.url === "/lyrics") {
    res.end(lyrics);
    return;
  }
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  const input = JSON.parse(body.messages.at(-1).content);
  calls.push({ path: req.url!, headers: req.headers, body, input });
  const status = errors.shift();
  if (status) {
    res.writeHead(status, { "Retry-After": "0" });
    res.end(key);
    return;
  }
  await sleep(30);
  const items = input.items.map(({ i }: { i: number }) => ({ i, t: "translated-" + i }));
  if (body.model === "partial") items.pop();
  const json = JSON.stringify({ items: items.reverse() });
  const parts = [json.slice(0, 6), json.slice(6)].map((text) => ({ type: "text", text }));
  if (req.url?.endsWith("/messages"))
    res.end(JSON.stringify({ content: [{ type: "thinking", text: "ignore" }, ...parts] }));
  else {
    const content = input.context.length ? "```json\n" + json + "\n```" : parts;
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  }
});
async function listen(s: Server) {
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  return "http://127.0.0.1:" + (s.address() as { port: number }).port;
}
async function api(path: string, method = "GET", body?: unknown, token = admin, status = 200) {
  const r = await fetch(base + "/api/v1/" + path, {
    method,
    headers: token ? { authorization: "Bearer " + token } : {},
    body: JSON.stringify(body),
  });
  const text = await r.text();
  expect(text).not.toContain(key);
  expect(r.status, path + " " + text).toBe(status);
  return text ? JSON.parse(text) : null;
}
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "murmur-translation-"));
  const album = join(root, "RJ123456 sample");
  await mkdir(album);
  await writeFile(join(album, "01.wav"), "sample");
  await writeFile(join(album, "01.lrc"), lyrics);
  await writeFile(join(album, "02.wav"), "other");
  remote = await listen(mock);
  const file = join(root, "test.db");
  const db = new DatabaseSync(file);
  db.exec(migrations.slice(0, 3).join(";") + ";PRAGMA user_version=3");
  db.exec(
    "INSERT INTO users(id,login,password_hash,role,disabled) VALUES('old','existing','hash','user',0)",
  );
  db.close();
  app = await bootstrap(
    loadConfig({
      MURMUR_DB: file,
      MURMUR_DATA_DIR: root,
      MURMUR_LOCAL_ROOTS: root,
      MURMUR_MASTER_KEY: master.toString("base64"),
      MURMUR_ASMRONE_BASE_URL: remote,
      MURMUR_ALLOW_PRIVATE_HOSTS: new URL(remote).host,
    }),
  );
  const { accounts, library, sources } = app.db;
  admin = accounts.createSession(
    accounts.addUser("admin", "hash", "admin"),
    "pc",
    Date.now() + 60000,
  );
  guest = accounts.createSession("old", "phone", Date.now() + 60000);
  const id = sources.create({ kind: "local", root, config: {}, name: "disk", delivery: "proxy" });
  await scanLibrary(library, id, await app.provider(id));
  const work = String(library.works(id)[0].id);
  const tracks = library.tracks(work);
  const track = tracks.find((t) => String(t.file_key).endsWith("01.wav"))!;
  const second = tracks.find((t) => String(t.file_key).endsWith("02.wav"))!;
  const hash = "a".repeat(64);
  const filePath = subtitlePath(root, hash);
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, lyrics);
  library.cacheSubtitle(work, {
    track: String(second.id),
    key: String(second.file_key),
    hash,
    format: "lrc",
  });
  cachedLocal = "subtitles/" + library.subtitles(String(second.id))[0].id + "/translate";
  local = "subtitles/" + library.subtitles(String(track.id))[0].id + "/translate";
  server = createHttpServer(app);
  base = await listen(server.server);
});
afterAll(async () => {
  await server?.close();
  mock.close();
  await rm(root, { recursive: true, force: true });
});
async function add(protocol = "openai", batchSize = 35) {
  return api(
    providers,
    "POST",
    {
      protocol,
      name: protocol,
      baseUrl: remote,
      apiKey: key,
      model: "model",
      isDefault: true,
      batchSize,
    },
    admin,
    201,
  );
}
it("upgrades v3, protects admin routes and authenticates encrypted secrets", async () => {
  await api(providers, "GET", undefined, guest, 403);
  await api(providers, "POST", {}, guest, 403);
  await api("translation/status", "GET", undefined, "", 401);
  await api(providers, "POST", { protocol: "bad" }, admin, 400);
  const p = await add();
  expect(p).toMatchObject({
    hasApiKey: true,
    temperature: 0.2,
    batchSize: 35,
    targetLang: "zh-CN",
  });
  expect((await api(providers)).items).toContainEqual(p);
  const raw = new DatabaseSync(join(root, "test.db"), { readOnly: true });
  try {
    expect(raw.prepare("pragma user_version").get()?.user_version).toBe(5);
    const row = raw.prepare("SELECT * FROM translation_providers WHERE id=?").get(p.id)!;
    const secret = {
      keyVersion: Number(row.key_version),
      nonce: row.nonce as Uint8Array,
      authTag: row.auth_tag as Uint8Array,
      ciphertext: row.ciphertext as Uint8Array,
    };
    expect(Buffer.from(secret.ciphertext).includes(key)).toBe(false);
    expect(decrypt(master, p.id, secret)).toBe(key);
    expect(() => decrypt(master, "wrong", secret)).toThrow();
    expect(() => decrypt(master, p.id, { ...secret, keyVersion: 2 })).toThrow();
  } finally {
    raw.close();
  }
  const other = await add("anthropic");
  await api(providers + "/" + p.id, "PATCH", { isDefault: true });
  const status = await api("translation/status", "GET", undefined, guest);
  expect(status.providers.filter((x: any) => x.isDefault)).toHaveLength(1);
  expect(status.defaultProviderId).toBe(p.id);
  expect(JSON.stringify(status)).not.toMatch(/baseUrl|apiKey|systemPrompt/i);
  for (const id of [p.id, other.id])
    await api(providers + "/" + id, "DELETE", undefined, admin, 204);
  expect(buildOpenApiDocument().paths["/" + online]).toHaveProperty("post");
});
it("translates library batches with context and shares cache with online subtitles", async () => {
  const p = await add("openai", 2);
  calls.length = 0;
  expect(await api(local, "POST", { cacheOnly: true }, guest)).toEqual({
    cached: false,
    targetLang: "zh-CN",
    cues: null,
  });
  expect(calls).toHaveLength(0);
  const result = TranslationResult.parse(await api(local, "POST", {}, guest));
  expect(result.cues?.map((c) => c.translation)).toEqual([
    "translated-0",
    "translated-1",
    "translated-2",
  ]);
  expect(calls).toHaveLength(2);
  expect(calls[0]).toMatchObject({
    path: "/v1/chat/completions",
    headers: { authorization: "Bearer " + key, "content-type": "application/json" },
    body: { model: "model", temperature: 0.2 },
  });
  expect(calls[1].input.context).toEqual([
    { i: 0, text: "one", t: "translated-0" },
    { i: 1, text: "two", t: "translated-1" },
  ]);
  expect((await api(local, "POST", {})).cached).toBe(true);
  expect((await api(cachedLocal, "POST", { cacheOnly: true }, guest)).cues).toEqual(result.cues);
  expect((await api(online, "POST", { ...media, cacheOnly: true }, guest)).cached).toBe(true);
  await api(online, "POST", { ...media, hash: "unknown" }, guest, 404);
  expect(calls).toHaveLength(2);
  for (const suffix of ["/v1/", "/v1/chat/completions"]) {
    await api(providers + "/" + p.id, "PATCH", { baseUrl: remote + suffix, batchSize: 35 });
    expect((await api(local, "POST", { force: true })).cached).toBe(false);
    expect(calls.at(-1)?.path).toBe("/v1/chat/completions");
  }
  expect(calls).toHaveLength(4);
  await api(providers + "/" + p.id, "DELETE", undefined, admin, 204);
});
it("tests Anthropic text blocks, merges concurrent translations and retries safely", async () => {
  const p = await add("anthropic");
  const path = providers + "/" + p.id;
  for (const suffix of ["", "/v1", "/v1/messages/"]) {
    await api(path, "PATCH", { baseUrl: remote + suffix });
    expect(await api(path + "/test", "POST")).toMatchObject({
      ok: true,
      sampleOutput: "translated-0",
    });
    expect(calls.at(-1)).toMatchObject({
      path: "/v1/messages",
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01" },
      body: { max_tokens: 4096, system: expect.stringContaining("zh-CN") },
    });
  }
  calls.length = 0;
  const input = { ...media, targetLang: "en" };
  expect((await api(online, "POST", { ...input, cacheOnly: true })).cues).toBeNull();
  const both = await Promise.all([guest, admin].map((token) => api(online, "POST", input, token)));
  expect(both[0]).toEqual(both[1]);
  expect(both[0].cues[2].translation).toBe("translated-2");
  expect(calls).toHaveLength(1);
  errors.push(429, 503);
  await api(path + "/test", "POST");
  expect(calls).toHaveLength(4);
  errors.push(401, 403);
  for (let i = 0; i < 2; i++)
    expect((await api(path + "/test", "POST", {}, admin, 502)).code).toBe(
      "TRANSLATION_AUTH_FAILED",
    );
  expect(calls).toHaveLength(6);
  errors.push(500, 500, 500);
  await api(path + "/test", "POST", {}, admin, 502);
  expect(calls).toHaveLength(9);
  await api(path, "PATCH", { baseUrl: "http://127.0.0.1:1" });
  expect((await api(path + "/test", "POST", {}, admin, 400)).code).toBe("SSRF_BLOCKED");
  await api(path, "DELETE", undefined, admin, 204);
});
it("keeps explicit indices in numbered output and skips whitespace", async () => {
  expect([...parseOutput("2. two\n[0] zero")]).toEqual([
    [2, "two"],
    [0, "zero"],
  ]);
  const p = await add();
  const result = await new Translator(app).translate(
    [" ", "one"].map((text, i) => ({ text, startMs: i, endMs: i + 1 })),
    { providerId: p.id },
    new AbortController().signal,
  );
  expect(result.translations).toEqual(["", "translated-1"]);
  expect(calls.at(-1)?.input.items).toEqual([{ i: 1, text: "one" }]);
  const patch = await api(providers + "/" + p.id, "PATCH", {
    apiKey: key + "-new",
    model: "partial",
  });
  expect(patch.hasApiKey).toBe(true);
  const partial = await api(local, "POST", { force: true });
  expect(partial.cues[2].translation).toBe("three");
  expect(calls.at(-1)?.headers.authorization).toBe("Bearer " + key + "-new");
  await api(providers + "/" + p.id, "DELETE", undefined, admin, 204);
});

it("caps timeout retries and clears failed flights without caching", async () => {
  const p = await add();
  const request = vi.spyOn(app.http, "request").mockRejectedValue(Error("UPSTREAM_TIMEOUT"));
  try {
    const opts = { targetLang: "fr", providerId: p.id };
    await api(local, "POST", opts, guest, 504);
    expect(request).toHaveBeenCalledTimes(3);
    expect((await api(local, "POST", { ...opts, cacheOnly: true })).cues).toBeNull();
    request.mockRestore();
    expect((await api(local, "POST", opts)).cues[0].translation).toBe("translated-0");
  } finally {
    request.mockRestore();
    await api(providers + "/" + p.id, "DELETE", undefined, admin, 204);
  }
});
