import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createReadStream } from "node:fs";
import { subtitlePath } from "../scraping/subtitle-sync.js";
import { readFile, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { parseSubtitle } from "@murmur/shared";
import { StorageError, type StorageProvider } from "../storage/types.js";
import type { App } from "../scraping/types.js";
import type { CoverCache } from "../scraping/cover-cache.js";
import { readFilePart } from "../scraping/local-parser.js";
import { need } from "./views.js";
export function byteRange(value: string | undefined, n: number) {
  const m = value?.match(/^bytes=(\d*)-(\d*)$/i);
  if (!m || (!m[1] && !m[2])) return;
  const a = BigInt(m[1] || 0),
    b = BigInt(m[2] || 0);
  if (m[1] && m[2] && a > b) return;
  if (!n || (m[1] && a >= n) || (!m[1] && !b)) return null;
  return {
    start: m[1] ? Number(a) : Math.max(0, n - Number(b)),
    end: m[1] && m[2] ? Math.min(n - 1, Number(b)) : n - 1,
  };
}
async function redirect(
  app: App,
  p: StorageProvider,
  key: string,
  hosts: unknown,
  signal: AbortSignal,
) {
  if (!Array.isArray(hosts) || !hosts.length || !p.resolveLink) return;
  try {
    const link = await p.resolveLink(key, signal),
      u = new URL(link.url);
    if (
      !link.exposable ||
      !link.expiresAt ||
      link.expiresAt <= Date.now() + 5000 ||
      link.expiresAt > Date.now() + 900000 ||
      Object.keys(link.headers).length ||
      u.protocol !== "https:" ||
      !hosts.includes(u.host) ||
      u.username ||
      u.password
    )
      return;
    const r = await app.http.request(u, { scope: "cloud",
      method: "HEAD",
      signal,
      privateOrigin: "",
      timeout: 5000,
      followRedirects: false,
    });
    r.destroy();
    if (
      r.statusCode === 200 &&
      r.headers["accept-ranges"] === "bytes" &&
      r.headers["access-control-allow-origin"] === "*"
    )
      return u.href;
  } catch {
    signal.throwIfAborted();
  }
}
export function availableTrack(app: App, id: string) {
  const { library: l, sources } = app.db;
  const t = need(l.track(id)),
    w = need(l.work(String(t.work_id))),
    s = need(sources.get(String(w.source_id)));
  if (
    !s.enabled ||
    w.state !== "available" ||
    t.state !== "available"
  )
    throw Error("NOT_FOUND");
  return { t, s };
}

export async function librarySubtitle(app: App, id: string, signal: AbortSignal) {
  const sub = need(app.db.library.subtitle(id));
  if (sub.state !== "available") throw Error("NOT_FOUND");
  const { s } = availableTrack(app, String(sub.track_id));
  const text = sub.cache_hash
    ? await readFile(subtitlePath(app.config.dataDir, String(sub.cache_hash)), { signal })
    : await readFilePart(
        await app.provider(String(s.id), signal),
        String(sub.file_key),
        2 * 1024 * 1024,
        signal,
      );
  return {
    lang: sub.lang,
    offsetMs: sub.offset_ms,
    cues: parseSubtitle(text.toString(), sub.format as "lrc" | "srt" | "vtt"),
  };
}
export async function media(
  app: App,
  covers: CoverCache,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  signal: AbortSignal,
) {
  const { library: l, metadata: m, sources } = app.db;
  const [kind, id] = url.pathname.slice(8).split("/"),
    head = req.method === "HEAD";
  if (kind === "works") {
    const w = need(l.work(id));
    if (!sources.get(String(w.source_id))?.enabled) throw Error("NOT_FOUND");
    const c = need(m.cover(String(w.cover_id))),
      file = covers.path(String(c.content_hash));
    await stat(file);
    const tag = '"' + c.content_hash + '"';
    res.setHeader("ETag", tag);
    res.setHeader("Cache-Control", "private, no-cache");
    if (
      req.headers["if-none-match"]
        ?.split(",")
        .some((t) => ["*", tag].includes(t.trim().replace(/^W\//, "")))
    ) {
      res.writeHead(304);
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": String(c.mime), "Content-Length": Number(c.size_bytes) });
    if (head) res.end();
    else await pipeline(createReadStream(file), res, { signal });
    return;
  }
  if (kind === "subtitles") return librarySubtitle(app, id, signal);
  const { t, s } = availableTrack(app, id);
  const p = await app.provider(String(s.id), signal);
  const key = String(t.file_key),
    info = await p.stat(key, signal),
    n = info.size,
    etag = info.etag;
  const validator = req.headers["if-range"]?.toString();
  const range =
    !head && n !== undefined && (!validator || (validator === etag && /^"[^"]*"$/.test(validator)))
      ? byteRange(req.headers.range, n)
      : undefined;
  if (range === null) {
    res.setHeader("Content-Range", "bytes */" + n);
    throw Error("UNSATISFIABLE");
  }
  if (
    !head &&
    (!req.headers.range || range) &&
    url.searchParams.get("delivery") === "auto" &&
    s.delivery !== "proxy" &&
    !validator
  ) {
    const location = await redirect(
      app,
      p,
      key,
      JSON.parse(String(s.config_json)).directHosts,
      signal,
    );
    if (location) {
      res.writeHead(302, {
        location,
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      });
      res.end();
      return;
    }
  }
  const r = head
    ? undefined
    : await p.openRead(key, { range, signal, ifRange: range ? validator : undefined });
  const partial = r?.status === 206;
  const length = partial && range ? range.end - range.start + 1 : n;
  const cr = range ? "bytes " + range.start + "-" + range.end + "/" + n : undefined;
  if (
    r &&
    ((partial && (!range || r.headers["content-range"] !== cr)) ||
      (!partial && r.status !== 200) ||
      (r.headers.etag && etag && r.headers.etag !== etag) ||
      (length !== undefined &&
        r.headers["content-length"] !== undefined &&
        Number(r.headers["content-length"]) !== length))
  ) {
    r.stream.destroy();
    throw new StorageError(502);
  }
  res.setHeader("Content-Type", String(t.mime));
  if (etag && /^(W\/)?"[\x21\x23-\x7e]*"$/.test(etag)) res.setHeader("ETag", etag);
  if (length !== undefined) res.setHeader("Content-Length", length);
  if (
    n !== undefined &&
    (partial || (!range && (s.kind === "local" || r?.headers["accept-ranges"] === "bytes")))
  )
    res.setHeader("Accept-Ranges", "bytes");
  if (partial) res.setHeader("Content-Range", cr!);
  res.writeHead(partial ? 206 : 200);
  if (!r) {
    res.end();
    return;
  }
  if (length !== undefined && !r.headers["content-length"]) {
    let remaining = length;
    const verify = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        remaining -= chunk.length;
        if (remaining < 0) done(new StorageError(502));
        else done(null, chunk);
      },
      flush(done) {
        done(remaining ? new StorageError(502) : null);
      },
    });
    await pipeline(r.stream, verify, res, { signal });
  } else await pipeline(r.stream, res, { signal });
}
