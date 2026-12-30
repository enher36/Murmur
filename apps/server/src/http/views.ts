import type { SQLOutputValue } from "node:sqlite";
import * as api from "@murmur/shared";
import { randomBytes } from "node:crypto";
import { encrypt, decrypt, tokenDigest } from "../security/crypto.js";
import type { App } from "../scraping/types.js";
export type Row = Record<string, SQLOutputValue>;
export function need<T>(v: T | undefined | null): T {
  if (v == null) throw Error("NOT_FOUND");
  return v;
}
export function camel(row: Row) {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row))
    out[k.replace(/_([a-z])/g, (_, c) => c.toUpperCase())] = [
      "enabled",
      "available",
      "completed",
    ].includes(k)
      ? !!v
      : v;
  return out;
}
export function source(r: Row, defaults: string[]) {
  const {
    autoScrape = false,
    online = true,
    titleSearch,
    autoSubtitles,
    codes,
    query,
    subtitleOnly,
    maxWorks,
    baseUrls,
    workDepth,
    directHosts,
  } = JSON.parse(String(r.config_json));
  const root = String(r.root ?? "");
  // Keep absolute filesystem paths and server addresses out of the DTO.
  const rootLabel = r.kind === "local" ? "…/" + (root.split(/[\\/]/).filter(Boolean).pop() ?? "")
    : /^https?:/i.test(root) ? new URL(root).pathname : root;
  return api.Source.parse({
    ...camel(r), rootLabel,
    mirrorCount: r.kind === "asmrone" ? (baseUrls ?? defaults).length : undefined,
    config: {
      titleSearch,
      autoSubtitles,
      codes,
      query,
      subtitleOnly,
      maxWorks,
      baseUrls,
      autoScrape,
      online,
      ...(workDepth !== undefined ? { workDepth } : {}),
      ...(directHosts ? { directHosts } : {}),
    },
  });
}
export const scan = (r: Row) =>
  api.Scan.parse({
    ...camel(r),
    seen: 0,
    added: 0,
    errors: 0,
    ...JSON.parse(String(r.counters_json)),
    errorCode: r.error_code ?? undefined,
  });
export const job = (r: Row) =>
  api.ScrapeJob.parse({
    ...camel(r),
    candidates: JSON.parse(String(r.candidates_json)),
    confidence: r.confidence ?? undefined,
    errorCode: r.error_code ?? undefined,
  });
export const resume = (r?: Row) => (r ? api.WorkResume.parse(camel(r)) : null);
export const progress = (r?: Row) => (r ? api.PlaybackProgress.parse(camel(r)) : null);
export function views({ db }: App, user: string) {
  const { personal, metadata, library } = db;
  function playlist(id: string) {
    const { list, items } = personal.playlist(user, id);
    return api.Playlist.parse({ ...camel(list), items: items.map(camel) });
  }
  function work(id: string, detail = true) {
    const w = need(library.work(id));
    if (!db.sources.get(String(w.source_id))?.enabled) throw Error("NOT_FOUND");
    const tracks = detail
      ? library.tracks(id).map((t) => ({
          ...camel(t),
          subtitles: library
            .subtitles(String(t.id))
            .filter((x) => x.state === "available")
            .map(camel),
        }))
      : undefined;
    return api.Work.parse({
      ...camel(w),
      tags: metadata.entities("tags", id),
      circles: metadata.entities("circles", id),
      vas: metadata.entities("vas", id),
      tracks,
      lockedFields: detail
        ? metadata
            .fields(id)
            .filter((f) => f.locked)
            .map((f) => String(f.field))
        : undefined,
      favorite: personal.isFavorite(user, id),
      resume: resume(personal.progress(user, id).resume),
    });
  }
  return { playlist, work };
}
// Provider cursors can contain private Graph URLs. Bind opaque handles to their resource.
const handleKey = randomBytes(32);
export function seal(scope: string, value: string) {
  const { nonce, authTag, ciphertext } = encrypt(handleKey, scope, 1, value);
  return Buffer.concat([nonce, authTag, ciphertext]).toString("base64url");
}
export function unseal(scope: string, handle: string) {
  try {
    const b = Buffer.from(handle, "base64url");
    return decrypt(handleKey, scope, {
      keyVersion: 1,
      nonce: b.subarray(0, 12),
      authTag: b.subarray(12, 28),
      ciphertext: b.subarray(28),
    });
  } catch {
    throw Error("BAD_CURSOR");
  }
}
export function pagination(url: URL, user: string) {
  const q = new URLSearchParams(url.searchParams),
    { limit, cursor } = api.PageQuery.parse({
      limit: q.has("limit") ? Number(q.get("limit")) : undefined,
      cursor: q.get("cursor") ?? undefined,
    });
  q.delete("cursor");
  q.sort();
  const filter = tokenDigest(user + url.pathname + "?" + q);
  const last = cursor ? unseal(filter, cursor) : undefined;
  const encode = (last?: string) => (last ? seal(filter, last) : null);
  function page<T extends Row>(rows: T[], convert: (r: T) => unknown, key = "id") {
    const start = last === undefined ? 0 : rows.findIndex((r) => r[key] === last) + 1;
    if (last !== undefined && !start) throw Error("BAD_CURSOR");
    const part = rows.slice(start, start + limit);
    return {
      items: part.map(convert),
      nextCursor: start + limit < rows.length ? encode(String(part.at(-1)![key])) : null,
    };
  }
  return { limit, last, encode, page };
}
