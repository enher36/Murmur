import { readFile } from "node:fs/promises";
import { parseSubtitle, type AsrJob } from "@murmur/shared";
import { availableTrack } from "../http/media.js";
import { resolveSource } from "../scraping/discovery-source.js";
import { flatten } from "../scraping/asmrone-client.js";
import { bounded, readFilePart } from "../scraping/local-parser.js";
import { storeSubtitle, subtitlePath } from "../scraping/subtitle-sync.js";
import type { App } from "../scraping/types.js";
import { check } from "../storage/types.js";
import type { Translator } from "../translation/translator.js";
import { formatWebVtt } from "./cleaner.js";
import { AsrClient } from "./client.js";

async function audio(app: App, job: AsrJob, max: number, signal: AbortSignal) {
  function size(bytes?: number) {
    if (bytes != null && bytes > max) throw Error("FILE_TOO_LARGE");
  }
  if (job.trackId) {
    const { t, s } = availableTrack(app, job.trackId);
    size(Number(t.size_bytes));
    const provider = await app.provider(String(s.id), signal);
    const name = String(t.file_key);
    const entry = await provider.stat(name, signal);
    size(entry.size);
    return {
      name, duration: entry.durationMs ?? Number(t.duration_ms),
      data: await readFilePart(provider, name, max, signal),
    };
  }
  const [, work, hash, sourceId] = job.ephemeralKey!.split(":");
  const remote = resolveSource(app, sourceId).client;
  const nodes = await remote.tracks(Number(work), signal);
  const node = Array.from(flatten(nodes)).find((n) => n.type === "audio" && n.hash === hash);
  if (!node?.mediaStreamUrl) throw Error("NOT_FOUND");
  size(node.size);
  const stream = check(await remote.openMediaStream(node.mediaStreamUrl, { signal }));
  if (Number(stream.headers["content-length"]) > max) {
    stream.destroy();
    throw Error("FILE_TOO_LARGE");
  }
  return {
    name: node.title, duration: Number(node.duration) * 1000,
    data: await bounded(stream, max),
  };
}

export async function cachedCues(app: App, job: AsrJob, signal: AbortSignal) {
  if (!job.cacheHash) throw Error("NOT_FOUND");
  const text = await readFile(subtitlePath(app.config.dataDir, job.cacheHash), { signal, encoding: "utf8" });
  return parseSubtitle(text, "vtt");
}

const publicErrors = new Set([
  "ASR_AUTH_FAILED", "ASR_INVALID_RESPONSE", "ASR_UPSTREAM_ERROR", "ASR_NO_SPEECH",
  "FILE_TOO_LARGE", "KEY_UNAVAILABLE", "UNKNOWN_PROVIDER", "NOT_FOUND",
  "SSRF_BLOCKED", "UPSTREAM_TIMEOUT", "SUBTITLE_LIMIT",
]);

export class AsrQueue {
  private running = new Map<string, { controller: AbortController; task: Promise<void> }>();
  private stopped = true;

  constructor(private app: App, private translator: Translator) {}

  start() {
    if (!this.stopped) return;
    this.app.db.asr.recover();
    this.stopped = false;
    this.pump();
  }

  pump() {
    while (!this.stopped && this.running.size < 2) {
      const job = this.app.db.asr.claim();
      if (!job) break;
      const controller = new AbortController();
      const task = this.run(job, controller.signal).finally(() => {
        this.running.delete(job.id);
        this.pump();
      });
      this.running.set(job.id, { controller, task });
    }
  }

  cancel(id: string) {
    this.running.get(id)?.controller.abort();
    this.app.db.asr.finish(id, "cancelled");
    return this.app.db.asr.job(id);
  }

  async stop() {
    this.stopped = true;
    for (const { controller } of this.running.values()) controller.abort();
    await Promise.allSettled([...this.running.values()].map((v) => v.task));
  }

  private async recognize(job: AsrJob, signal: AbortSignal) {
    const { db, config, http } = this.app;
    const p = db.asr.get(job.providerId);
    if (!p.enabled) throw Error("UNKNOWN_PROVIDER");
    const key = db.asr.secret(p.id, config);
    const file = await audio(this.app, job, p.maxFileBytes, signal);
    const result = await new AsrClient(http).transcribe(
      { ...p, language: job.language }, key, file.data, file.name, signal, file.duration,
    );
    if (!result.cues.length) throw Error("ASR_NO_SPEECH");
    const vtt = formatWebVtt(result.cues);
    const cues = parseSubtitle(vtt, "vtt");
    if (cues.length !== result.cues.length) throw Error("ASR_INVALID_RESPONSE");
    signal.throwIfAborted();
    const hash = await storeSubtitle(config.dataDir, Buffer.from(vtt));
    signal.throwIfAborted();
    db.asr.save(job, hash, cues.length, result.language ?? job.language);
    return cues;
  }

  private async run(job: AsrJob, signal: AbortSignal) {
    const repo = this.app.db.asr;
    let translating = !!job.cacheHash;
    try {
      // A recovered translation already has a committed transcript.
      const cues = job.cacheHash
        ? await cachedCues(this.app, job, signal)
        : await this.recognize(job, signal);
      if (!job.autoTranslate) return;
      translating = true;
      await this.translator.translate(cues, {
        targetLang: job.targetLang ?? undefined,
        providerId: job.translationProviderId ?? undefined,
      }, signal);
      signal.throwIfAborted();
      repo.finish(job.id, "succeeded");
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      if (signal.aborted) repo.finish(job.id, "cancelled");
      else if (translating) repo.finish(job.id, "succeeded",
        code === "TRANSLATION_NOT_CONFIGURED" ? code : "TRANSLATION_FAILED");
      else repo.finish(job.id, "failed", code === "BODY_LIMIT" ? "FILE_TOO_LARGE" :
        publicErrors.has(code) ? code : "ASR_FAILED");
    }
  }
}
