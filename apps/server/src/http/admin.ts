import * as api from "@murmur/shared";
import { z } from "zod";
import type { ServerResponse } from "node:http";
import type { CloudDriveAdapter } from "../storage/types.js";
import { scanLibrary } from "../library/scanner.js";
import { ScrapeQueue } from "../scraping/pipeline.js";
import type { App } from "../scraping/types.js";
import { mirrors } from "../scraping/asmrone-client.js";
import { source as sourceView, scan, job, need, views, pagination, seal, unseal } from "./views.js";
const strings = z.array(z.string().trim().min(1));
const manual = z
  .strictObject({
    title: z.string().trim().min(1),
    summary: z.string().nullable(),
    releaseDate: z.iso.date().nullable(),
    release_date: z.iso.date().nullable(),
    rating: z.string().min(1).nullable(),
    tags: strings,
    circles: strings,
    vas: strings,
    cover_id: z.uuid().nullable(),
  })
  .partial();
export class Admin {
  private scans = new Map<
    string,
    { source: string; controller: AbortController; promise: Promise<void> }
  >();
  private pending = new Map<string, string>();
  constructor(
    private app: App,
    readonly queue = new ScrapeQueue(app),
  ) {}
  async stop() {
    for (const t of this.scans.values()) t.controller.abort();
    await Promise.allSettled([
      this.queue.stop(),
      ...[...this.scans.values()].map((t) => t.promise),
    ]);
  }
  private start(id: string, mode: api.ScanInput["mode"]) {
    const { library: l, sources } = this.app.db;
    for (const [key, t] of this.scans) if (t.source === id) return scan(need(l.scan(key)));
    const config = JSON.parse(String(need(sources.get(id)).config_json));
    const ref = l.start(id),
      controller = new AbortController(),
      signal = controller.signal;

    const promise = (async () => {
      try {
        const p = await this.app.provider(id, signal);
        await scanLibrary(l, id, p, { signal, scan: ref, mode, workDepth: config.workDepth });
      } catch {
        l.fail(ref.id, signal.aborted);
      }
    })().finally(() => this.scans.delete(ref.id));
    this.scans.set(ref.id, { source: id, controller, promise });
    return scan(need(l.scan(ref.id)));
  }
  async handle(
    method: string,
    url: URL,
    res: ServerResponse,
    user: string,
    session: string,
    body: unknown,
    signal: AbortSignal,
  ) {
    const { db, config, registry } = this.app,
      { sources: s, metadata: m, library: l } = db;
    const source = (row: Parameters<typeof sourceView>[0]) => sourceView(row, config.asmroneBaseUrls ?? mirrors);
    const { page, limit, last, encode } = pagination(url, user);
    const path = url.pathname.slice(8),
      q = url.searchParams;
    const route =
      method + " " + path.replace(/^(sources|scans|works|scrape-jobs)\/[^/]+/, "$1/:id");
    const id = path.split("/")[1];
    if (route.includes("sources/:id")) need(s.get(id));
    const cloud = async (key: string) => {
      need(s.get(key));
      const p = await this.app.provider(key, signal);
      if (!("beginAuth" in p)) throw Error("BAD_PROVIDER");
      return p as CloudDriveAdapter;
    };
    switch (route) {
      case "GET sources":
        return page(s.withCounts(), source);
      case "POST sources":
      case "PATCH sources/:id": {
        const old = method === "PATCH" ? need(s.get(id)) : undefined;
        const patch = old ? api.SourceInput.partial().extend({
          enabled: z.boolean().optional(),
          clearOptions: z.array(z.enum(["query", "baseUrls"])).optional(),
        }).parse(body) : undefined;
        const toggle = () => {
          if (patch?.enabled === undefined) return;
          if (!patch.enabled)
            for (const t of this.scans.values()) if (t.source === id) t.controller.abort();
          s.setEnabled(id, patch.enabled);
        };
        if (patch?.enabled !== undefined && Object.keys(patch).length === 1) {
          toggle();
          return source(need(s.withCounts(id)[0]));
        }
        const input = api.SourceInput.parse(
          old
            ? {
                ...old,
                ...patch,
                config: { ...JSON.parse(String(old.config_json)), ...patch?.config },
              }
            : body,
        );
        if (old?.kind === "asmrone" && input.kind === "asmrone") {
          for (const key of patch?.clearOptions ?? []) delete input.config[key];
        }
        const { credentials, ...data } = input;
        if (!old && data.kind === "asmrone") data.config.autoScrape ??= true;
        if (credentials && !config.key) throw Error("KEY_UNAVAILABLE");
        z.object({
          autoScrape: z.boolean().optional(),
          online: z.boolean().optional(),
          workDepth: z.int().min(0).max(32).optional(),
          directHosts: strings.optional(),
        }).parse(data.config);
        registry
          .describe(data.kind)
          .schema.parse(this.app.options(data.kind, data.root, data.config));
        if (data.kind === "local") {
          const local = await registry
            .describe("local")
            .create(
              { root: data.root },
              { http: this.app.http, now: Date.now, signal, secret: () => null, save: () => {} },
            );
          try {
            await local.probe(signal);
          } finally {
            local.dispose();
          }
        }
        if (old && old.kind !== data.kind) throw Error("BAD_PROVIDER");
        if (
          old?.secret_ref &&
          !credentials &&
          JSON.stringify(this.app.options(data.kind, data.root, data.config)) !==
            JSON.stringify(
              this.app.options(data.kind, String(old.root), JSON.parse(String(old.config_json))),
            )
        )
          throw Error("BAD_CREDENTIAL_SCOPE");
        const key = old ? id : s.create(data);
        if (old && !s.update(key, data)) throw Error("VERSION_CONFLICT");
        if (patch?.enabled) toggle();
        if (credentials) s.saveSecret(key, config.key!, config.keyVersion, credentials, false, true);
        if (patch?.enabled === false) toggle();
        if (!old) res.statusCode = 201;
        return source(need(s.withCounts(key)[0]));
      }
      case "GET sources/:id":
        return source(need(s.withCounts(id)[0]));
      case "DELETE sources/:id":
        need(s.get(id));
        for (const t of this.scans.values()) if (t.source === id) t.controller.abort();
        s.remove(id);
        return;
      case "POST sources/:id/probe":
        return (await this.app.provider(id, signal)).probe(signal);
      case "GET sources/:id/entries": {
        const scope = "entry:" + user + ":" + id;
        const parent = q.get("parent");
        const result = await (
          await this.app.provider(id, signal)
        ).list(parent ? unseal(scope, parent) : "", last, limit, signal);
        return {
          items: result.items.map((v) => api.Entry.parse({ ...v, key: seal(scope, v.key) })),
          nextCursor: encode(result.nextCursor),
        };
      }
      case "POST sources/:id/oauth/start": {
        const url = (await cloud(id)).beginAuth(session);
        this.pending.set(id, need(new URL(url).searchParams.get("state")));
        return { url };
      }
      case "GET oauth/callback": {
        const key = need([...this.pending].find(([, state]) => state === q.get("state")))[0];
        await (await cloud(key)).completeAuth(url.href, session);
        this.pending.delete(key);
        return source(need(s.withCounts(key)[0]));
      }
      case "POST sources/:id/oauth/revoke":
        await (await cloud(id)).revoke();
        this.pending.delete(id);
        return;
      case "POST sources/:id/scans": {
        const { mode } = api.ScanInput.parse({
          mode: "full",
          ...api.ScanInput.partial().parse(body),
        });
        res.statusCode = 202;
        return this.start(id, mode);
      }
      case "POST scans/:id/cancel":
        this.scans.get(id)?.controller.abort();
        l.fail(id, true);
        return scan(need(l.scan(id)));
      case "GET scans/:id":
        return scan(need(l.scan(id)));
      case "POST works/:id/scrape":
        need(l.work(id));
        res.statusCode = 202;
        return job(this.queue.enqueue(id, api.ScrapeInput.parse(body)));
      case "GET scrape-jobs":
        return page(m.jobs(), job);
      case "POST scrape-jobs/:id/cancel":
        this.queue.cancel(id);
        return job(need(m.job(id)));
      case "GET scrape-jobs/:id":
        return job(need(m.job(id)));
      case "PATCH works/:id/metadata": {
        need(l.work(id));
        const input = api.MetadataInput.parse(body),
          fields: Parameters<typeof m.save>[2] = {};
        const key = (s: string) => (s === "releaseDate" ? "release_date" : s);
        const locked = input.lockedFields.map(key);
        const current = views(this.app, user).work(id);
        for (const k of locked) {
          if (!Object.hasOwn(manual.shape, k)) throw Error("BAD_FIELD");
          if (m.fields(id).some((f) => f.field === k)) continue;
          const value =
            k === "tags" || k === "vas" || k === "circles"
              ? current[k].map((x) => x.name)
              : l.work(id)![k];
          fields[k] = { value, provider: "manual", confidence: 1, locked: true };
        }
        for (const f of m.fields(id))
          if (!!f.locked !== locked.includes(String(f.field)))
            fields[String(f.field)] = {
              value: JSON.parse(String(f.value_json)),
              provider: String(f.provider),
              confidence: Number(f.confidence),
              locked: !f.locked,
            };
        for (const [k, value] of Object.entries(manual.parse(input.fields))) {
          if (k === "cover_id" && value) need(m.cover(String(value)));
          fields[key(k)] = {
            value,
            provider: "manual",
            confidence: 1,
            locked: locked.includes(key(k)),
          };
        }
        m.save(id, input.revision, fields, true, undefined, input.reviewJobId);
        return {
          ...views(this.app, user).work(id),
          metadataFields: m.fields(id).map((f) => ({
            field: f.field,
            provider: f.provider,
            locked: !!f.locked,
            confidence: f.confidence,
          })),
        };
      }
      default:
        throw Error("NOT_FOUND");
    }
  }
}
