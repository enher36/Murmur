import { cachedCues } from "../asr/queue.js";
import * as api from "@murmur/shared";
import type { ServerResponse } from "node:http";
import type { App } from "../scraping/types.js";
import { AsmrOneClient } from "../scraping/asmrone-client.js";
import { Translator } from "../translation/translator.js";
import { librarySubtitle } from "./media.js";
import { onlineSubtitle } from "./discover.js";

export function translationRoutes(app: App, engine = new Translator(app)) {
  const repo = app.db.translations;
  return async (
    route: string,
    method: string,
    body: unknown,
    res: ServerResponse,
    signal: AbortSignal,
  ) => {
    const admin = route.match(/^admin\/translation\/providers(?:\/([^/]+)(\/test)?)?$/);
    if (admin) {
      const [, id, test] = admin;
      if (!id && method === "GET") return { items: repo.list() };
      if (!id && method === "POST") {
        const provider = repo.create(api.TranslationProviderInput.parse(body), app.config);
        res.statusCode = 201;
        return provider;
      }
      if (id && test && method === "POST") return engine.testProvider(id, signal);
      if (id && !test && method === "PATCH")
        return repo.update(id, api.TranslationProviderPatch.parse(body), app.config);
      if (id && !test && method === "DELETE") return repo.remove(id);
      throw Error("NOT_FOUND");
    }
    if (method === "GET" && route === "translation/status") {
      const providers = repo.list().filter((p) => p.enabled);
      return api.TranslationStatus.parse({
        configured: !!providers.length,
        defaultProviderId: providers[0]?.id ?? null,
        defaultTargetLang: providers[0]?.targetLang ?? "zh-CN",
        providers,
      });
    }
    if (method !== "POST") throw Error("NOT_FOUND");
    const local = route.match(/^subtitles\/([^/]+)\/translate$/);
    let cues: api.Cue[], options: api.TranslateInput;
    const job = route.match(/^asr\/jobs\/([^/]+)\/translate$/);
    if (job) {
      options = api.TranslateInput.parse(body);
      const completed = app.db.asr.job(job[1]);
      if (completed.state !== "succeeded") throw Error("NOT_FOUND");
      cues = await cachedCues(app, completed, signal);
    } else if (local) {
      options = api.TranslateInput.parse(body);
      cues = (await librarySubtitle(app, local[1], signal)).cues;
    } else if (route === "discover/asmrone/subtitle/translate") {
      const input = api.DiscoverTranslateInput.parse(body);
      options = input;
      const client = new AsmrOneClient(app.http, app.config.asmroneBaseUrls);
      cues = (await onlineSubtitle(client, String(input.workId), input.hash, signal)).cues;
    } else throw Error("NOT_FOUND");
    const { translations, ...meta } = await engine.translate(cues, options, signal);
    return {
      ...meta,
      cues: translations && cues.map((cue, i) => ({ ...cue, translation: translations[i] })),
    };
  };
}
