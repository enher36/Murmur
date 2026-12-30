import { SafeHttpClient, readText } from "../security/ssrf.js";
import { normalizeKey, encoded } from "../security/path-guard.js";
import { parseXml, type XmlNode } from "./xml.js";
import {
  asStream,
  readHeaders,
  check,
  paginate,
  type Entry,
  type StorageProvider,
  type ReadOptions,
} from "./types.js";
const get = (n: XmlNode, name: string) => n.children.find((x) => x.name === name);
const text = (n: XmlNode, name: string) => get(n, name)?.text.trim();
const success = (n: XmlNode) => /^HTTP\/\S+\s+2\d\d\b/i.test(text(n, "status") ?? "");
function decodePath(s: string) {
  return s
    .split("/")
    .map((p) => {
      const name = decodeURIComponent(p);
      if (name.includes("/")) throw Error("UNSAFE_HREF");
      return normalizeKey(name);
    })
    .join("/");
}
export class WebDAVStorageProvider implements StorageProvider {
  private base: URL;
  private headers: Record<string, string>;
  private http: SafeHttpClient;
  constructor(
    c: { url: string; username?: string; password?: string; bearer?: string },
    http = new SafeHttpClient(),
  ) {
    this.base = new URL(c.url.replace(/\/+$/, "") + "/");
    if (this.base.search || this.base.hash) throw Error("INVALID_ROOT");
    this.http = http;
    this.headers = c.bearer
      ? { authorization: "Bearer " + c.bearer }
      : c.username
        ? {
            authorization:
              "Basic " + Buffer.from(c.username + ":" + (c.password ?? "")).toString("base64"),
          }
        : {};
  }
  private async props(key: string, depth: 0 | 1, signal?: AbortSignal) {
    const url = new URL(encoded(key) + (depth && key ? "/" : ""), this.base);
    const res = check(
      await this.http.request(url, { scope: "cloud",
        method: "PROPFIND",
        privateOrigin: new URL(this.base).origin,
        headers: { ...this.headers, depth: String(depth), "content-type": "application/xml" },
        body: '<d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/><d:getetag/><d:getlastmodified/><d:getcontenttype/></d:prop></d:propfind>',
        signal,
      }),
      [207],
    );
    const root = parseXml(await readText(res));
    if (root.name !== "multistatus") throw Error("BAD_DAV");
    const items: Entry[] = [];
    let self = false;
    for (const response of root.children.filter((x) => x.name === "response")) {
      const href = text(response, "href");
      if (!href || /[\\?#\x00-\x1f]/.test(href)) throw Error("BAD_HREF");
      if (href.startsWith("//") || (href.startsWith("/") && href.includes("://")))
        throw Error("BAD_HREF");
      decodePath(href.replace(/^https?:\/\/[^/]+/i, ""));
      const target = new URL(href, url),
        path = decodePath(target.pathname),
        base = decodePath(this.base.pathname);
      if (
        target.origin !== this.base.origin ||
        target.username ||
        target.password ||
        (!path.startsWith(base) && path !== base.slice(0, -1))
      )
        throw Error("OUTSIDE_ROOT");
      const k = normalizeKey(path.slice(base.length).replace(/\/$/, ""));
      if (k !== key && (!depth || k.split("/").slice(0, -1).join("/") !== key))
        throw Error("OUTSIDE_DIRECTORY");
      const props = response.children
        .filter((x) => x.name === "propstat" && success(x))
        .flatMap((x) => get(x, "prop")?.children ?? []);
      const prop = { name: "prop", text: "", children: props };
      const type = get(prop, "resourcetype");
      if (!type) throw Error("INCOMPLETE_DAV");
      if (k === key) {
        self = true;
        if (depth) {
          if (!get(type, "collection")) throw Error("NOT_DIRECTORY");
          continue;
        }
      }
      const size = text(prop, "getcontentlength"),
        mtime = Date.parse(text(prop, "getlastmodified") ?? "");
      if (size && (!Number.isSafeInteger(Number(size)) || Number(size) < 0)) throw Error("BAD_SIZE");
      items.push({
        key: k,
        name: k.split("/").pop()!,
        directory: !!get(type, "collection"),
        etag: text(prop, "getetag"),
        mime: text(prop, "getcontenttype"),
        size: size ? Number(size) : undefined,
        mtime: Number.isFinite(mtime) ? mtime : undefined,
      });
    }
    if (!self) throw Error("INCOMPLETE_DAV");
    return items;
  }
  async probe(signal?: AbortSignal) {
    await this.props("", 1, signal);
    return {
      range: false,
      stableIds: false,
      directLink: false,
      requiresHeaders: !!this.headers.authorization,
    };
  }
  async stat(key: string, signal?: AbortSignal) {
    return (await this.props(key, 0, signal))[0];
  }
  async list(key: string, cursor?: string, limit?: number, signal?: AbortSignal) {
    return paginate(await this.props(key, 1, signal), cursor, limit);
  }
  async openRead(key: string, o: ReadOptions = {}) {
    return asStream(
      await this.http.request(new URL(encoded(key), this.base), { scope: "cloud",
        privateOrigin: new URL(this.base).origin,
        headers: { ...this.headers, ...readHeaders(o) },
        signal: o.signal,
      }),
      o,
    );
  }
  dispose() {
    this.headers = {};
  }
}
