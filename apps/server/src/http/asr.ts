import { resolveSource } from "../scraping/discovery-source.js";
import * as api from "@murmur/shared";
import type { ServerResponse } from "node:http";
import { AsrClient, buildTestWav } from "../asr/client.js";
import { cachedCues, type AsrQueue } from "../asr/queue.js";
import type { App } from "../scraping/types.js";
import { availableTrack } from "./media.js";
import { pagination } from "./views.js";

export function asrRoutes(app: App, queue: AsrQueue) {
  const { asr: repo, library } = app.db;
  function provider(input: api.TranscribeInput) {
    const p = repo.list().find((p) => p.enabled && (!input.providerId || input.providerId === p.id));
    if (!p) throw Error(input.providerId ? "UNKNOWN_PROVIDER" : "ASR_NOT_CONFIGURED");
    return p;
  }

  return async (route: string, method: string, body: unknown, res: ServerResponse,
                signal: AbortSignal, url: URL, user: string) => {
    const admin = route.match(/^admin\/asr\/providers(?:\/([^/]+)(\/test)?)?$/);
    if (admin) {
      const [, id, test] = admin;
      if (!id && method === "GET") return { items: repo.list() };
      if (!id && method === "POST") {
        const p = repo.create(api.AsrProviderInput.parse(body), app.config);
        res.statusCode = 201;
        return p;
      }
      if (id && test && method === "POST") {
        const p = repo.get(id), start = Date.now();
        const result = await new AsrClient(app.http).transcribe(
          p, repo.secret(id, app.config), buildTestWav(), "test.wav", signal, 300, true,
        );
        return { ok: true, model: p.model, latencyMs: Date.now() - start, cueCount: result.cues.length };
      }
      if (id && !test && method === "PATCH")
        return repo.update(id, api.AsrProviderPatch.parse(body), app.config);
      if (id && !test && method === "DELETE") return repo.remove(id);
      throw Error("NOT_FOUND");
    }
    if (method === "GET" && route === "asr/status") {
      const providers = repo.list().filter((p) => p.enabled);
      return api.AsrStatus.parse({
        configured: !!providers.length, defaultProviderId: providers[0]?.id ?? null, providers,
      });
    }
    if (method === "GET" && route === "asr/jobs") {
      const { limit, last, encode } = pagination(url, user);
      const page = repo.jobs(api.AsrJobsQuery.parse({
        ...Object.fromEntries(url.searchParams), limit, cursor: last,
      }));
      return { items: page.items, nextCursor: encode(page.nextCursor ?? undefined) };
    }
    const job = route.match(/^asr\/jobs\/([^/]+)(?:\/(cancel|cues))?$/);
    if (job) {
      const [, id, action] = job;
      if (method === "POST" && action === "cancel") return queue.cancel(id);
      if (method === "GET") {
        const j = repo.job(id);
        if (!action) return j;
        if (action === "cues")
          return { lang: j.language, offsetMs: 0, cues: await cachedCues(app, j, signal) };
      }
      throw Error("NOT_FOUND");
    }
    if (method !== "POST") throw Error("NOT_FOUND");
    const local = route.match(/^(tracks|works)\/([^/]+)\/transcribe$/);
    let result: api.AsrJob | api.WorkTranscribeResult;
    if (local?.[1] === "tracks") {
      const trackId = local[2], { t } = availableTrack(app, trackId);
      const input = api.TranscribeInput.parse(body);
      result = repo.enqueue({ trackId, workId: String(t.work_id) }, provider(input), input);
    } else if (local) {
      const workId = local[2], work = library.work(workId);
      if (work?.state !== "available" || !app.db.sources.get(String(work.source_id))?.enabled)
        throw Error("NOT_FOUND");
      const input = api.WorkTranscribeInput.parse(body), p = provider(input);
      const jobs: api.AsrJob[] = [];
      let skipped = 0;
      for (const t of library.tracks(workId)) {
        const trackId = String(t.id);
        if (t.state !== "available" ||
            (!input.force && library.subtitles(trackId).some((s) => s.state === "available"))) {
          skipped++;
          continue;
        }
        jobs.push(repo.enqueue({ workId, trackId }, p, input));
      }
      result = { workId, jobs, skipped };
    } else if (route === "discover/asmrone/transcribe") {
      const input = api.DiscoverTranscribeInput.parse(body);
      const work = Number(input.workId);
      if (!Number.isSafeInteger(work)) throw Error("BAD_ID");
      const { id } = resolveSource(app, input.sourceId);
      const ephemeralKey = "asmrone:" + work + ":" + input.hash + (id ? ":" + id : "");
      result = repo.enqueue({ ephemeralKey }, provider(input), input);
    } else throw Error("NOT_FOUND");
    queue.pump();
    res.statusCode = 202;
    return result;
  };
}
