import { opendir, stat, open } from "node:fs/promises";
import { basename, extname } from "node:path";
import { resolveInside, child } from "../security/path-guard.js";
import {
  paginate,
  readHeaders,
  StorageError,
  type Entry,
  type StorageProvider,
  type ReadOptions,
  type ReadResult,
} from "./types.js";
export class LocalStorageProvider implements StorageProvider {
  private root: string;
  constructor(root: string) {
    this.root = root;
  }
  async probe(signal?: AbortSignal) {
    const dir = await opendir(await resolveInside(this.root, ""));
    await dir.close();
    signal?.throwIfAborted();
    return { range: true, stableIds: true, directLink: false, requiresHeaders: false };
  }
  async stat(key: string, signal?: AbortSignal): Promise<Entry> {
    signal?.throwIfAborted();
    const s = await stat(await resolveInside(this.root, key), { bigint: true });
    if (!s.isFile() && !s.isDirectory()) throw Error("BAD_TYPE");
    const mime: Record<string, string> = {
      ".mp3": "audio/mpeg",
      ".wav": "audio/wav",
      ".flac": "audio/flac",
      ".ogg": "audio/ogg",
      ".opus": "audio/ogg",
      ".m4a": "audio/mp4",
      ".vtt": "text/vtt",
    };
    return {
      key,
      name: basename(key),
      mime: mime[extname(key).toLowerCase()],
      directory: s.isDirectory(),
      size: Number(s.size),
      mtime: Number(s.mtimeMs),
      providerId: s.ino ? [s.dev, s.ino, s.birthtimeNs].join(":") : undefined,
      etag: 'W/"' + s.size + "-" + s.mtimeNs + '"',
    };
  }
  async list(key: string, cursor = "0", limit = 100, signal?: AbortSignal) {
    const items: Entry[] = [],
      start = Number(cursor);
    paginate([], cursor, limit);
    let i = 0;
    for await (const e of await opendir(await resolveInside(this.root, key))) {
      signal?.throwIfAborted();
      if (e.isSymbolicLink() || (!e.isFile() && !e.isDirectory())) continue;
      if (i++ < start) continue;
      if (items.length === limit) return { items, nextCursor: String(start + limit) };
      items.push(await this.stat(child(key, e.name), signal));
    }
    return { items };
  }
  async openRead(key: string, o: ReadOptions = {}): Promise<ReadResult> {
    readHeaders(o);
    o.signal?.throwIfAborted();
    const path = await resolveInside(this.root, key),
      before = await stat(path, { bigint: true });
    if (!before.isFile()) throw Error("BAD_TYPE");
    const f = await open(path, "r");
    try {
      const s = await f.stat({ bigint: true });
      if (
        !s.isFile() ||
        before.ino !== s.ino ||
        before.dev !== s.dev ||
        (await resolveInside(this.root, key)) !== path
      )
        throw Error("CHANGED");
      const size = Number(s.size),
        r = o.ifRange ? undefined : o.range;
      if (r && r.start >= size) throw new StorageError(416);
      const start = r?.start ?? 0,
        end = Math.min(size - 1, r?.end ?? size - 1);
      return {
        status: r ? 206 : 200,
        headers: {
          "accept-ranges": "bytes",
          "content-length": String(end - start + 1),
          etag: 'W/"' + s.size + "-" + s.mtimeNs + '"',
          ...(r ? { "content-range": "bytes " + start + "-" + end + "/" + size } : {}),
        },
        stream: f.createReadStream({
          start,
          end: size ? end : undefined,
          signal: o.signal,
          autoClose: true,
        }),
      };
    } catch (e) {
      await f.close();
      throw e;
    }
  }
  dispose() {}
}
