import { z } from "zod";
import { SafeHttpClient, readText } from "../security/ssrf.js";
import { child, encoded, normalizeKey } from "../security/path-guard.js";
import {
  asStream,
  readHeaders,
  StorageError,
  type StorageProvider,
  type ReadOptions,
  type Link,
} from "./types.js";
const item = z.object({
  name: z.string(),
  is_dir: z.boolean(),
  size: z.int().nonnegative(),
  modified: z.string().optional(),
  raw_url: z.string().nullish(),
  sign: z.string().nullish(),
});
const envelope = z.object({ code: z.number(), data: z.unknown() });
export interface OpenListConfig {
  url: string;
  root?: string;
  token?: string;
  username?: string;
  password?: string;
  directoryPassword?: string;
}
export class OpenListStorageProvider implements StorageProvider {
  private c: OpenListConfig;
  private http: SafeHttpClient;
  private token?: string;
  private base: string;
  private root: string;
  constructor(c: OpenListConfig, http = new SafeHttpClient()) {
    this.c = { ...c };
    this.http = http;
    this.token = c.token;
    this.base = c.url.replace(/\/+$/, "");
    this.root = normalizeKey((c.root ?? "").replace(/^\/+|\/+$/g, ""));
  }
  private path(key: string) {
    return "/" + [this.root, normalizeKey(key)].filter(Boolean).join("/");
  }
  private async post(route: string, body: object, signal?: AbortSignal) {
    const res = await this.http.request(this.base + "/api/" + route, { scope: "cloud",
      method: "POST",
      privateOrigin: new URL(this.base).origin,
      headers: {
        "content-type": "application/json",
        ...(this.token && route !== "auth/login" ? { authorization: this.token } : {}),
      },
      body: JSON.stringify(body),
      signal,
    });
    if (res.statusCode !== 200) {
      res.destroy();
      throw new StorageError(res.statusCode!, res.headers["retry-after"]);
    }
    const e = envelope.parse(JSON.parse(await readText(res)));
    if (e.code !== 200) throw new StorageError(e.code);
    return e.data;
  }
  private async login(signal?: AbortSignal) {
    this.token = z
      .object({ token: z.string().min(1) })
      .parse(
        await this.post("auth/login", { username: this.c.username, password: this.c.password }, signal),
      ).token;
  }
  private async fs(route: string, key: string, extra: object, signal?: AbortSignal) {
    const request = () =>
      this.post(
        "fs/" + route,
        { path: this.path(key), password: this.c.directoryPassword ?? "", ...extra },
        signal,
      );
    if (!this.token && this.c.username) await this.login(signal);
    try {
      return await request();
    } catch (e) {
      if (!(e instanceof StorageError) || e.status !== 401 || !this.c.username) throw e;
      await this.login(signal);
      return request();
    }
  }
  async probe(signal?: AbortSignal) {
    await this.list("", undefined, 1, signal);
    return { range: false, stableIds: false, directLink: true, requiresHeaders: !!this.token };
  }
  private entry(key: string, i: z.infer<typeof item>) {
    const time = Date.parse(i.modified ?? "");
    return {
      key,
      name: i.name,
      size: i.size,
      directory: i.is_dir,
      mtime: Number.isFinite(time) ? time : undefined,
    };
  }
  async list(key: string, cursor = "1", limit = 100, signal?: AbortSignal) {
    const page = Number(cursor);
    if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(limit) || limit < 1)
      throw Error("BAD_CURSOR");
    const data = z
      .object({ total: z.int().nonnegative(), content: item.array().nullable() })
      .parse(await this.fs("list", key, { page, per_page: limit }, signal));
    const items = (data.content ?? []).map((i) => this.entry(child(key, i.name), i));
    const remaining = data.total - (page - 1) * limit;
    if (items.length !== Math.min(remaining, limit)) throw Error("INCOMPLETE_PAGE");
    return { items, nextCursor: remaining > limit ? String(page + 1) : undefined };
  }
  async stat(key: string, signal?: AbortSignal) {
    return this.entry(key, item.parse(await this.fs("get", key, {}, signal)));
  }
  async resolveLink(key: string, signal?: AbortSignal): Promise<Link> {
    const data = item.parse(await this.fs("get", key, {}, signal));
    if (data.is_dir) throw Error("BAD_TYPE");
    if (data.raw_url) {
      const url = new URL(data.raw_url, this.base);
      const expiresAt = Number(url.searchParams.get("expires")) * 1000;
      const exposable =
        url.protocol === "https:" &&
        url.origin !== new URL(this.base).origin &&
        !!url.searchParams.get("sign") &&
        Number.isSafeInteger(expiresAt) &&
        expiresAt > Date.now() &&
        expiresAt <= Date.now() + 900000;
      return { url: url.href, headers: {}, exposable, expiresAt };
    }
    const url = new URL(this.base + "/d/" + encoded(this.path(key).slice(1)));
    if (data.sign) url.searchParams.set("sign", data.sign);
    return {
      url: url.href,
      headers: this.token && !data.sign ? { authorization: this.token } : {},
      exposable: false,
    };
  }
  async openRead(key: string, o: ReadOptions = {}) {
    for (let attempt = 0; ; attempt++) {
      const link = await this.resolveLink(key, o.signal);
      const res = await this.http.request(link.url, { scope: "cloud",
        privateOrigin: new URL(this.base).origin,
        headers: { ...link.headers, ...readHeaders(o) },
        signal: o.signal,
      });
      if (!attempt && [401, 403, 410].includes(res.statusCode!)) {
        res.destroy();
        continue;
      }
      return asStream(res, o);
    }
  }
  dispose() {
    this.token = undefined;
    this.c = { url: this.base };
  }
}
