import { afterAll, beforeAll, expect, it } from "vitest";
import { createServer, type Server, type IncomingHttpHeaders } from "node:http";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { AsrJob, buildOpenApiDocument, parseSubtitle } from "@murmur/shared";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { bootstrap, loadConfig, scanLibrary } from "../src/index.js";
import { migrations } from "../src/db/migrations.js";
import { createHttpServer } from "../src/http/server.js";
import { decrypt } from "../src/security/crypto.js";
import { asrEndpoint, buildTestWav } from "../src/asr/client.js";
import { cleanAsrCues, formatWebVtt } from "../src/asr/cleaner.js";

const key = "sk-asr-private", master = Buffer.alloc(32, 7);
const lyrics = "[00:01]original";
const providers = "admin/asr/providers";
const online = "discover/asmrone/transcribe";
const media = { workId: 12, hash: "12/audio" };
let root: string, base: string, remote: string, admin: string, guest: string;
let work: string, track: string, large: string;
let server: ReturnType<typeof createHttpServer>, app: Awaited<ReturnType<typeof bootstrap>>;
const calls: { headers: IncomingHttpHeaders; data: Buffer }[] = [];
const statuses: number[] = [];
let downloads = 0, translations = 0;
let hold: ((recording: string) => Promise<void>) | undefined;
const mock = createServer(async (req, res) => {
  if (req.url === "/api/tracks/12?v=1") {
    res.end(JSON.stringify(["12/audio", "big", "unknown"].map((hash) => ({
      type: "audio", title: "voice.mp3", hash, mediaStreamUrl: "/" + hash,
      size: hash === "big" ? 1048577 : hash === "unknown" ? undefined : 5,
    }))));
    return;
  }
  if (req.method === "GET") {
    downloads++;
    if (req.url === "/unknown") {
      res.write(Buffer.alloc(1048576));
      res.end("x");
    } else res.end("voice");
    return;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk);
  const data = Buffer.concat(chunks);
  if (req.url === "/v1/chat/completions") {
    translations++;
    const input = JSON.parse(JSON.parse(data.toString()).messages.at(-1).content);
    const items = input.items.map(({ i }: { i: number }) => ({ i, t: "translated-" + i }));
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ items }) } }] }));
    return;
  }
  if (req.url !== "/v1/audio/transcriptions") {
    res.writeHead(404).end();
    return;
  }
  calls.push({ headers: req.headers, data });
  const status = statuses.shift();
  if (status) {
    res.writeHead(status).end(key);
    return;
  }
  if (data.includes(buildTestWav())) {
    res.end(JSON.stringify({ segments: [], text: "" }));
    return;
  }
  // Give simultaneous uploads distinct content-addressed VTT destinations.
  const recording = ["sample", "other"].find(value => data.includes("\r\n\r\n" + value + "\r\n"));
  if (hold && recording) {
    await hold(recording);
    const text = "recording " + recording;
    res.end(JSON.stringify({language:"ja", segments:[{start:0,end:1,text}]}));
    return;
  }
  await sleep(60);
  if (data.includes('name="response_format"\r\n\r\njson')) res.end('{"text":"plain","duration":4}');
  else if (data.includes('name="response_format"\r\n\r\nvtt'))
    res.end("WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nweb");
  else if (data.includes('name="response_format"\r\n\r\nsrt'))
    res.end("1\n00:00:00,000 --> 00:00:01,000\nsrt");
  else res.end(JSON.stringify({ language: "ja", segments: [
    { start: 0, end: 1, text: "hello" },
    { start: 1, end: 2, text: "Thanks for watching." },
  ] }));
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
  root = await mkdtemp(join(tmpdir(), "murmur-asr-"));
  const album = join(root, "RJ123456 sample");
  await mkdir(album);
  await writeFile(join(album, "01.wav"), "sample");
  await writeFile(join(album, "01.lrc"), lyrics);
  await writeFile(join(album, "02.wav"), "other");
  await writeFile(join(album, "03.wav"), Buffer.alloc(1048577));
  remote = await listen(mock);
  const file = join(root, "test.db");
  const db = new DatabaseSync(file);
  db.exec(migrations.slice(0, 4).join(";") + ";PRAGMA user_version=4");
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
  work = String(library.works(id)[0].id);
  const tracks = library.tracks(work);

  const second = tracks.find((t) => String(t.file_key).endsWith("02.wav"))!;
  track = String(second.id);
  large = String(tracks.find((t) => String(t.file_key).endsWith("03.wav"))!.id);
  server = createHttpServer(app);
  base = await listen(server.server);
});
afterAll(async () => {
  await server?.close();
  mock.close();
  await rm(root, { recursive: true, force: true });
});

