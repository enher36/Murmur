import { createHash, randomUUID } from "node:crypto";
import { mkdir, writeFile, rename, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseSubtitle } from "@murmur/shared";
import { check } from "../storage/types.js";
import { bounded } from "./local-parser.js";
import { flatten, subtitleFormat, type AsmrOneClient } from "./asmrone-client.js";
import type { App } from "./types.js";

export function subtitlePath(dir: string, hash: string) {
  if (!/^[a-f0-9]{64}$/.test(hash)) throw Error("INVALID_HASH");
  return join(dir, "subtitles", hash.slice(0, 2), hash.slice(2, 4), hash);
}
export async function storeSubtitle(dir: string, b: Buffer) {
  const hash = createHash("sha256").update(b).digest("hex"),
    file = subtitlePath(dir, hash),
    tmp = file + "." + randomUUID();
  await mkdir(dirname(file), { recursive: true });
  try {
    await writeFile(tmp, b, { flag: "wx" });
    await rename(tmp, file);
  } finally {
    await unlink(tmp).catch(() => {});
  }
  return hash;
}
function identity(path: string) {
  const stem = path
    .normalize("NFKC")
    .split(/[\\/]/)
    .pop()!
    .replace(/\.[^.]+$/, "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
  const number = stem.match(/^(?:tr(?:ack)?[ ._-]*)?0*(\d{1,4})(?!\d)/)?.[1];
  return { stem, number };
}
export async function syncSubtitles(
  app: App,
  client: AsmrOneClient,
  work: string,
  id: number,
  signal?: AbortSignal,
) {
  const library = app.db.library;
  const tracks = library
    .tracks(work)
    .filter((t) => t.state === "available")
    .map((t) => ({
      ...identity(String(t.file_key)),
      track: String(t.id),
      key: String(t.file_key),
    }));
  const missing = tracks.filter(
    (t) => !library.subtitles(t.track).some((s) => s.state === "available"),
  );
  const pending: { track: string; key: string; format: string; hash: string }[] = [];
  if (!missing.length) return pending;
  const subs = Array.from(flatten(await client.tracks(id, signal)))
    .filter((n) => subtitleFormat(n))
    .map((node) => ({ ...identity(node.title), node }));
  for (const t of missing) {
    const exact = subs.filter((s) => s.stem === t.stem);
    const field = exact.length ? "stem" : "number";
    if (!t[field] || tracks.filter((other) => other[field] === t[field]).length !== 1) continue;
    const matches = exact.length ? exact : subs.filter((s) => s.number === t.number);
    if (matches.length !== 1) continue;
    // Never reuse a subtitle that is an exact match for another track.
    if (field === "number" && tracks.some((other) => other.stem === matches[0].stem)) continue;
    const { node } = matches[0],
      format = subtitleFormat(node);
    if (!format || !node.mediaStreamUrl || Number(node.size) > 2 * 1024 * 1024) continue;
    let b: Buffer;
    try {
      b = await bounded(
        check(await client.openMediaStream(node.mediaStreamUrl, { signal })),
        2 * 1024 * 1024,
      );
      if (!parseSubtitle(b.toString(), format).length) continue;
    } catch (e) {
      signal?.throwIfAborted();
      if (e instanceof Error && ["BODY_LIMIT", "SUBTITLE_LIMIT"].includes(e.message)) continue;
      throw e;
    }
    const hash = await storeSubtitle(app.config.dataDir, b);
    pending.push({ track: t.track, key: t.key, format, hash });
  }
  return pending;
}
