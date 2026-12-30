import * as api from "@murmur/shared";
import type { App } from "../scraping/types.js";
import type { ServerResponse } from "node:http";
export async function proxyRoutes(
  app: App,
  route: string,
  method: string,
  body: unknown,
  res: ServerResponse,
  signal: AbortSignal,
) {
  const repo = app.db.proxies;
  const match = /^admin\/proxies(?:\/([^/]+)(\/test)?)?$/.exec(route);
  if (!match) throw Error("NOT_FOUND");
  const [, id, test] = match;
  if (!id && method === "GET")
    return { items: repo.list(), routing: repo.routing(), envProxy: !!app.config.proxy };
  if (!id && method === "POST") {
    const item = repo.create(api.ProxyServerInput.parse(body), app.config);
    res.statusCode = 201;
    return item;
  }
  if (id && test && method === "POST") {
    const { targetUrl = "https://api.asmr-200.com/api/works?page=1&pageSize=1" } = api.ProxyTestInput.parse(body);
    const proxy = repo.connection(id, app.config),
      start = Date.now();
    try {
      const r = await app.http.request(targetUrl, {
        proxy,
        signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
        timeout: 10000,
      });
      r.destroy();
      return { ok: r.statusCode! < 400, status: r.statusCode, latencyMs: Date.now() - start };
    } catch (e) {
      const code = e instanceof Error ? e.message : "";
      return {
        ok: false,
        latencyMs: Date.now() - start,
        errorCode: ["SSRF_BLOCKED", "PROXY_AUTH_FAILED", "UPSTREAM_TIMEOUT"].includes(code)
          ? code
          : "PROXY_CONNECT_FAILED",
      };
    }
  }
  if (id && !test && method === "PATCH")
    return id === "routing"
      ? repo.route(api.ProxyRoutingPatch.parse(body))
      : repo.update(id, api.ProxyServerPatch.parse(body), app.config);
  if (id && !test && method === "DELETE") return repo.remove(id, app.config);
  throw Error("NOT_FOUND");
}
