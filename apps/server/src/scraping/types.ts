import type { bootstrap } from "../index.js";
export type App = Awaited<ReturnType<typeof bootstrap>>;
export type Fields = Record<string, string | string[]>;
export interface ScrapeCandidate {
  provider: string;
  code?: string;
  confidence: number;
  fields: Fields;
  coverUrl?: string;
  hasSubtitle?: boolean;
  numericId?: number;
}
export interface ScrapeResult {
  confidence: number;
  candidates: ScrapeCandidate[];
}
export interface MetadataScraper {
  name: string;
  baseUrl: string;
  supports(code: string): boolean;
  scrape(code: string, signal?: AbortSignal): Promise<ScrapeCandidate | null>;
}
export function names(value: unknown): string[] {
  return (Array.isArray(value) ? value : [value]).flatMap((x) => {
    const s = typeof x === "string" ? x : x?.name;
    return typeof s === "string"
      ? s
          .split(/[,、，;|]/)
          .map((v) => v.trim())
          .filter(Boolean)
      : [];
  });
}
export function normalize(raw: Record<string, unknown>): Fields {
  const result: Fields = {};
  for (const [k, v] of Object.entries(raw)) {
    const key =
      k === "circle" ? "circles" : k === "va" ? "vas" : k === "releaseDate" ? "release_date" : k;
    if (["tags", "circles", "vas"].includes(key)) {
      const a = names(v);
      if (a.length) result[key] = a;
    } else if (key === "release_date") {
      const m = String(v).match(/(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})/);
      if (m) {
        const d = [m[1], m[2].padStart(2, "0"), m[3].padStart(2, "0")].join("-");
        if (Number.isFinite(Date.parse(d)) && new Date(d).toISOString().startsWith(d))
          result[key] = d;
      }
    } else if (["title", "summary", "rating"].includes(key) && typeof v === "string" && v.trim())
      result[key] = v.trim();
  }
  return result;
}
