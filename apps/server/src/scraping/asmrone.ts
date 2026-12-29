import { cleanTitle } from "@murmur/shared";
import type { SafeHttpClient } from "../security/ssrf.js";
import { StorageError } from "../storage/types.js";
import { normalize, type MetadataScraper, type ScrapeCandidate } from "./types.js";
import { AsmrOneClient, type RemoteWork } from "./asmrone-client.js";

export function workCode(d: RemoteWork, requested?: string) {
  const source = d.source_id?.trim().toUpperCase();
  if (source) return source;
  if (requested && (d.id == null || Number(requested.slice(2)) === Number(d.id))) return requested;
  const digits = String(d.id);
  return "RJ" + digits.padStart(digits.length > 6 ? 8 : 6, "0");
}
export function workFields(d: RemoteWork) {
  const rating = new Map([
    ["general", "全年龄"],
    ["r15", "R15"],
    ["adult", "R18"],
  ]).get(d.age_category_string ?? "");
  return normalize({
    title: d.title,
    circle: d.circle ?? d.name,
    va: d.vas,
    tags: d.tags?.map((t) => (typeof t === "string" ? t : (t.i18n?.["zh-cn"]?.name ?? t.name))),
    releaseDate: d.release,
    summary: d.description ?? d.summary,
    rating: rating ?? (d.nsfw === true ? "R18" : d.rating),
  });
}
export class AsmrOneScraper implements MetadataScraper {
  name = "asmrone";
  readonly client: AsmrOneClient;
  readonly baseUrl: string;
  constructor(http: SafeHttpClient, bases?: string | string[]) {
    this.client = new AsmrOneClient(http, bases);
    this.baseUrl = this.client.bases[0];
  }
  supports(code: string) {
    return /^RJ\d{6,10}$/.test(code);
  }
  async scrape(code: string, signal?: AbortSignal): Promise<ScrapeCandidate | null> {
    if (!this.supports(code)) return null;
    const id = Number(code.slice(2));
    let d: RemoteWork;
    try {
      d = await this.client.workInfo(code, signal);
    } catch (first) {
      signal?.throwIfAborted();
      try {
        d = await this.client.workInfo(id, signal, true);
      } catch (e) {
        if (e instanceof StorageError && e.status === 404) {
          if (first instanceof StorageError && [400, 404].includes(first.status)) return null;
          throw first;
        }
        throw e;
      }
    }
    const actual = workCode(d, code);
    return {
      provider: this.name,
      code: actual,
      confidence: actual === code ? 1 : 0.6,
      fields: workFields(d),
      coverUrl: d.mainCoverUrl,
      hasSubtitle: d.has_subtitle === true,
      numericId: d.id ?? id,
    };
  }
  async searchByTitle(
    title: string,
    circle?: string,
    signal?: AbortSignal,
  ): Promise<ScrapeCandidate[]> {
    const q = cleanTitle(title);
    if (!q) return [];
    const { works } = await this.client.searchWorks(q, { page: 1, pageSize: 5 }, signal);
    const fold = (v: string) =>
      v
        .normalize("NFKC")
        .toLowerCase()
        .replace(/[\p{P}\s]/gu, "");
    const key = fold(q);
    return works
      .slice(0, 5)
      .flatMap((d) => {
        const fields = workFields(d),
          other = fold(cleanTitle(d.title));
        if (!key || !other || (!other.includes(key) && !key.includes(other))) return [];
        const both =
          circle &&
          Array.isArray(fields.circles) &&
          fields.circles.some((v) => fold(v) === fold(circle));
        return [{ provider: this.name, code: workCode(d), fields, confidence: both ? 0.8 : 0.6 }];
      })
      .sort((a, b) => b.confidence - a.confidence);
  }
}
