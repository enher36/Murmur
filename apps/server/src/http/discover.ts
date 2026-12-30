import type { IncomingMessage, ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";
import {
  DiscoverMedia,
  DiscoverQuery,
  type DiscoverNode,
  type DiscoverWork,
  parseSubtitle,
} from "@murmur/shared";
import {
  AsmrOneClient,
  flatten,
  subtitleFormat,
  type RemoteNode,
  type RemoteWork,
} from "../scraping/asmrone-client.js";
import { workCode, workFields } from "../scraping/asmrone.js";
import { bounded } from "../scraping/local-parser.js";
import { check, StorageError } from "../storage/types.js";
import { byteRange } from "./media.js";

const prefix = "/api/v1/discover/asmrone/";
function numeric(s: string) {
  if (!/^\d+$/.test(s) || !Number.isSafeInteger(+s)) throw Error("BAD_ID");
  return +s;
}
function summary(d: RemoteWork, suffix: string): DiscoverWork {
  const f = workFields(d);
  return {
    id: d.id,
    code: workCode(d),
    title: d.title,
    circle: f.circles?.[0] ?? null,
    vas: (f.vas ?? []) as string[],
    tags: (f.tags ?? []) as string[],
    releaseDate: (f.release_date as string) ?? null,
    rating: (f.rating as string) ?? null,
    duration: d.duration ?? null,
    hasSubtitle: d.has_subtitle === true,
    coverPath: prefix + "cover/" + d.id + suffix,
  };
}
function tree(id: number, nodes: RemoteNode[], suffix: string): DiscoverNode[] {
  return nodes.map((n) => {
    const query =
      n.hash && /^[\w/-]{1,128}$/.test(n.hash)
        ? "?workId=" + id + "&hash=" + encodeURIComponent(n.hash) + suffix
        : null;
    return {
      type: n.type,
      title: n.title,
      hash: n.hash ?? null,
      size: n.size ?? null,
      duration: n.duration ?? null,
      streamPath: query && n.type === "audio" ? prefix + "stream" + query : null,
      subtitlePath: query && subtitleFormat(n) ? prefix + "subtitle" + query : null,
      children: tree(id, n.children ?? [], suffix),
    };
  });
}
export async function onlineSubtitle(
  client: AsmrOneClient, workId: string, hash: string, signal: AbortSignal,
) {
  const nodes = await client.tracks(numeric(workId), signal);
  const node = Array.from(flatten(nodes)).find((n) => n.hash === hash && subtitleFormat(n));
  if (!node?.mediaStreamUrl) throw Error("NOT_FOUND");
  const format = subtitleFormat(node);
  if (!format) throw Error("NOT_FOUND");
  const body = await bounded(
    check(await client.openMediaStream(node.mediaStreamUrl, { scope: "asmrone", signal })),
    2 * 1024 * 1024,
  );
  return { lang: null, offsetMs: 0, cues: parseSubtitle(body.toString(), format) };
}

const multipart = /^multipart\/byteranges\s*;\s*boundary=(?:"[^"]+"|[\w.+-]+)$/i;
async function send(
  up: IncomingMessage,
  res: ServerResponse,
  head: boolean,
  signal: AbortSignal,
  cover = false,
) {
  const mime = up.headers["content-type"] ?? "";
  if (cover && !/^image\/(jpe?g|png|webp|avif|gif)(;|$)/i.test(mime)) {
    up.destroy();
    throw new StorageError(502);
  }
  res.setHeader(
    "Content-Type",
    cover || (up.statusCode === 206 && multipart.test(mime)) || /^audio\/[\w.+-]+(;|$)/i.test(mime)
      ? mime
      : "application/octet-stream",
  );
  res.setHeader("Cache-Control", "private, no-cache");
  for (const h of ["etag", "last-modified", "content-length", "content-range", "accept-ranges"]) {
    const value = up.headers[h];
    if (value) res.setHeader(h, value);
  }
  res.writeHead(up.statusCode!);
  if (head) {
    up.destroy();
    res.end();
  } else await pipeline(up, res, { signal });
}
export async function discover(
  { client, subtitleOnly }: { client: AsmrOneClient; subtitleOnly: boolean },
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  signal: AbortSignal,
) {
  const path = url.pathname.slice(prefix.length),
    head = req.method === "HEAD",
    params = Object.fromEntries(url.searchParams);
  const suffix = params.sourceId ? "?sourceId=" + encodeURIComponent(params.sourceId) : "";
  delete params.sourceId;
  if (!head && path === "works") {
    const {
      q,
      page = 1,
      pageSize = 20,
      order = q ? "dl_count" : "release",
      sort = "desc",
      subtitle = subtitleOnly ? "1" : "0",
    } = DiscoverQuery.parse(params);
    const options = { page, pageSize, order, sort, subtitle };
    const result = q
      ? await client.searchWorks(q, options, signal)
      : await client.listWorks(options, signal);
    return {
      items: result.works.slice(0, pageSize).map(d => summary(d, suffix)),
      page,
      pageSize,
      total: result.pagination?.totalCount ?? null,
    };
  }
  if (!head && path.startsWith("works/")) {
    const code = path.slice(6);
    if (!/^(RJ\d{6,10}|\d+)$/.test(code)) throw Error("BAD_CODE");
    const d = await client.workInfo(code, signal);
    return {
      ...summary(d, suffix),
      summary: d.description ?? d.summary ?? null,
      tracks: tree(d.id, await client.tracks(d.id, signal), suffix.replace("?", "&")),
    };
  }
  if (path.startsWith("cover/"))
    return send(
      await client.cover(numeric(path.slice(6)), signal, req.method),
      res,
      head,
      signal,
      true,
    );
  if (path !== "stream" && (path !== "subtitle" || head)) throw Error("NOT_FOUND");
  const { workId, hash } = DiscoverMedia.parse(params);
  if (path === "subtitle") return onlineSubtitle(client, workId, hash, signal);
  const nodes = await client.tracks(numeric(workId), signal);
  const node = Array.from(flatten(nodes)).find((n) => n.hash === hash && n.type === "audio");
  if (!node?.mediaStreamUrl) throw Error("NOT_FOUND");
  const headers: Record<string, string> = {};
  if (!head && req.headers.range) {
    const validator = req.headers["if-range"];
    const range = node.size == null ? undefined : byteRange(req.headers.range, node.size);
    if (range === null && !validator) {
      res.setHeader("Content-Range", "bytes */" + node.size);
      throw Error("UNSATISFIABLE");
    }
    if (range) headers.range = "bytes=" + range.start + "-" + range.end;
    else if (/^bytes=(?:\d+-\d*|-\d+)(?:\s*,\s*(?:\d+-\d*|-\d+)){0,15}$/i.test(req.headers.range))
      headers.range = req.headers.range;
    if (validator) headers["if-range"] = String(validator);
  }
  const up = check(
    await client.openMediaStream(node.mediaStreamUrl, { scope: "asmrone", method: req.method, headers, signal }),
    [200, 206, 416],
  );
  if (up.statusCode === 206) {
    if (headers.range?.includes(",") && multipart.test(up.headers["content-type"] ?? ""))
      return send(up, res, head, signal);
    const m = up.headers["content-range"]?.match(/^bytes (\d+)-(\d+)\/(\d+)$/);
    const expected =
      m &&
      headers.range
        ?.slice(6)
        .split(",")
        .map((part) => byteRange("bytes=" + part.trim(), +m[3]))
        .find((r) => r?.start === +m[1] && r.end === +m[2]);
    if (
      !m ||
      !Number.isSafeInteger(+m[3]) ||
      !expected ||
      expected.start !== +m[1] ||
      expected.end !== +m[2] ||
      (up.headers["content-length"] &&
        Number(up.headers["content-length"]) !== expected.end - expected.start + 1)
    ) {
      up.destroy();
      throw new StorageError(502);
    }
  }
  return send(up, res, head, signal);
}
