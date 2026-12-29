import { Transform, pipeline, type Readable } from "node:stream";
import type { IncomingHttpHeaders, IncomingMessage } from "node:http";
export interface Entry {
  key: string;
  name: string;
  directory: boolean;
  size?: number;
  durationMs?: number;
  mime?: string;
  mtime?: number;
  etag?: string;
  providerId?: string;
  fingerprint?: string;
}
export interface Page {
  items: Entry[];
  nextCursor?: string;
}
export interface ReadOptions {
  range?: { start: number; end: number };
  ifRange?: string;
  signal?: AbortSignal;
}
export interface ReadResult {
  status: number;
  headers: IncomingHttpHeaders;
  stream: Readable;
}
export interface Link {
  url: string;
  expiresAt?: number;
  headers: Record<string, string>;
  exposable: boolean;
}
export interface Capabilities {
  range: boolean;
  stableIds: boolean;
  directLink: boolean;
  requiresHeaders: boolean;
}
export interface StorageProvider {
  probe(signal?: AbortSignal): Promise<Capabilities>;
  list(key: string, cursor?: string, limit?: number, signal?: AbortSignal): Promise<Page>;
  stat(key: string, signal?: AbortSignal): Promise<Entry>;
  openRead(key: string, options?: ReadOptions): Promise<ReadResult>;
  resolveLink?(key: string, signal?: AbortSignal): Promise<Link>;
  dispose(): void;
}
export interface CloudDriveAdapter extends StorageProvider {
  beginAuth(session: string): string;
  completeAuth(callback: string, session: string): Promise<void>;
  refresh(force?: boolean): Promise<void>;
  revoke(): Promise<void>;
  readonly tokenExpiresAt: number;
}
export class StorageError extends Error {
  retryable: boolean;
  retryAfter?: string;
  status: number;
  constructor(status: number, retryAfter?: string) {
    const codes: Record<number, string> = {
      401: "UNAUTHORIZED",
      403: "FORBIDDEN",
      404: "NOT_FOUND",
      416: "RANGE_UNSUPPORTED",
      429: "RATE_LIMITED",
      504: "UPSTREAM_TIMEOUT",
    };
    super(codes[status] ?? "UPSTREAM_ERROR");
    this.status = status;
    this.retryAfter = retryAfter;
    this.retryable = status === 429 || status >= 500;
  }
}
export function check(res: IncomingMessage, ok = [200]) {
  if (!ok.includes(res.statusCode!)) {
    res.destroy();
    throw new StorageError(res.statusCode!, res.headers["retry-after"]);
  }
  return res;
}
export function readHeaders(o: ReadOptions): Record<string, string> {
  const r = o.range;
  if (!r || o.ifRange?.startsWith("W/")) return {};
  if (
    !Number.isSafeInteger(r.start) ||
    !Number.isSafeInteger(r.end) ||
    r.start < 0 ||
    r.end < r.start
  )
    throw new StorageError(416);
  return {
    range: "bytes=" + r.start + "-" + r.end,
    ...(o.ifRange ? { "if-range": o.ifRange } : {}),
  };
}
export function asStream(res: IncomingMessage, o: ReadOptions): ReadResult {
  check(res, [200, 206]);
  const h = res.headers,
    r = o.range;
  let expectedLength: number | undefined;
  let valid = !h["content-encoding"] || h["content-encoding"] === "identity";
  if (res.statusCode === 206) {
    const m = h["content-range"]?.match(/^bytes (\d+)-(\d+)\/(\d+)$/);
    if (m) expectedLength = +m[2] - +m[1] + 1;
    valid =
      valid &&
      !o.ifRange?.startsWith("W/") &&
      !!r &&
      !!m &&
      Number.isSafeInteger(+m[3]) &&
      +m[1] === r.start &&
      +m[2] >= r.start &&
      +m[2] === Math.min(r.end, +m[3] - 1) &&
      (!h["content-length"] || +h["content-length"] === +m[2] - r.start + 1) &&
      (!o.ifRange || o.ifRange === h.etag || o.ifRange === h["last-modified"]);
  }
  if (res.statusCode === 200 && r) delete h["accept-ranges"];
  if (!valid) {
    res.destroy();
    throw new StorageError(502);
  }
  if (expectedLength !== undefined && !h["content-length"]) {
    let left = expectedLength;
    const verified = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        left -= chunk.length;
        if (left < 0) done(new StorageError(502));
        else done(null, chunk);
      },
      flush(done) {
        done(left === 0 ? null : new StorageError(502));
      },
    });
    pipeline(res, verified, () => {
      /* Consumers observe the stream error. */
    });
    return { status: 206, headers: h, stream: verified };
  }
  return { status: res.statusCode!, headers: h, stream: res };
}
export function paginate(items: Entry[], cursor = "0", limit = 100): Page {
  const i = Number(cursor);
  if (!Number.isSafeInteger(i) || i < 0 || !Number.isSafeInteger(limit) || limit < 1)
    throw Error("BAD_CURSOR");
  return {
    items: items.slice(i, i + limit),
    nextCursor: i + limit < items.length ? String(i + limit) : undefined,
  };
}
