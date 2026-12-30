import { SafeHttpClient, readText } from "../security/ssrf.js";
import { check } from "../storage/types.js";
import { normalize, type MetadataScraper, type ScrapeCandidate } from "./types.js";
export async function fetchMetadata(http: SafeHttpClient, url: string, signal?: AbortSignal) {
  const r = await http.request(url, { scope: "dlsite", signal, timeout: 10000 });
  if (r.statusCode === 404) {
    r.destroy();
    return null;
  }
  return readText(check(r), 2 * 1024 * 1024);
}
function html(s: string) {
  const text = (v?: string) =>
    v
      ?.replace(/<[^>]+>/g, " ")
      .replaceAll("&amp;", "&")
      .trim();
  const meta = (key: string) =>
    new RegExp(
      '<meta[^>]+(?:property|name)=["\\x27]' + key + '["\\x27][^>]+content=["\\x27]([^"\\x27]+)',
      "i",
    ).exec(s)?.[1];
  const row = (label: string) =>
    text(
      new RegExp("<th[^>]*>\\s*(?:" + label + ")\\s*</th>\\s*<td[^>]*>([\\s\\S]*?)</td>", "i")
        .exec(s)?.[1]
        ?.replace(/<\/a>/gi, ","),
    );
  return {
    title: text(s.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ?? meta("og:title")),
    cover: meta("og:image"),
    circle:
      row("サークル名|ブランド名") ??
      text(s.match(/class="maker_name"[^>]*>([\s\S]*?)<\/(?:span|div)>/i)?.[1]),
    va: row("声優|CV"),
    tags: row("ジャンル"),
    releaseDate: row("販売日|発売日"),
    rating: row("年齢指定"),
    summary: text(meta("description") ?? meta("og:description")),
  };
}
export class DLsiteScraper implements MetadataScraper {
  name = "dlsite";
  constructor(
    private http: SafeHttpClient,
    public baseUrl = "https://www.dlsite.com",
    private beforePage?: (url: string, signal?: AbortSignal) => Promise<void>,
  ) {}
  supports(code: string) {
    return /^(RJ|BJ|VJ)\d{6,10}$/.test(code);
  }
  async scrape(code: string, signal?: AbortSignal): Promise<ScrapeCandidate | null> {
    if (!this.supports(code)) return null;
    const base =
      this.baseUrl.replace(/\/$/, "") +
      "/" +
      (code.startsWith("RJ") ? "maniax" : code.startsWith("BJ") ? "books" : "pro");
    let s = await fetchMetadata(this.http, base + "/product/info/ajax?product_id=" + code, signal);
    const page = async () => {
      await this.beforePage?.(base, signal);
      return fetchMetadata(this.http, base + "/work/=/product_id/" + code + ".html", signal);
    };
    if (!s || s.trim() === "{}" || s.trim() === "[]") s = await page();
    if (!s) return null;
    const data = s.trimStart().startsWith("<") ? html(s) : JSON.parse(s);
    if (!data || typeof data !== "object") return null;
    const d = data[code] ?? data[0] ?? data.data ?? data;
    const fields = normalize({
      title: d.work_name ?? d.title,
      circle: d.maker_name ?? d.circle,
      va: d.creaters?.voice_by ?? d.creators?.voice_by ?? d.voice_by ?? d.va ?? d.vas,
      tags: d.genres ?? d.tags,
      releaseDate: d.regist_date ?? d.releaseDate,
      rating:
        d.age_category_name ?? d.rating ?? (d.age_category != null ? String(d.age_category) : undefined),
      summary: d.intro_s ?? d.summary ?? d.description,
    });
    let image = d.work_image ?? d.image_main?.url ?? d.coverUrl ?? d.cover;
    if (!s.trimStart().startsWith("<") && (!fields.title || !fields.vas || !fields.tags || !image)) {
      const body = await page();
      if (body?.trimStart().startsWith("<")) {
        const extra = html(body);
        image ??= extra.cover;
        for (const [key, value] of Object.entries(normalize(extra))) fields[key] ??= value;
      }
    }
    const id =
      d.product_id ??
      d.workno ??
      (data[code] ? code : Object.keys(data).find((k) => this.supports(k))) ??
      code;
    if (!fields.title && !image) return null;
    return {
      provider: this.name,
      code: id,
      confidence: id === code ? 1 : 0.6,
      fields,
      coverUrl: image ? new URL(image, this.baseUrl).href : undefined,
    };
  }
}
