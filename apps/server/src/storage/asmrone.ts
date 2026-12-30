import type { AsmrOneConfig } from "@murmur/shared";
import {
  AsmrOneClient,
  subtitleFormat,
  type RemoteNode,
  type RemoteWork,
} from "../scraping/asmrone-client.js";
import { workCode } from "../scraping/asmrone.js";
import { child } from "../security/path-guard.js";
import type { SafeHttpClient } from "../security/ssrf.js";
import {
  asStream,
  readHeaders,
  paginate,
  StorageError,
  type Entry,
  type StorageProvider,
  type ReadOptions,
} from "./types.js";

export const capabilities = {
  range: true,
  stableIds: true,
  directLink: false,
  requiresHeaders: false,
};
function safeName(s: string) {
  const name =
    s
      .normalize("NFC")
      .replace(/[\\/:%\x00-\x1f]/g, "_")
      .replace(/[ .]+$/, "") || "_";
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name) ? "_" + name : name;
}
type Item = { entry: Entry; node?: RemoteNode };
function indexTree(root: string, nodes: RemoteNode[]) {
  const map = new Map<string, Item[]>();
  function visit(parent: string, nodes: RemoteNode[]) {
    const items: Item[] = [],
      used = new Set<string>();
    map.set(parent, items);
    for (const node of nodes) {
      const directory = node.type === "folder";
      if (!directory && node.type !== "audio" && !subtitleFormat(node)) continue;
      const base = safeName(node.title);
      let name = base;
      for (let i = 2; used.has(name); i++) name = i + "-" + base;
      used.add(name);
      const key = child(parent, name);
      items.push({
        entry: {
          key,
          name,
          directory,
          size: node.size,
          providerId: node.hash,
          durationMs: node.duration == null ? undefined : Math.round(node.duration * 1000),
        },
        node,
      });
      if (directory) visit(key, node.children ?? []);
    }
  }
  visit(root, nodes);
  return map;
}
export class AsmrOneStorageProvider implements StorageProvider {
  readonly client: AsmrOneClient;
  private roots?: Map<string, number>;
  private trees = new Map<string, ReturnType<typeof indexTree>>();
  constructor(
    private config: AsmrOneConfig,
    http: SafeHttpClient,
  ) {
    this.client = new AsmrOneClient(http, config.baseUrls);
  }
  private async catalog(signal?: AbortSignal) {
    const { codes, query, subtitleOnly } = this.config,
      limit = Math.min(this.config.maxWorks ?? 20, 100);
    const roots = new Map<string, number>();
    function add(d: RemoteWork) {
      if (roots.size >= limit || (subtitleOnly && !d.has_subtitle)) return;
      const name = safeName("[" + workCode(d) + "] " + d.title);
      roots.set(name, d.id);
    }
    if (codes?.length) {
      for (const code of new Set(codes.map((c) => c.toUpperCase()).slice(0, limit)))
        add(await this.client.workInfo(code, signal));
    } else {
      const pageSize = Math.min(20, limit);
      for (let page = 1; page <= Math.ceil(limit / pageSize); page++) {
        const params = {
          page,
          pageSize,
          subtitle: subtitleOnly ? 1 : 0,
          order: query ? "dl_count" : "release",
          sort: "desc",
        };
        const { works } = query
          ? await this.client.searchWorks(query, params, signal)
          : await this.client.listWorks(params, signal);
        works.forEach(add);
        if (works.length < pageSize || roots.size >= limit) break;
      }
    }
    this.roots = roots;
    this.trees.clear();
    return roots;
  }
  async probe(signal?: AbortSignal) {
    await this.catalog(signal);
    return capabilities;
  }
  private async tree(key: string, signal?: AbortSignal, refresh = false) {
    const root = key.split("/")[0];
    const id = (this.roots ?? (await this.catalog(signal))).get(root);
    if (id == null) throw new StorageError(404);
    let tree = this.trees.get(root);
    if (!tree || refresh) {
      tree = indexTree(root, await this.client.tracks(id, signal));
      this.trees.set(root, tree);
    }
    return tree;
  }
  async list(key: string, cursor?: string, limit?: number, signal?: AbortSignal) {
    if (!key) {
      const roots = cursor && this.roots ? this.roots : await this.catalog(signal);
      return paginate(
        [...roots.keys()].map((name) => ({ key: name, name, directory: true })),
        cursor,
        limit,
      );
    }
    const entries = (await this.tree(key, signal)).get(key);
    if (!entries) throw new StorageError(404);
    return paginate(
      entries.map((i) => i.entry),
      cursor,
      limit,
    );
  }
  private async item(key: string, signal?: AbortSignal, refresh = false) {
    const parent = key.slice(0, key.lastIndexOf("/"));
    const item = (await this.tree(key, signal, refresh))
      .get(parent)
      ?.find((i) => i.entry.key === key);
    if (!item) throw new StorageError(404);
    return item;
  }
  async stat(key: string, signal?: AbortSignal) {
    if (!key || (!key.includes("/") && (this.roots ?? (await this.catalog(signal))).has(key)))
      return { key, name: key, directory: true };
    return (await this.item(key, signal)).entry;
  }
  async openRead(key: string, o: ReadOptions = {}) {
    const first = await this.item(key, o.signal);
    for (const refresh of [false, true]) {
      const { node } = refresh ? await this.item(key, o.signal, true) : first;
      if (!node?.mediaStreamUrl || node.hash !== first.node?.hash || node.type === "folder")
        throw new StorageError(404);
      const res = await this.client.openMediaStream(node.mediaStreamUrl, {
        scope: "asmrone",
        signal: o.signal,
        headers: readHeaders(o),
      });
      if (!refresh && [401, 403, 410].includes(res.statusCode!)) {
        res.destroy();
        continue;
      }
      return asStream(res, o);
    }
    throw new StorageError(502);
  }
  dispose() {
    this.roots = undefined;
    this.trees.clear();
  }
}