async function add() {
  const p = await api(providers, "POST", {
    name: "whisper", model: "whisper-1", baseUrl: remote, apiKey: key,
    isDefault: true, prompt: "ASMR", language: "ja", maxFileBytes: 1048576,
  }, admin, 201);
  return providers + "/" + p.id;
}
async function finished(id: string) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const j = AsrJob.parse(await api("asr/jobs/" + id, "GET", undefined, guest));
    if (j.finishedAt) return j;
    await sleep(20);
  }
  throw Error("job did not finish");
}
const enqueue = (path: string, input: unknown) => api(path, "POST", input, guest, 202);

it("normalizes compatible transcription paths", () => {
  for (const prefix of ["/v1", "/openai/v1", "/openai", "/v2-beta", ""]) {
    for (const suffix of ["", "/audio/transcriptions"]) {
      const path = asrEndpoint("https://example.com" + prefix + suffix + "/").pathname;
      expect(path).toBe((prefix || (suffix ? "" : "/v1")) + "/audio/transcriptions");
    }
  }
});
it("cleans silence, hallucinations and repeats, preserving literal text and timing", () => {
  const cues = cleanAsrCues([
    { start: -1, end: 0.1, text: "noise", no_speech_prob: 0.95 },
    { start: 0, end: 2, text: "abcabcabc", no_speech_prob: 0.9 },
    ...["ご視聴ありがとうございました。", "チャンネル登録", "MBC 뉴스", "Thank you for watching!",
        " ", "hi", "hi", "hi", "hi"].map((text, start) => ({ start, end: start + 1, text })),
    { start: -1, end: 4.5, text: "A <B> & C --> D" },
    { start: 5, end: 4, text: "invalid" },
  ]);
  expect(cues.map((c) => c.text)).toEqual(["A <B> & C --> D", "hi", "hi"]);
  expect(formatWebVtt(cues)).toContain("WEBVTT\n\n00:00:00.000 --> 00:00:04.500");
  expect(parseSubtitle(formatWebVtt(cues), "vtt")).toEqual(cues);
});
it("upgrades v4, encrypts secrets, restricts management and probes with multipart PCM WAV", async () => {
  await api(providers, "GET", undefined, guest, 403);
  await api(providers, "POST", {}, guest, 403);
  await api("asr/status", "GET", undefined, "", 401);
  const path = await add();
  const p = (await api(providers)).items[0];
  expect(p.hasApiKey).toBe(true);
  const db = new DatabaseSync(join(root, "test.db"), { readOnly: true });
  try {
    expect(db.prepare("pragma user_version").get()?.user_version).toBe(7);
    const row = db.prepare("SELECT * FROM asr_providers WHERE id=?").get(p.id)!;
    const secret = {
      keyVersion: Number(row.key_version), nonce: row.nonce as Uint8Array,
      authTag: row.auth_tag as Uint8Array, ciphertext: row.ciphertext as Uint8Array,
    };
    expect(Buffer.from(secret.ciphertext).includes(key)).toBe(false);
    expect(decrypt(master, p.id, secret)).toBe(key);
    expect(() => decrypt(master, "wrong", secret)).toThrow();
  } finally { db.close(); }
  const status = await api("asr/status", "GET", undefined, guest);
  expect(status.defaultProviderId).toBe(p.id);
  expect(JSON.stringify(status)).not.toMatch(/baseUrl|apiKey|prompt/i);
  await api(path + "/test", "POST", {}, guest, 403);
  expect(await api(path + "/test", "POST")).toMatchObject({ ok: true, cueCount: 0, model: "whisper-1" });
  const { data, headers } = calls.at(-1)!;
  expect(headers.authorization).toBe("Bearer " + key);
  const form = await new Response(new Uint8Array(data), {
    headers: { "content-type": headers["content-type"]! },
  }).formData();
  expect(form.get("timestamp_granularities[]")).toBe("segment");
  expect(form.get("language")).toBe("ja");
  expect(form.get("prompt")).toBe("ASMR");
  const wav = Buffer.from(await (form.get("file") as File).arrayBuffer());
  expect(wav.length).toBe(9644);
  expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
  expect(wav.toString("ascii", 8, 16)).toBe("WAVEfmt ");
  expect(wav.readUInt32LE(24)).toBe(16000);
  expect(wav.readUInt32LE(40)).toBe(9600);
  expect((await api(path, "PATCH", { apiKey: "" })).hasApiKey).toBe(false);
  await api(path, "PATCH", { maxFileBytes: 10 }, admin, 400);
  statuses.push(429, 503);
  const before = calls.length;
  await api(path + "/test", "POST");
  expect(calls.length - before).toBe(3);
  expect(calls.at(-1)?.headers.authorization).toBeUndefined();
  statuses.push(401, 403, 413);
  for (const code of [502, 502, 413])
    expect((await api(path + "/test", "POST", {}, admin, code)).code)
      .toBe(code === 413 ? "FILE_TOO_LARGE" : "ASR_AUTH_FAILED");
  await api(path, "DELETE", undefined, admin, 204);
  expect(buildOpenApiDocument().paths["/" + online]).toHaveProperty("post");
});

