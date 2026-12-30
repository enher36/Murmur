import type { IncomingMessage } from "node:http";
import { readText, type SafeHttpClient, type RequestOptions } from "../security/ssrf.js";
import { StorageError, check } from "../storage/types.js";

export const mirrors = [
  "https://api.asmr-200.com",
  "https://api.asmr.one",
  "https://api.asmr-100.com",
  "https://api.asmr-300.com",
];
type Named = { name: string };
export interface RemoteWork {
  id: number;
  source_id?: string;
  title: string;
  circle?: Named | string;
  name?: string;
  vas?: (Named | string)[];
  tags?: (string | (Named & { i18n?: Record<string, Named> }))[];
  release?: string;
  nsfw?: boolean;
  age_category_string?: string;
  rating?: string;
  has_subtitle?: boolean;
  duration?: number;
  mainCoverUrl?: string;
  coverUrl?: string;
  description?: string;
  summary?: string;
}
export interface RemoteNode {
  type: "folder" | "audio" | "text" | "image" | "other";
  hash?: string;
  title: string;
  size?: number;
  duration?: number;
  mediaStreamUrl?: string;
  mediaDownloadUrl?: string;
  children?: RemoteNode[];
}
interface Results {
  works: RemoteWork[];
  pagination?: { totalCount?: number };
}
type Params = {
  page?: number;
  pageSize?: number;
  order?: string;
  sort?: string;
  subtitle?: number | string;
};
export function* flatten(nodes: RemoteNode[]): Generator<RemoteNode> {
  for (const n of nodes) {
    if (n.type === "folder") yield* flatten(n.children ?? []);
    else yield n;
  }
}
export function subtitleFormat(n: RemoteNode) {
  if (n.type === "text")
    return n.title.match(/\.(lrc|srt|vtt)$/i)?.[1].toLowerCase() as
      "lrc" | "srt" | "vtt" | undefined;
}
export class AsmrOneClient {
  readonly bases: string[];
  constructor(
    private http: SafeHttpClient,
    bases: string | string[] = mirrors,
  ) {
    this.bases = (typeof bases === "string" ? [bases] : bases).map((s) => s.replace(/\/+$/, ""));
    if (!this.bases.length) throw Error("BAD_MIRRORS");
  }
  private async request<T>(
    path: string,
    signal: AbortSignal | undefined,
    consume: (res: IncomingMessage, base: string) => Promise<T>,
    method = "GET",
  ) {
    let last: unknown;
    for (const base of this.bases) {
      try {
        const res = check(
          await this.http.request(base + "/api/" + path, { scope: "asmrone", signal, method, timeout: 8000 }),
        );
        return await consume(res, base);
      } catch (e) {
        signal?.throwIfAborted();
        if (e instanceof StorageError && !e.retryable && e.status !== 408) throw e;
        last = e;
      }
    }
    throw last;
  }
  private json<T>(path: string, signal?: AbortSignal) {
    return this.request(path, signal, async (res, base) => {
      const data = JSON.parse(await readText(res)) as T;
      return { data, base };
    });
  }
  async workInfo(code: string | number, signal?: AbortSignal, legacy = false) {
    const { data, base } = await this.json<RemoteWork>(
      (legacy ? "work/" : "workInfo/") + encodeURIComponent(code),
      signal,
    );
    if (!data?.title) throw new StorageError(502);
    data.mainCoverUrl = new URL(
      data.mainCoverUrl ??
        data.coverUrl ??
        "/api/cover/" + (data.id ?? Number(String(code).replace(/^RJ/i, ""))) + ".jpg?type=main",
      base,
    ).href;
    return data;
  }
  async tracks(id: number, signal?: AbortSignal) {
    const { data, base } = await this.json<RemoteNode[]>("tracks/" + id + "?v=1", signal);
    for (const n of flatten(data)) {
      const url = n.mediaStreamUrl ?? (n.type === "text" ? n.mediaDownloadUrl : undefined);
      if (url) n.mediaStreamUrl = new URL(url, base).href;
    }
    return data;
  }
  private async works(path: string, params: Params, signal?: AbortSignal) {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined) q.set(k, String(v));
    return (await this.json<Results>(path + "?" + q, signal)).data;
  }
  listWorks(params: Params = {}, signal?: AbortSignal) {
    return this.works("works", params, signal);
  }
  searchWorks(keyword: string, params: Params = {}, signal?: AbortSignal) {
    if (/^\.\.?$/.test(keyword)) throw Error("BAD_QUERY");
    return this.works("search/" + encodeURIComponent(keyword), params, signal);
  }
  cover(id: number, signal?: AbortSignal, method = "GET") {
    return this.request("cover/" + id + ".jpg?type=main", signal, async (res) => res, method);
  }
  mediaOrigin(url: string) {
    const origin = new URL(url).origin;
    return this.bases.some((b) => new URL(b).origin === origin) ? origin : "";
  }
  openMediaStream(
    url: string,
    options: Pick<RequestOptions, "headers" | "method" | "signal"> & {scope?:"asmrone"} = {},
  ) {
    return this.http.request(url, { scope: "asmrone", ...options, privateOrigin: this.mediaOrigin(url) });
  }
}
