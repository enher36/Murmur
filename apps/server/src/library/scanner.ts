import { cleanTitle, identifyCode, naturalOrder, discNumber } from "@murmur/shared";
import { child } from "../security/path-guard.js";
import type { StorageProvider, Entry } from "../storage/types.js";
import type { Library, IndexedTrack } from "../db/library.js";
const audio: Record<string, string> = {
  flac: "audio/flac",
  wav: "audio/wav",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  opus: "audio/ogg",
  ogg: "audio/ogg",
};
const ext = (s: string) => s.split(".").pop()!.toLowerCase();
const stem = (s: string) => s.slice(0, s.lastIndexOf(".")).normalize("NFC").toLowerCase();
export interface ScanOptions {
  scan?: import("../db/library.js").ScanRef;
  mode?: "incremental" | "full";
  maxDepth?: number;
  maxEntries?: number;
  workDepth?: number;
  signal?: AbortSignal;
  pageSize?: number;
}
export async function scanLibrary(
  db: Library,
  source: string,
  provider: StorageProvider,
  o: ScanOptions = {},
) {
  const scan = o.scan ?? db.start(source),
    counts = { seen: 0, added: 0, errors: 0 };
  const groups = new Map<string, IndexedTrack[]>(),
    present = new Set<string>(),
    unique = new Set<string>(),
    duplicates = new Set<string>();
  const signal = o.signal,
    max = o.maxEntries ?? 100000;
  async function visit(key: string, depth: number, ancestor?: string) {
    signal?.throwIfAborted();
    if (depth > (o.maxDepth ?? 32)) throw Error("DEPTH_LIMIT");
    const name = key.split("/").pop()!;
    const root =
      o.workDepth === undefined
        ? identifyCode(name)
          ? key
          : ancestor
        : depth === o.workDepth
          ? key
          : ancestor;
    let cursor: string | undefined;
    const cursors = new Set<string>(),
      files: Entry[] = [],
      directories: string[] = [];
    do {
      signal?.throwIfAborted();
      const page = await provider.list(key, cursor, o.pageSize ?? 100, signal);
      signal?.throwIfAborted();
      for (const item of page.items) {
        if (++counts.seen > max) throw Error("ENTRY_LIMIT");
        if (item.key !== child(key, item.name) || present.has(item.key)) throw Error("INVALID_LISTING");
        present.add(item.key);
        if (item.directory) directories.push(item.key);
        else if (item.name.includes(".")) files.push(item);
      }
      cursor = page.nextCursor;
      if (cursor !== undefined && (!cursor || !page.items.length || cursors.has(cursor)))
        throw Error("INVALID_CURSOR");
      if (cursor) cursors.add(cursor);
      db.checkpoint(scan, key, counts);
    } while (cursor);
    const tracks = new Map<string, IndexedTrack[]>();
    for (const f of files.filter((f) => Object.hasOwn(audio, ext(f.name)))) {
      signal?.throwIfAborted();
      const info = f.size === undefined ? await provider.stat(f.key, signal) : f;
      if (info.size === undefined || !Number.isSafeInteger(info.size) || info.size < 0)
        throw Error("UNKNOWN_SIZE");
      const work = root ?? key,
        t: IndexedTrack = {
          key: f.key,
          title: cleanTitle(f.name) || f.name,
          disc: discNumber(f.key.slice(work.length)),
          sort: 0,
          mime: audio[ext(f.name)],
          size: info.size,
          durationMs:info.durationMs,
          etag: info.etag,
          mtime: info.mtime,
          providerId: info.providerId,
          fingerprint: info.fingerprint,
          subtitles: [],
        };
      for (const field of [
        t.providerId ? "provider_id" + t.providerId : "",
        t.fingerprint ? "fingerprint" + t.fingerprint : "",
      ])
        if (field) {
          if (unique.has(field)) duplicates.add(field);
          unique.add(field);
        }
      present.add("root:" + work);
      if (!groups.has(work)) groups.set(work, []);
      groups.get(work)!.push(t);
      const base = stem(f.name);
      if (!tracks.has(base)) tracks.set(base, []);
      tracks.get(base)!.push(t);
    }
    for (const f of files.filter((f) => ["lrc", "srt", "vtt"].includes(ext(f.name)))) {
      const base = stem(f.name),
        m = base.match(/^(.+)\.([a-z]{2,3}(?:-[a-z0-9]{2,8})*)$/);
      const exact = tracks.get(base) ?? [],
        localized = m ? (tracks.get(m[1]) ?? []) : [];
      if (exact.length + localized.length === 1)
        (exact[0] ?? localized[0]).subtitles.push({
          key: f.key,
          format: ext(f.name),
          lang: exact.length ? undefined : m?.[2],
          etag: f.etag,
        });
    }
    for (const dir of directories) await visit(dir, depth + 1, root);
  }
  try {
    await visit("", 0);
    for (const d of duplicates) unique.delete(d);
    for (const [root, tracks] of groups) {
      const title = root.split("/").pop() || "Library";
      tracks
        .sort((a, b) => a.disc - b.disc || naturalOrder(a.key, b.key))
        .forEach((t, i) => (t.sort = i + 1));
      for (let i = 0; i < tracks.length; i += 100) {
        signal?.throwIfAborted();
        counts.added += db.index(
          scan,
          root,
          cleanTitle(title) || title,
          identifyCode(title),
          tracks.slice(i, i + 100),
          unique,
          present,
          counts,
          o.mode === "incremental",
        );
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    }
    signal?.throwIfAborted();
    db.finish(scan, counts);
    return { ...scan, ...counts };
  } catch (error) {
    db.fail(scan.id, signal?.aborted);
    throw error;
  }
}