it("deduplicates library jobs and populates the translation cache", async () => {
  const path = await add();
  const tr = await api("admin/translation/providers", "POST", {
    protocol: "openai", name: "translate", model: "test", baseUrl: remote, apiKey: key,
  }, admin, 201);
  const single = "tracks/" + track + "/transcribe";
  const j = await enqueue(single, { autoTranslate: true, translationProviderId: tr.id });
  expect((await enqueue(single, {})).id).toBe(j.id);
  const done = await finished(j.id);
  expect(done).toMatchObject({ state: "succeeded", cueCount: 1, language: "ja", errorCode: null });
  const detail = await api("works/" + work);
  expect(detail.tracks.find((t: { id: string }) => t.id === track).subtitles[0].id).toBe(done.subtitleId);
  const sub = "subtitles/" + done.subtitleId;
  expect((await api(sub + "/cues")).cues[0].text).toBe("hello");
  const hit = await api(sub + "/translate", "POST", { cacheOnly: true }, guest);
  expect(hit.cached).toBe(true);
  expect(await api("asr/jobs/" + j.id + "/translate", "POST", { cacheOnly: true }, guest)).toEqual(hit);
  expect(hit.cues[0].translation).toBe("translated-0");
  expect(translations).toBe(1);
  const queued = await enqueue(online, { ...media, autoTranslate: true, language: null });
  expect(queued.language).toBeNull();
  const discovery = await finished(queued.id);
  const endpoint = "asr/jobs/" + discovery.id + "/translate";
  expect(await api(endpoint, "POST", { cacheOnly: true }, guest)).toMatchObject({
    cached: true, cues: [{ text: "hello", translation: "translated-0" }],
  });
  expect((await api(endpoint, "POST", { force: true }, guest)).cues[0].translation).toBe("translated-0");
  const before = calls.length;
  const batch = await enqueue("works/" + work + "/transcribe", {});
  expect(batch.skipped).toBe(2);
  expect(batch.jobs).toHaveLength(1);
  expect(batch.jobs[0].trackId).toBe(large);
  expect(await finished(batch.jobs[0].id)).toMatchObject({ state: "failed", errorCode: "FILE_TOO_LARGE" });
  expect(calls.length).toBe(before);
  const page = await api("asr/jobs?workId=" + work + "&limit=1");
  expect((await api("asr/jobs?workId=" + work + "&limit=1&cursor=" + page.nextCursor)).items[0].id).toBe(j.id);
  await api("admin/translation/providers/" + tr.id, "DELETE", undefined, admin, 204);
  const again = await finished((await enqueue(single, { autoTranslate: true, targetLang: "fr" })).id);
  expect(again).toMatchObject({
    state: "succeeded", errorCode: "TRANSLATION_NOT_CONFIGURED",
    subtitleId: done.subtitleId, cacheHash: done.cacheHash,
  });
  await api(path, "DELETE", undefined, admin, 204);
});

