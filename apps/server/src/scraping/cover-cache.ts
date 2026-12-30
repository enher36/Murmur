import { createHash, randomUUID } from "node:crypto";
import { mkdir, rename, writeFile, unlink } from "node:fs/promises";
import { join, dirname } from "node:path";
import type { Metadata } from "../db/metadata.js";
import type { SafeHttpClient } from "../security/ssrf.js";
import { check, type StorageProvider } from "../storage/types.js";
import { bounded, readFilePart } from "./local-parser.js";
const max = 8 * 1024 * 1024;
// Read dimensions from image headers without allocating a decoded bitmap.
function checkPixels(b: Buffer, mime: string) {
  const limit = (width: number, height: number) => {
    if (width * height > 40_000_000) throw Error("IMAGE_LIMIT");
  };
  if (mime === "image/png" && b.length >= 24) limit(b.readUInt32BE(16), b.readUInt32BE(20));
  if (mime === "image/webp" && b.length >= 30) {
    const format = b.toString("latin1", 12, 16);
    if (format === "VP8X") limit(1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3));
    if (format === "VP8 ") limit(b.readUInt16LE(26) & 16383, b.readUInt16LE(28) & 16383);
    if (format === "VP8L") {
      const v = b.readUInt32LE(21);
      limit(1 + (v & 16383), 1 + ((v >>> 14) & 16383));
    }
  }
  if (mime === "image/jpeg") {
    for (let i = 2; i + 8 < b.length && b[i] === 255;) {
      const marker = b[i + 1];
      if (marker === 255) {
        i++;
        continue;
      }
      if (marker === 218 || marker === 217) break;
      if (marker >= 192 && marker <= 207 && ![196, 200, 204].includes(marker)) {
        limit(b.readUInt16BE(i + 5), b.readUInt16BE(i + 7));
        break;
      }
      const size = b.readUInt16BE(i + 2);
      if (size < 2) break;
      i += 2 + size;
    }
  }
}
export class CoverCache {
  constructor(
    private dir: string,
    private db: Metadata,
    private http: SafeHttpClient,
  ) {}
  path(hash: string) {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw Error("INVALID_HASH");
    return join(this.dir, "covers", hash.slice(0, 2), hash.slice(2, 4), hash);
  }
  async save(b: Buffer) {
    if (b.length > max) throw Error("BODY_LIMIT");
    const mime = b.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"))
      ? "image/jpeg"
      : b.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
        ? "image/png"
        : b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP"
          ? "image/webp"
          : null;
    if (!mime) throw Error("INVALID_IMAGE");
    checkPixels(b, mime);
    const hash = createHash("sha256").update(b).digest("hex"),
      file = this.path(hash),
      tmp = file + "." + randomUUID();
    await mkdir(dirname(file), { recursive: true });
    try {
      await writeFile(tmp, b, { flag: "wx" });
      await rename(tmp, file);
    } finally {
      await unlink(tmp).catch(() => {});
    }
    return this.db.saveCover(hash, [hash.slice(0, 2), hash.slice(2, 4), hash].join("/"), mime, b.length);
  }
  async local(p: StorageProvider, key: string, signal?: AbortSignal) {
    return this.save(await readFilePart(p, key, max, signal));
  }
  async download(url: string, signal?: AbortSignal, privateOrigin = "",scope:"asmrone"|"dlsite"="dlsite") {
    const r = check(await this.http.request(url, { scope, signal, privateOrigin, timeout: 10000 }));
    return this.save(await bounded(r, max));
  }
}
