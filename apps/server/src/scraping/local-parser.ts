import type { StorageProvider } from "../storage/types.js";
import { normalize, type Fields } from "./types.js";
import type { Readable } from "node:stream";
export async function bounded(stream: Readable, max: number, prefix = false) {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const chunk of stream) {
    if (!prefix && n + chunk.length > max) throw Error("BODY_LIMIT");
    chunks.push(chunk.subarray(0, max - n));
    n += chunk.length;
    if (prefix && n >= max) break;
  }
  return Buffer.concat(chunks);
}
export async function readFilePart(
  p: StorageProvider,
  key: string,
  max: number,
  signal?: AbortSignal,
  prefix = false,
) {
  const r = await p.openRead(key, { signal, range: prefix ? { start: 0, end: max - 1 } : undefined });
  return bounded(r.stream, max, prefix);
}
export function parseNfo(s: string) {
  const data: Record<string, string[]> = {};
  function add(key: string, v: string) {
    key = key.toLowerCase().replace(/^releasedate$/, "releaseDate");
    (data[key] ??= []).push(
      v
        .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
        .replace(/<[^>]*>/g, " ")
        .replaceAll("&amp;", "&")
        .trim(),
    );
  }
  for (const m of s.matchAll(/<(title|circle|va|tags?|releaseDate|summary|rating)>([\s\S]*?)<\/\1>/gi))
    add(m[1], m[2].replace(/<\/tag>/gi, ","));
  for (const line of s.split(/\r?\n/)) {
    const m = line.match(/^\s*(title|circle|va|tags?|releaseDate|summary|rating)\s*[:=](.*)$/i);
    if (m) add(m[1], m[2]);
  }
  return normalize({
    title: data.title?.[0],
    circle: data.circle,
    va: data.va,
    tags: data.tags ?? data.tag,
    releaseDate: data.releaseDate?.[0],
    summary: data.summary?.[0],
    rating: data.rating?.[0],
  });
}
const syncSize = (b: Buffer) => b.reduce((n, v) => 128 * n + (v & 127), 0);
export function embedded(b: Buffer) {
  const tags: Record<string, string> = {};
  let cover: Buffer | undefined;
  try {
    if (b.toString("ascii", 0, 3) === "ID3" && [3, 4].includes(b[3])) {
      const end = Math.min(b.length, 10 + syncSize(b.subarray(6, 10)));
      for (let i = 10; i + 10 <= end;) {
        const key = b.toString("ascii", i, i + 4),
          len = b[3] === 4 ? syncSize(b.subarray(i + 4, i + 8)) : b.readUInt32BE(i + 4);
        i += 10;
        if (!len || i + len > end) break;
        const v = b.subarray(i, i + len);
        i += len;
        if (key.startsWith("T"))
          tags[key] = new TextDecoder(["latin1", "utf-16le", "utf-16be", "utf-8"][v[0]])
            .decode(v.subarray(1))
            .replace(/\0/g, ",")
            .replace(/,+$/, "");
        if (key === "APIC") {
          const mime = v.indexOf(0, 1);
          if (mime < 0) continue;
          const step = v[0] === 1 || v[0] === 2 ? 2 : 1;
          for (let j = mime + 2; j + step <= v.length; j += step)
            if (!v[j] && (step === 1 || !v[j + 1])) {
              cover = v.subarray(j + step);
              break;
            }
        }
      }
    } else if (b.toString("ascii", 0, 4) === "fLaC") {
      for (let i = 4; i + 4 <= b.length;) {
        const flag = b[i],
          len = b.readUIntBE(i + 1, 3);
        i += 4;
        if (i + len > b.length) break;
        const v = b.subarray(i, i + len);
        i += len;
        if ((flag & 127) === 4) {
          let j = 4 + v.readUInt32LE(0);
          const count = v.readUInt32LE(j);
          j += 4;
          for (let k = 0; k < Math.min(count, 2048); k++) {
            const size = v.readUInt32LE(j);
            j += 4;
            const line = v.toString("utf8", j, j + size);
            j += size;
            const at = line.indexOf("=");
            if (at > 0) tags[line.slice(0, at).toUpperCase()] = line.slice(at + 1);
          }
        }
        if ((flag & 127) === 6) {
          let j = 8 + v.readUInt32BE(4);
          j += 20 + v.readUInt32BE(j);
          const n = v.readUInt32BE(j);
          if (j + 4 + n <= v.length) cover = v.subarray(j + 4, j + 4 + n);
        }
        if (flag & 128) break;
      }
    }
  } catch {
    /* Truncated optional tags leave previously decoded fields intact. */
  }
  return {
    fields: normalize({
      title: tags.TALB || tags.ALBUM || tags.TIT2 || tags.TITLE,
      va: tags.TPE1 || tags.ARTIST,
      circle: tags.TPE2 || tags.ALBUMARTIST,
      tags: tags.TCON || tags.GENRE,
      releaseDate: tags.TDRC || tags.DATE,
    }),
    cover,
  };
}
export async function localMetadata(
  p: StorageProvider,
  root: string,
  audio: string,
  signal?: AbortSignal,
) {
  let cursor: string | undefined, image: string | undefined, nfo: string | undefined;
  for (let page = 0; page < 100; page++) {
    const list = await p.list(root, cursor, 100, signal);
    for (const e of list.items)
      if (!e.directory) {
        if (/^(cover|folder|front)\.(jpe?g|png|webp)$/i.test(e.name)) image ??= e.key;
        if (/\.nfo$/i.test(e.name)) nfo ??= e.key;
      }
    cursor = list.nextCursor;
    if (!cursor) break;
  }
  const fields: Fields = nfo
    ? parseNfo((await readFilePart(p, nfo, 512 * 1024, signal)).toString())
    : {};
  const audioTags = /\.(mp3|flac)$/i.test(audio)
    ? await readFilePart(p, audio, 4 * 1024 * 1024, signal, true)
        .then(embedded)
        .catch((e) => {
          if (e?.status !== 416) throw e;
          return { fields: {} as Fields, cover: undefined };
        })
    : { fields: {} as Fields, cover: undefined };
  return { fields, image, audioTags };
}