it("bounds discovery downloads, handles each response format and supports cancellation", async () => {
  const path = await add();
  const before = calls.length, reads = downloads;
  for (const hash of ["big", "unknown"]) {
    const j = await enqueue(online, { ...media, hash });
    expect((await finished(j.id)).errorCode).toBe("FILE_TOO_LARGE");
  }
  expect(downloads - reads).toBe(1);
  expect(calls.length).toBe(before);
  for (const [responseFormat, text] of [["verbose_json", "hello"], ["json", "plain"], ["vtt", "web"], ["srt", "srt"]]) {
    await api(path, "PATCH", { responseFormat });
    const j = await enqueue(online, media);
    expect(j.ephemeralKey).toBe("asmrone:12:12/audio");
    expect((await finished(j.id)).state).toBe("succeeded");
    const result = await api("asr/jobs/" + j.id + "/cues", "GET", undefined, guest);
    expect(result.cues[0].text).toBe(text);
    if (responseFormat === "json") expect(result.cues[0].endMs).toBe(4000);
    expect((await api("asr/jobs?ephemeralKey=" + j.ephemeralKey)).items[0].id).toBe(j.id);
  }
  const j = await enqueue(online, media);
  await api("asr/jobs/" + j.id + "/cancel", "POST", {}, guest);
  expect((await finished(j.id)).state).toBe("cancelled");
  await api(path, "DELETE", undefined, admin, 204);
});

it("forces a work, limits concurrent jobs to two and cancels a queued track", async () => {
  const path = await add();
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const inFlight = new Set<string>();
  const bothStarted = new Promise<void>(resolve => {
    hold = recording => {
      inFlight.add(recording);
      if (inFlight.size === 2) resolve();
      return blocked;
    };
  });
  try {
    const batch = await enqueue("works/" + work + "/transcribe", { force: true });
    expect(batch.skipped).toBe(0);
    expect(batch.jobs).toHaveLength(3);
    await bothStarted;
    const states = batch.jobs.map(({ id }: AsrJob) => app.db.asr.job(id).state);
    expect(states).toEqual(["running", "running", "queued"]);
    const third = batch.jobs[2];
    expect(third.trackId).toBe(large);
    await api("asr/jobs/" + third.id + "/cancel", "POST", {}, guest);
    release();
    const completed = await Promise.all(batch.jobs.slice(0, 2).map((j: AsrJob) => finished(j.id)));
    expect(completed).toMatchObject([{state:"succeeded"}, {state:"succeeded"}]);
    expect(completed[0].cacheHash).not.toBe(completed[1].cacheHash);
    expect((await finished(third.id)).state).toBe("cancelled");
    const source = String(app.db.library.work(work)!.source_id);
    await scanLibrary(app.db.library, source, await app.provider(source));
    const first = app.db.library.subtitles(batch.jobs[0].trackId);
    expect(first.filter((s) => s.state === "available")).toHaveLength(2);
  } finally {
    release();
    hold = undefined;
    await api(path, "DELETE", undefined, admin, 204);
  }
});

it("recovers an interrupted translation from disk without a second ASR upload", async () => {
  const path = await add();
  const p = app.db.asr.list()[0];
  const original = await finished((await enqueue(online, media)).id);
  expect(original.cacheHash).toBeTruthy();
  const tr = await api("admin/translation/providers", "POST", {
    protocol: "openai", name: "recovery", model: "test", baseUrl: remote, apiKey: key,
  }, admin, 201);
  const pending = app.db.asr.enqueue({ ephemeralKey: original.ephemeralKey! }, p, {
    autoTranslate: true, targetLang: "de", translationProviderId: tr.id,
  });
  const claimed = app.db.asr.claim()!;
  expect(claimed.id).toBe(pending.id);
  app.db.asr.save(claimed, original.cacheHash!, 1, "ja");
  expect(app.db.asr.job(pending.id).state).toBe("translating");
  const uploads = calls.length, before = translations;
  const config = app.config;
  await server.close();
  app = await bootstrap(config);
  server = createHttpServer(app);
  base = await listen(server.server);
  expect(await finished(pending.id)).toMatchObject({
    state: "succeeded", errorCode: null, cacheHash: original.cacheHash,
  });
  expect(calls.length).toBe(uploads);
  expect(translations).toBe(before + 1);
  await api("admin/translation/providers/" + tr.id, "DELETE", undefined, admin, 204);
  await api(path, "DELETE", undefined, admin, 204);
});
