import { setTimeout as sleep } from "node:timers/promises";
import { findCodes, type ScrapeInput } from "@murmur/shared";
import { StorageError } from "../storage/types.js";
import { DLsiteScraper } from "./dlsite.js";
import { syncSubtitles } from "./subtitle-sync.js";
import { AsmrOneScraper } from "./asmrone.js";
import { CoverCache } from "./cover-cache.js";
import { bounded, localMetadata } from "./local-parser.js";
import type { App, MetadataScraper, ScrapeCandidate, ScrapeResult } from "./types.js";
export class ScraperPipeline {
  readonly covers: CoverCache;
  private next = new Map<string, number>();
  constructor(
    private app: App,
    private plugins: MetadataScraper[] = [
      new DLsiteScraper(app.http, app.config.dlsiteBaseUrl, (url, signal) =>
        this.throttle(url, signal),
      ),
      new AsmrOneScraper(app.http, app.config.asmroneBaseUrls),
    ],
  ) {
    this.covers = new CoverCache(app.config.dataDir, app.db.metadata, app.http);
  }
  private async throttle(url: string, signal?: AbortSignal) {
    const domain = new URL(url).hostname,
      now = Date.now(),
      start = Math.max(now, this.next.get(domain) ?? 0);
    this.next.set(domain, start + 1000);
    if (start > now) await sleep(start - now, undefined, { signal });
  }
  async run(
    id: string,
    policy: ScrapeInput = {},
    signal?: AbortSignal,
    lease?: string,
  ): Promise<ScrapeResult> {
    const { library, metadata, sources } = this.app.db,
      w = library.work(id);
    if (w?.state !== "available") throw Error("NOT_FOUND");
    const source = String(w.source_id),
      snapshot = sources.get(source),
      config = JSON.parse(String(snapshot?.config_json));
    const p = await this.app.provider(source, signal),
      root = String(w.root_key),
      tracks = library.tracks(id).filter((t) => t.state === "available");
    const local = await localMetadata(p, root, String(tracks[0]?.file_key ?? ""), signal);
    const codes = findCodes(
      [root.split("/").pop(), ...tracks.map((t) => String(t.file_key).slice(root.length))].join(
        " ",
      ),
    );
    const code = codes[0],
      remote: ScrapeCandidate[] = [],
      review: ScrapeCandidate[] = [];
    const plugins = this.plugins.map((plugin) =>
      plugin instanceof AsmrOneScraper && config.baseUrls
        ? new AsmrOneScraper(this.app.http, config.baseUrls)
        : plugin,
    );
    const asmr = plugins.find((p): p is AsmrOneScraper => p instanceof AsmrOneScraper);
    const online =
      config.online !== false && (!policy.providers || policy.providers.includes("asmrone"));
    if (!codes.length && config.titleSearch === true && online && asmr) {
      await this.throttle(asmr.baseUrl, signal);
      review.push(
        ...(await asmr.searchByTitle(
          String(local.fields.title ?? local.audioTags.fields.title ?? w.title),
          local.fields.circles?.[0] ?? local.audioTags.fields.circles?.[0],
          signal,
        )),
      );
    }
    let failure: unknown;
    if (codes.length > 1)
      for (const c of codes)
        review.push({
          provider: "filename",
          code: c,
          confidence: 0.6,
          fields: { title: String(w.title) },
        });
    if (codes.length === 1 && config.online !== false) {
      for (const plugin of plugins) {
        if (snapshot?.kind === "asmrone" && !policy.providers && plugin.name !== "asmrone")
          continue;
        if (!plugin.supports(code) || (policy.providers && !policy.providers.includes(plugin.name)))
          continue;
        try {
          await this.throttle(plugin.baseUrl, signal);
          const r = await plugin.scrape(code, signal);
          if (!r) continue;
          if (r.code !== code) {
            const sameTitle = r.fields.title === (local.fields.title ?? w.title);
            const sameCircle =
              Array.isArray(local.fields.circles) &&
              local.fields.circles.some((v) => r.fields.circles?.includes(v));
            r.confidence = Math.min(r.confidence, sameTitle && sameCircle ? 0.8 : 0.6);
          }
          if (r.confidence >= 0.9) remote.push(r);
          else
            review.push({
              provider: r.provider,
              fields: r.fields,
              confidence: r.confidence,
              code: r.code,
            });
        } catch (e) {
          signal?.throwIfAborted();
          failure ??= e;
        }
      }
    }
    const score =
      remote[0]?.confidence ??
      review[0]?.confidence ??
      (local.fields.title || local.audioTags.fields.title || code ? 1 : 0.6);
    const fields: Parameters<typeof metadata.save>[2] = {};
    const selected = (k: string) =>
      !policy.fields ||
      policy.fields.includes(k) ||
      policy.fields.includes(k === "release_date" ? "releaseDate" : k === "cover_id" ? "cover" : k);
    if (
      codes.length === 1 &&
      w.external_code !== code &&
      (!policy.fields || policy.fields.includes("externalCode"))
    )
      fields.external_code = { provider: "filename", confidence: 1, value: code };
    for (const r of [
      { provider: "nfo", fields: local.fields, confidence: 1 },
      ...remote,
      { provider: "embedded", fields: local.audioTags.fields, confidence: 1 },
    ]) {
      for (const [k, value] of Object.entries(r.fields))
        if (selected(k) && value.length && !fields[k])
          fields[k] = { value, provider: r.provider, confidence: r.confidence };
    }
    if (
      selected("cover_id") &&
      !metadata.fields(id).some((f) => f.field === "cover_id" && f.locked)
    ) {
      const loaders: Array<[string, () => Promise<string>]> = [];
      if (local.image) loaders.push(["local", () => this.covers.local(p, local.image!, signal)]);
      if (local.audioTags.cover)
        loaders.push(["embedded", () => this.covers.save(local.audioTags.cover!)]);
      for (const r of remote)
        if (r.coverUrl)
          loaders.push([
            r.provider,
            async () => {
              await this.throttle(r.coverUrl!, signal);
              const plugin = plugins.find((p) => p.name === r.provider);
              if (
                plugin instanceof AsmrOneScraper &&
                r.numericId != null &&
                new URL(r.coverUrl!).pathname === "/api/cover/" + r.numericId + ".jpg"
              ) {
                const response = await plugin.client.cover(r.numericId, signal);
                return this.covers.save(await bounded(response, 8 * 1024 * 1024));
              }
              return this.covers.download(
                r.coverUrl!,
                signal,
                plugin instanceof AsmrOneScraper
                  ? plugin.client.mediaOrigin(r.coverUrl!)
                  : plugin
                    ? new URL(plugin.baseUrl).origin
                    : "",
                plugin instanceof AsmrOneScraper?"asmrone":"dlsite",
              );
            },
          ]);
      for (const [provider, load] of loaders) {
        try {
          fields.cover_id = { value: await load(), provider, confidence: 1 };
          break;
        } catch (e) {
          signal?.throwIfAborted();
          if (e instanceof StorageError && e.retryable) failure ??= e;
        }
      }
    }
    const hit = remote.find((r) => r.provider === "asmrone");
    const explicit = policy.subtitles === true || policy.fields?.includes("subtitles");
    let cached: Awaited<ReturnType<typeof syncSubtitles>> = [];
    if (
      asmr &&
      online &&
      codes.length === 1 &&
      asmr.supports(code) &&
      config.autoSubtitles !== false &&
      policy.subtitles !== false &&
      (hit?.hasSubtitle || explicit)
    ) {
      try {
        cached = await syncSubtitles(
          this.app,
          asmr.client,
          id,
          hit?.numericId ?? Number(code.slice(2)),
          signal,
        );
      } catch (e) {
        signal?.throwIfAborted();
        failure ??= e;
      }
    }
    signal?.throwIfAborted();
    const current = sources.get(source);
    if (
      !current?.enabled ||
      current.root !== snapshot?.root ||
      current.config_json !== snapshot.config_json
    )
      throw Error("SOURCE_DISABLED");
    if (!failure && score >= 0.9 && (!review.length || remote.length))
      fields.confidence = { value: score, provider: "pipeline", confidence: score };
    if (Object.keys(fields).length) metadata.save(id, Number(w.revision), fields, false, lease);
    for (const sub of cached) library.cacheSubtitle(id, sub);
    if (failure) throw failure;
    if (!review.length && !code && !local.fields.title && !local.audioTags.fields.title)
      review.push({ provider: "filename", confidence: score, fields: { title: String(w.title) } });
    return { confidence: score, candidates: review };
  }
}
export class ScrapeQueue {
  private tasks = new Map<string, { controller: AbortController; promise: Promise<void> }>();
  private timer?: NodeJS.Timeout;
  constructor(
    private app: App,
    readonly pipeline = new ScraperPipeline(app),
  ) {}
  start() {
    if (!this.timer) this.timer = setInterval(() => this.tick(), 200).unref();
    this.tick();
  }
  enqueue(work: string, policy: ScrapeInput = {}) {
    return this.app.db.metadata.enqueue(work, policy);
  }
  cancel(id: string) {
    this.app.db.metadata.cancel(id);
    this.tasks.get(id)?.controller.abort();
  }
  async stop() {
    clearInterval(this.timer);
    this.timer = undefined;
    for (const t of this.tasks.values()) t.controller.abort();
    await Promise.allSettled([...this.tasks.values()].map((t) => t.promise));
  }
  tick() {
    const meta = this.app.db.metadata;
    while (this.tasks.size < 2) {
      const job = meta.claim();
      if (!job) return;
      const id = String(job.id),
        token = String(job.lease_token),
        attempt = Number(job.attempts),
        controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(55000)]);
      const promise = this.pipeline
        .run(String(job.work_id), JSON.parse(String(job.policy_json)), signal, token)
        .then((r) => {
          meta.settle(id, token, null, undefined, r.confidence, r.candidates);
        })
        .catch((e) => {
          const retry = e instanceof StorageError ? e.retryable : true;
          const after = String(e?.retryAfter ?? ""),
            delay = /^\d{1,8}$/.test(after)
              ? Number(after) * 1000
              : Date.parse(after) - Date.now() || 0;
          const at = controller.signal.aborted
            ? Date.now()
            : retry && attempt <= 3
              ? Date.now() +
                Math.max(delay, 1000 * 2 ** (attempt - 1) + Math.floor(Math.random() * 250))
              : undefined;
          meta.settle(id, token, e instanceof StorageError ? e.message : "SCRAPE_FAILED", at);
        })
        .finally(() => this.tasks.delete(id));
      this.tasks.set(id, { controller, promise });
    }
  }
}
